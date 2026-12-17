import { AUCTION, disputeCredit } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { adjudicateListing, auctionJobs, freezeListing, placeNpcBid } from '../src/services/auction.js';
import { createHarness } from './support.js';
import type { Guest } from './support.js';
import { earnedTrophy } from './auction-fixture.js';
import { enableRaidAccount, idKey, raidClock, seedSeason, testDay } from './raid-fixture.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;
async function player(h: Harness, fundingSource?: string) {
  const result = await h.guest();
  await enableRaidAccount(h.store, result, h.clock.now());
  await h.grant(result, 2_000, fundingSource);
  return result;
}

async function list(h: Harness, who: Guest, reserve = 100) {
  const trophy = await earnedTrophy(h.deps, who);
  const response = await h.authed(who, { method: 'POST', url: '/v1/auction/list', headers: idKey(trophy.id),
    payload: { trophyId: trophy.id, reserve, durationMs: testDay } });
  return { trophy, response };
}

async function bid(h: Harness, who: Guest, auctionId: string, maxBid: number) {
  return h.authed(who, { method: 'POST', url: '/v1/auction/bid', headers: idKey([auctionId, maxBid].join('-')),
    payload: { auctionId, maxBid } });
}

async function settle(h: Harness, who: Guest, auctionId: string) {
  return h.authed(who, { method: 'POST', url: '/v1/auction/settle', payload: { auctionId } });
}

const balance = (h: Harness, who: Guest) => h.store.read(async tx => (await tx.get('wallets', who.accountId))!.suncoins);

describe.each(['memory', 'pglite'] as const)('auction financial transitions on %s', store => {
  it('conserves through bids, refunds, wins, unsold and NPC retirement; settles once', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const season = await seedSeason(h.deps);
      const seller = await player(h);
      const first = await player(h);
      const second = await player(h);
      const entries = [await list(h, seller), await list(h, seller), await list(h, seller)];
      for (const { response } of entries) expect(response.statusCode, response.body).toBe(200);
      const [sold, unsold, npc] = entries.map(item => item.response.json<{ id: string; endAt: number }>()) as [
        { id: string; endAt: number }, { id: string; endAt: number }, { id: string; endAt: number },
      ];
      expect(await balance(h, seller)).toBe(1_994);
      expect((await bid(h, first, sold.id, 160)).statusCode).toBe(200);
      expect(await balance(h, first)).toBe(1_840);
      const losing = await bid(h, second, sold.id, 120);
      expect(losing.statusCode, losing.body).toBe(200);
      expect(losing.json()).toMatchObject({ price: 126 });
      expect(await balance(h, second)).toBe(2_000);
      const outbid = await bid(h, second, sold.id, 180);
      expect(outbid.statusCode, outbid.body).toBe(200);
      expect(outbid.json()).toMatchObject({ price: 168 });
      expect(await balance(h, first)).toBe(2_000);
      expect(await balance(h, second)).toBe(1_820);
      const npcBid = await placeNpcBid(h.deps, npc.id);
      expect(npcBid).toMatchObject({ price: 100 });
      expect((await h.store.read(tx => tx.get('auction_treasury', season)))?.balance).toBe(803);
      for (const url of ['/v1/auction', '/v1/auction/' + sold.id]) {
        const viewed = await h.authed(seller, { method: 'GET', url });
        expect(viewed.statusCode, viewed.body).toBe(200);
        expect(viewed.body).not.toContain(second.accountId);
        expect(viewed.body).not.toMatch(/maxBid|leader|bidder/);
      }
      expect((await settle(h, seller, sold.id)).statusCode).toBe(409);
      h.clock.set(sold.endAt);
      const results = await Promise.all(Array.from({ length: 2 }, () => settle(h, seller, sold.id)));
      expect(results.map(result => result.statusCode)).toEqual([200, 200]);
      expect(results[0]!.json()).toEqual(results[1]!.json());
      await auctionJobs[0]!.run(h.deps);
      expect((await settle(h, seller, unsold.id)).json()).toMatchObject({ status: 'unsold' });
      expect((await settle(h, seller, npc.id)).json()).toMatchObject({ status: 'sold' });
      expect(await balance(h, second)).toBe(1_832);
      expect(await balance(h, seller)).toBe(1_994 + 151 + 90);
      const trophies = await h.store.read(tx => tx.find('trophies'));
      expect(trophies.find(trophy => trophy.id === entries[0]!.trophy.id)).toMatchObject({
        account_id: second.accountId, tradeable: false, provenance: 'auction_purchase',
      });
      expect(trophies.find(trophy => trophy.id === entries[1]!.trophy.id)).toMatchObject({
        account_id: seller.accountId, tradeable: true, provenance: 'earned',
      });
      expect(trophies.find(trophy => trophy.id === entries[2]!.trophy.id)).toMatchObject({
        retired_at: sold.endAt, tradeable: false,
      });
      const ledger = await h.store.read(tx => tx.find('audit_ledger', { currency: 'suncoins' }));
      for (const listing of [sold, unsold, npc]) {
        expect(ledger.filter(row => row.account === 'auction-escrow:' + listing.id).reduce((sum, row) => sum + row.delta, 0)).toBe(0);
      }
      expect(ledger.reduce((sum, row) => sum + row.delta, 0)).toBe(0);
      expect(await h.store.read(tx => tx.find('auction_escrow', { released_at: null }))).toEqual([]);
      expect((await h.store.read(tx => tx.find('audit_ledger', { reason: 'auction.settle', account: 'wallet:' + seller.accountId }))))
        .toHaveLength(2);
    } finally { await h.close(); }
  }, 20_000);
});

it('enforces the rolling weekly caps, close guard, Treasury cap, and private dispute adjudication', async () => {
  const h = await createHarness({ clock: raidClock() });
  try {
    const season = await seedSeason(h.deps, 0, 40);
    const seller = await player(h, 'fixture:opening-wallet');
    const bidder = await player(h, 'fixture:opening-wallet');
    const newPlayer = await h.guest();
    await h.store.transaction(tx => tx.update('accounts', newPlayer.accountId, { handle: 'BrandNew' }));
    expect((await list(h, newPlayer)).response.statusCode).toBe(409);
    const offers = [];
    for (let index = 0; index < AUCTION.listingsPerWeek; index++) {
      const response = (await list(h, seller)).response;
      expect(response.statusCode, response.body).toBe(200);
      offers.push(response.json<{ id: string; endAt: number }>());
    }
    expect((await list(h, seller)).response.statusCode).toBe(409);
    const capped = await h.store.read(tx => tx.get('auction_treasury', season));
    expect(capped?.balance).toBe(2);
    expect((await h.store.read(tx => tx.find('audit_ledger', { account: 'burn:auction' }))).some(row => row.delta === 1)).toBe(true);

    const [, target] = offers;
    expect((await bid(h, bidder, target!.id, 150)).statusCode).toBe(200);
    await freezeListing(h.deps, target!.id);
    expect((await h.authed(seller, { method: 'POST', url: '/v1/auction/settle', payload: { auctionId: target!.id, decision: 'void' } })).statusCode).toBe(400);
    expect((await settle(h, seller, target!.id)).statusCode).toBe(409);
    expect((await h.store.read(tx => tx.find('auction_escrow', { auction_id: target!.id, frozen: true })))).toHaveLength(1);
    expect(await adjudicateListing(h.deps, target!.id, 'void')).toMatchObject({ status: 'unsold' });
    expect(await balance(h, bidder)).toBe(2_000);

    h.clock.advance(7 * testDay);
    expect((await list(h, seller)).response.statusCode).toBe(200);
    const now = h.clock.now();
    await h.store.transaction(async tx => {
      for (let index = 0; index < AUCTION.winsPerWeek; index++) {
        const id = 'weekly-win-' + index;
        const trophy = 'weekly-trophy-' + index;
        await tx.insert('trophies', { id: trophy, account_id: bidder.accountId, species_id: 'sp_epic_01',
          appraisal: 10, provenance: 'auction_purchase', tradeable: false, created_at: now - testDay });
        await tx.insert('auctions', {
          id, season_id: season, trophy_id: trophy, seller_id: seller.accountId, reserve: 100, price: 100, status: 'sold',
          created_at: now - 7 * testDay, end_at: now - 6 * testDay, original_end_at: now - 6 * testDay,
          settled_at: now - 6 * testDay, buyer_id: bidder.accountId,
        });
        const winner = await tx.insert('auction_bids', { id: id + '-bid', auction_id: id, bidder_id: bidder.accountId, max_bid: 125, created_at: now - 7 * testDay });
        await tx.update('auctions', id, { leader_bid_id: winner.id });
      }
    });
    const open = (await list(h, seller)).response;
    expect(open.statusCode, open.body).toBe(200);
    expect((await bid(h, bidder, open.json<{ id: string }>().id, 150)).statusCode).toBe(409);
    await h.store.transaction(tx => tx.update('seasons', season, { resets_at: now + AUCTION.closeMinutesBeforeReset * 60_000 }));
    const other = await player(h);
    expect((await list(h, other)).response.statusCode).toBe(409);
  } finally { await h.close(); }
});

it('cumulatively releases old-season frozen escrow as capped Legacy', async () => {
  const h = await createHarness({ clock: raidClock() });
  try {
    const previous = await seedSeason(h.deps, 0);
    const seller = await player(h);
    const bidder = await player(h);
    const listings = [];
    for (let index = 0; index < 2; index++) {
      const listing = (await list(h, seller)).response;
      expect(listing.statusCode, listing.body).toBe(200);
      const { id } = listing.json<{ id: string }>();
      expect((await bid(h, bidder, id, 180)).statusCode).toBe(200);
      await freezeListing(h.deps, id);
      listings.push(id);
    }
    const now = h.clock.now();
    const originalBalance = 1_000;
    await h.store.transaction(async tx => {
      await tx.update('seasons', previous, { settled_at: now, resets_at: now });
      for (const account_id of [seller.accountId, bidder.accountId]) {
        await tx.insert('auction_dispute_balances', { season_id: previous, account_id, original_balance: originalBalance });
      }
    });
    h.clock.advance(testDay);
    await seedSeason(h.deps, 0, 100_000, 'current-test-season');
    for (const id of listings) {
      const result = await adjudicateListing(h.deps, id, 'honor');
      expect(result.status).toBe('sold');
      expect(await adjudicateListing(h.deps, id, 'honor')).toEqual(result);
    }
    for (const [who, released, suncoins] of [[seller, 180, 1_996], [bidder, 160, 1_640]] as const) {
      const claim = await h.store.read(tx => tx.get('auction_dispute_balances', { season_id: previous, account_id: who.accountId }));
      const wallet = await h.store.read(tx => tx.get('wallets', who.accountId));
      expect(claim).toMatchObject({ cumulative_released: released, credited_legacy: disputeCredit(originalBalance, released, 0) });
      expect(wallet).toMatchObject({ suncoins, legacy: disputeCredit(originalBalance, released, 0) });
    }
    expect(await h.store.read(tx => tx.get('auction_treasury', previous))).toMatchObject({ balance: 12 });
    expect(await h.store.read(tx => tx.get('auction_treasury', 'current-test-season'))).toMatchObject({ balance: 0 });
  } finally { await h.close(); }
});

