import { expect, it } from 'vitest';
import { auctionView, bidAuction, freezeAuctionDispute, listAuction, settleAuction, SplitMix64 } from '../src/index.js';
import type { AuctionState } from '../src/index.js';

const hour = 3_600_000;
const now = 10 * 24 * hour;
const player = { balance: 1000, legacy: 0, createdAt: 0, activeDays: 5, harvests: 50, contracts: 10 };

function fixture(): AuctionState {
  return { season: 's1', resetAt: now + 10 * 24 * hour, seasonalSupply: 50_000, treasury: 1000,
    accounts: { seller: player, a: player, b: player },
    trophies: { t: { owner: 'seller', appraisal: 500, species: 'flora', provenance: 'earned' } },
    listings: {}, disputes: {} };
}
const list = (state = fixture(), at = now, reserve = 100) =>
  listAuction(state, { id: 'l', seller: 'seller', trophyId: 't', reserve, durationMs: 24 * hour, now: at });

it('refunds losing proxy maxima and distributes the clearing price with exact floors', () => {
  const listing = list();
  expect(listing.state.accounts.seller?.balance).toBe(998);
  const a = bidAuction(listing.state, 'l', { kind: 'player', id: 'a' }, 160, now);
  const loser = bidAuction(a.state, 'l', { kind: 'player', id: 'b' }, 120, now);
  expect(loser.state.accounts.b?.balance).toBe(1000);
  expect(auctionView(loser.state.listings.l!)).toEqual({
    id: 'l', trophyId: 't', reserve: 100, price: 126, endAt: now + 24 * hour, status: 'open',
  });
  const b = bidAuction(loser.state, 'l', { kind: 'player', id: 'b' }, 200, now);
  expect(b.state.accounts.a?.balance).toBe(1000);
  const sale = settleAuction(b.state, 'l', now + 24 * hour);
  expect(sale.state.accounts.b?.balance).toBe(832);
  expect(sale.state.accounts.seller?.balance).toBe(1149);
  expect(sale.state.treasury).toBe(1009);
  expect(sale.state.trophies.t).toMatchObject({ owner: 'b', provenance: 'auction_purchase' });
  expect(() => settleAuction(sale.state, 'l', now + 24 * hour)).toThrow();
});

it('funds NPC bids from treasury, retires trophies, and burns listing fees above the cap', () => {
  const initial = list().state;
  const npc = bidAuction(initial, 'l', { kind: 'npc', id: 'collector' }, 300, now, () => ({ min: 50, max: 500 }));
  expect(npc.state.treasury).toBe(701);
  const sale = settleAuction(npc.state, 'l', now + 24 * hour);
  expect(sale.state.treasury).toBe(906);
  expect(sale.state.trophies.t?.retired).toBe(true);
  const capped = { ...fixture(), treasury: 2500 };
  const overflow = list(capped);
  expect(overflow.state.treasury).toBe(2500);
  expect(overflow.postings.map(({ account, delta }) => [account, delta])).toEqual([
    ['wallet:seller', -1], ['auction:treasury', 1],
    ['wallet:seller', -1], ['burn:auction', 1],
    ['auction:treasury', -1], ['burn:auction', 1],
  ]);
  expect(capped.treasury).toBe(2500);
  expect(capped.accounts.seller?.balance).toBe(1000);
});

it('obeys the listing cutoff and the total anti-snipe cap at millisecond boundaries', () => {
  const base = fixture();
  expect(() => list(base, base.resetAt - 4330 * 60_000)).toThrow();
  expect(list(base, base.resetAt - 4330 * 60_000 - 1).state.listings.l?.status).toBe('open');
  let state = list(base, now, 1).state;
  const end = state.listings.l!.endAt;
  for (let i = 1; i <= 8; i++) {
    const at = state.listings.l!.endAt - 1;
    state = bidAuction(state, 'l', { kind: 'player', id: i % 2 ? 'a' : 'b' }, i * 10, at).state;
  }
  expect(state.listings.l?.endAt).toBe(end + 600_000);
  expect(() => bidAuction(state, 'l', { kind: 'player', id: 'a' }, 160, end + 600_000)).toThrow();
});

it('settles old-season frozen escrow through the cumulative Legacy entitlement', () => {
  const listed = list().state;
  const bid = bidAuction(listed, 'l', { kind: 'player', id: 'a' }, 200, now).state;
  const frozen = freezeAuctionDispute(bid, 'l').state;
  const after = { ...frozen, season: 's2', accounts: { ...frozen.accounts, a: { ...player, balance: 5, legacy: 15 } },
    disputes: { s1: { a: { originalBalance: 2000, cumulativeReleased: 0, creditedLegacy: 15 } } } };
  const result = settleAuction(after, 'l', after.resetAt, 'void');
  expect(result.state.accounts.a).toMatchObject({ balance: 5, legacy: 16 });
  expect(result.state.disputes.s1?.a?.cumulativeReleased).toBe(200);
  expect(() => settleAuction(result.state, 'l', after.resetAt, 'void')).toThrow();
});

it('conserves wallets, escrow, treasury and burn over seeded proxy action sequences', () => {
  const random = new SplitMix64(100n).nextDouble;
  for (let run = 0; run < 100; run++) {
    const result = list(fixture(), now, 50 + Math.floor(random() * 40));
    let { state } = result;
    let burned = result.postings.filter(post => post.account === 'burn:auction').reduce((sum, post) => sum + post.delta, 0);
    const total = () => Object.values(state.accounts).reduce((sum, account) => sum + account.balance, 0) +
      state.treasury + burned + (state.listings.l?.status === 'open' ? state.listings.l.leader?.max ?? 0 : 0);
    expect(total()).toBe(4000);
    for (let step = 0; step < run % 9; step++) {
      const bidder = { kind: 'player', id: step % 2 === 0 ? 'a' : 'b' } as const;
      const listing = state.listings.l!;
      const price = listing.leader?.bidder.id === bidder.id ? listing.leader.max : listing.price;
      const max = price + Math.max(1, Math.ceil(price / 20)) + Math.floor(random() * 30);
      const bid = bidAuction(state, 'l', bidder, max, now + step);
      expect(bid.postings.reduce((sum, post) => sum + post.delta, 0)).toBe(0);
      state = bid.state;
      expect(total()).toBe(4000);
    }
    const settled = settleAuction(state, 'l', state.listings.l!.endAt);
    state = settled.state;
    burned += settled.postings.filter(post => post.account === 'burn:auction').reduce((sum, post) => sum + post.delta, 0);
    expect(total()).toBe(4000);
  }
});

it('posts the full sale fee split before burning excess, including escrowed NPC bids', () => {
  const base = fixture();
  const npc = bidAuction(list(base).state, 'l', { kind: 'npc', id: 'collector' }, 300, now,
    () => ({ min: 50, max: 500 })).state;
  const listed = listAuction({ ...npc, treasury: 2199,
    trophies: { ...npc.trophies, other: base.trophies.t! },
  }, { id: 'sale', seller: 'seller', trophyId: 'other', reserve: 101, durationMs: 24 * hour, now }).state;
  const bid = bidAuction(listed, 'sale', { kind: 'player', id: 'a' }, 200, now).state;
  const sale = settleAuction(bid, 'sale', now + 24 * hour);
  expect(sale.state.treasury).toBe(2200);
  expect(sale.postings.map(({ account, delta }) => [account, delta])).toEqual([
    ['auction-escrow:sale', -99], ['wallet:a', 99],
    ['auction-escrow:sale', -90], ['wallet:seller', 90],
    ['auction-escrow:sale', -5], ['auction:treasury', 5],
    ['auction-escrow:sale', -6], ['burn:auction', 6],
    ['auction:treasury', -5], ['burn:auction', 5],
  ]);
});

it('credits an honored old sale to Legacy and keeps its fee outside the current treasury', () => {
  const listed = list().state;
  const bid = bidAuction(listed, 'l', { kind: 'player', id: 'a' }, 200, now).state;
  const frozen = freezeAuctionDispute(bid, 'l').state;
  const after = { ...frozen, season: 's2', disputes: { s1: {
    a: { originalBalance: 0, cumulativeReleased: 0, creditedLegacy: 0 },
    seller: { originalBalance: 0, cumulativeReleased: 0, creditedLegacy: 0 },
  } } };
  const result = settleAuction(after, 'l', after.resetAt, 'honor');
  expect(result.state.accounts.a?.legacy).toBe(1);
  expect(result.state.accounts.seller?.legacy).toBe(0);
  expect(result.state.treasury).toBe(frozen.treasury);
  expect(result.state.archivedTreasury).toEqual({ s1: 5 });
  expect(result.state.trophies.t).toMatchObject({ owner: 'a', provenance: 'auction_purchase' });
  expect(result.postings.filter(post => post.currency === 'suncoins').reduce((sum, post) => sum + post.delta, 0)).toBe(0);
});
