import { expect, it } from 'vitest';
import { bidAuction, commitRaid, cutRaidVine, listAuction, lockRaid, rollSeason, settleAuction, startRaidGame } from '../src/index.js';
import type { SeasonAssets, SeasonSnapshot } from '../src/index.js';

const day = 86_400_000;
const reset = 30 * day;
const input = { season: 's1', nextSeason: 's2', nextResetAt: reset + 30 * day,
  nextSeasonalSupply: 10_000, now: reset };
const assets: SeasonAssets = {
  beds: Array.from({ length: 16 }, (_, index) => index + 1),
  dewdrops: { purchased: 123, promo: 44 },
  pets: [{ id: 'pet', stars: 4 }], pity: 67, essence: 321, dust: 16,
  dome: ['trophy'], skins: ['skin'], galleries: ['gallery'], guild: 'guild',
  seeds: [
    { id: 'paid', buyPrice: 1000, purchasedEntitlement: true },
    ...[11, 11, 11, 11, 11, 11, 1].map((buyPrice, index) =>
      ({ id: String(7 - index), buyPrice, purchasedEntitlement: false })),
  ],
  purchasedSelectorTokens: ['token'], fertilizers: ['fertilizer'], bottledStorms: ['storm'],
  hatchTickets: 4, guildVouchers: 2, headStartCrates: ['crate'], bellJarReservations: ['bell'],
  mailbox: [{ id: 'old', entitlement: 'purchase', expiresAt: 85 * day }],
  earnedUnclaimedPassRewards: [{ id: 'pass', entitlement: 'skin' }],
  paidGuildStorm: { activationId: 'totem', endsAt: reset + 60_000 },
};

function fixture(): SeasonSnapshot {
  return {
    auction: {
      season: 's1', resetAt: reset, seasonalSupply: 10_000, treasury: 100,
      accounts: {
        a: { balance: 0, legacy: 2, createdAt: 0, activeDays: 5, harvests: 50, contracts: 10 },
        d: { balance: 1575, legacy: 2, createdAt: 0, activeDays: 5, harvests: 50, contracts: 10 },
      },
      trophies: {}, listings: {}, disputes: {},
    },
    raid: {
      accounts: {
        a: { balance: 0, charges: 1, shields: 0, voluntaryHold: true },
        d: { balance: 1575, charges: 0, shields: 0, voluntaryHold: true, lanternBedId: 'bed' },
      },
      fruits: { f: { owner: 'd', bedId: 'bed', stacks: 3, suncoins: 400, releasedTransfers: 0 } },
      raids: {}, daily: {}, receipts: { old: { attacker: 'a', recipient: 'd', issuedAt: reset - day } },
    },
    assets: { d: assets },
    rolledSeasons: [],
  };
}

const run = () => rollSeason(fixture(), input);

it('row 1 preserves all sixteen core beds', () => {
  const result = run();
  expect(result.state.assets.d?.beds).toEqual(assets.beds);
  expect(result.report[1].preservedBeds).toBe(16);
});
it('row 2 preserves both Dewdrop sub-ledgers', () => {
  expect(run().state.assets.d?.dewdrops).toEqual({ purchased: 123, promo: 44 });
});
it('row 3 preserves pets, pity, essence and dust', () => {
  expect(run().state.assets.d).toMatchObject({ pets: assets.pets, pity: 67, essence: 321, dust: 16 });
});
it('row 4 preserves the Dome, skins, galleries and guild', () => {
  expect(run().state.assets.d).toMatchObject({ dome: ['trophy'], skins: ['skin'], galleries: ['gallery'], guild: 'guild' });
});
it('row 5 converts 2,000 old Suncoins to 15 Legacy and rejects a second rollout', () => {
  const result = run();
  expect(result.report[5].balances.d).toEqual({ originalBalance: 2000, cumulativeReleased: 0, creditedLegacy: 15 });
  expect(result.state.auction.accounts.d).toMatchObject({ balance: 0, legacy: 17 });
  expect(() => rollSeason(result.state, input)).toThrow();
  for (const currency of ['suncoins', 'legacy']) {
    expect(result.postings.filter(post => post.currency === currency).reduce((sum, post) => sum + post.delta, 0)).toBe(0);
  }
});
it('row 6 settles a live Lantern raid before auto-harvest and balance conversion', () => {
  const initial = fixture();
  const lockAt = reset - 20 * 60_000;
  const playAt = reset - 1000;
  const locked = lockRaid(initial.raid, {
    id: 'r', attacker: 'a', fruitId: 'f', now: lockAt, randomMatch: true, trapSlot: 0,
    clock: { quiet: { startMinute: 0, durationMinutes: 0 }, offsetMinutes: 0 },
  });
  const playing = startRaidGame(commitRaid(locked, 'r', playAt), 'r', playAt, () => 0);
  const cut = cutRaidVine(playing, 'r', 1, playAt);
  const result = rollSeason({ ...initial, raid: cut.state }, input);
  expect(result.report[6].harvested).toEqual(['f']);
  expect(result.state.raid.raids.r).toMatchObject({ status: 'RESOLVED', immediate: 30, claim: 12, claimState: 'paid' });
  expect(result.report[5].balances.a?.originalBalance).toBe(42);
  expect(result.report[5].balances.d?.originalBalance).toBe(1958);
});
it('row 7 preserves purchased unredeemed seeds and selector tokens', () => {
  expect(run().state.assets.d).toMatchObject({ seeds: [assets.seeds[0]], purchasedSelectorTokens: ['token'] });
});
it('row 8 converts five highest-priced ordinary seeds with individual floors and clears seasonal inputs', () => {
  const result = run();
  expect(result.report[8]).toEqual({ convertedSeedIds: ['2', '3', '4', '5', '6'], seedSuncoins: 25,
    clearedSeeds: 7, clearedFertilizers: 1, clearedBottledStorms: 1 });
  expect(result.state.assets.d).toMatchObject({ fertilizers: [], bottledStorms: [] });
});
it('row 9 preserves Hatch Tickets and Guild Vouchers', () => {
  expect(run().state.assets.d).toMatchObject({ hatchTickets: 4, guildVouchers: 2 });
});
it('row 10 preserves previously earned Legacy and unopened Head-Start Crates', () => {
  const result = run();
  expect(result.state.auction.accounts.a?.legacy).toBe(2);
  expect(result.state.assets.d?.headStartCrates).toEqual(['crate']);
});
it('row 11 expires unclaimed Bell Jar reservations', () => {
  const result = run();
  expect(result.report[11].expiredReservations).toBe(1);
  expect(result.state.assets.d?.bellJarReservations).toEqual([]);
});
it('row 12 carries existing mail and gives newly delivered pass rewards a 90-day expiry', () => {
  expect(run().state.assets.d?.mailbox).toEqual([...assets.mailbox, {
    id: 'pass', entitlement: 'skin', expiresAt: reset + 90 * day,
  }]);
});
it('row 13 preserves capped treasury and frozen escrow verbatim', () => {
  const initial = fixture();
  const frozen = {
    id: 'hold', trophyId: 't', seller: 'd', reserve: 10, createdAt: 0, endAt: day, originalEndAt: day,
    season: 's1', price: 10, status: 'disputed',
    leader: { bidder: { id: 'a', kind: 'player' }, max: 10 },
  } as const;
  const result = rollSeason({ ...initial, auction: { ...initial.auction, listings: { hold: frozen } } }, input);
  expect(result.state.auction.listings.hold).toBe(frozen);
  expect(result.report[13]).toEqual({ treasury: 100, frozenDisputes: ['hold'] });
});
it('row 14 expires receipts and leaves the paid Guild Storm on its original timer', () => {
  const result = run();
  expect(result.state.raid.receipts).toEqual({});
  expect(result.report[14]).toEqual({ expiredReceipts: 1, activePaidEvents: 1 });
  expect(result.state.assets.d?.paidGuildStorm).toBe(assets.paidGuildStorm);
});

it('burns the liquid Treasury overflow on rollover after counting frozen NPC escrow', () => {
  const base = fixture();
  const frozen = {
    id: 'hold', trophyId: 't', seller: 'd', reserve: 10, createdAt: 0, endAt: day, originalEndAt: day,
    season: 's1', price: 10, status: 'disputed',
    leader: { bidder: { id: 'npc', kind: 'npc' }, max: 40 },
  } as const;
  const result = rollSeason({ ...base, auction: { ...base.auction, listings: { hold: frozen } } },
    { ...input, nextSeasonalSupply: 1000 });
  expect(result.state.auction.listings.hold).toEqual(frozen);
  expect(result.report[13].treasury).toBe(10);
  expect(result.postings.filter(({ account }) => account === 'auction:treasury' || account === 'burn:auction'))
    .toEqual([
      { account: 'auction:treasury', currency: 'suncoins', delta: -90 },
      { account: 'burn:auction', currency: 'suncoins', delta: 90 },
    ]);
});

it.each([
  { adjudication: 'honor', refund: 80, status: 'sold' },
  { adjudication: 'void', refund: 100, status: 'unsold' },
] as const)('sweeps the Treasury at rollover and after a dispute resolves to $adjudication', ({ adjudication, refund, status }) => {
  const base = fixture();
  const frozen = {
    id: 'hold', trophyId: 't', seller: 'd', reserve: 20, createdAt: 0, endAt: day, originalEndAt: day,
    season: 's1', price: 20, status: 'disputed',
    leader: { bidder: { id: 'npc', kind: 'npc' }, max: 100 },
  } as const;
  const trophy = { owner: 'd', species: 'fern', appraisal: 100, provenance: 'earned' } as const;
  const rolled = rollSeason({ ...base, auction: { ...base.auction, listings: { hold: frozen },
    trophies: { t: { ...trophy, listingId: 'hold' }, other: trophy } } }, { ...input, nextSeasonalSupply: 1000 });
  expect(rolled.state.auction.listings.hold).toBe(frozen);
  expect(rolled.report[13]).toEqual({ treasury: 0, frozenDisputes: ['hold'] });
  expect(rolled.postings.filter(({ account }) => account === 'auction:treasury' || account === 'burn:auction')).toEqual([
    { account: 'auction:treasury', currency: 'suncoins', delta: -100 },
    { account: 'burn:auction', currency: 'suncoins', delta: 100 },
  ]);
  expect(rolled.postings.some(({ account }) => account === 'auction-escrow:hold')).toBe(false);

  const auction = rolled.state.auction;
  // Give the players new-season balances for the listing fee and bid.
  const funded = { ...auction, accounts: { a: { ...auction.accounts.a!, balance: 100 },
    d: { ...auction.accounts.d!, balance: 100 } } };
  const listed = listAuction(funded, { id: 'new', seller: 'd', trophyId: 'other', reserve: 100, durationMs: day, now: reset });
  expect(listed.state.treasury).toBe(0);
  expect(listed.postings.filter(({ account }) => account === 'auction:treasury').map(({ delta }) => delta)).toEqual([1, -1]);
  expect(() => bidAuction(listed.state, 'new', frozen.leader.bidder, 100, reset, () => ({ min: 1, max: 100 })))
    .toThrow(expect.objectContaining({ code: 'INVALID_MONEY' }));
  const bid = bidAuction(listed.state, 'new', { kind: 'player', id: 'a' }, 100, reset);
  expect(bid.state.listings.new?.leader).toEqual({ bidder: { kind: 'player', id: 'a' }, max: 100 });

  const settled = settleAuction(bid.state, 'hold', reset, adjudication);
  expect(settled.state.listings.hold?.status).toBe(status);
  expect(settled.state.treasury).toBe(50);
  expect(settled.postings.filter(({ account }) => account === 'auction:treasury').map(({ delta }) => delta))
    .toEqual([refund, 50 - refund]);
  expect(settled.postings.slice(-2)).toEqual([
    { account: 'auction:treasury', currency: 'suncoins', delta: 50 - refund },
    { account: 'burn:auction', currency: 'suncoins', delta: refund - 50 },
  ]);
  expect(settled.postings.filter(({ account }) => account === 'auction-escrow:hold').reduce((sum, post) => sum + post.delta, 0)).toBe(-100);
  for (const { postings } of [rolled, listed, bid, settled]) {
    for (const currency of ['suncoins', 'legacy']) {
      expect(postings.filter(post => post.currency === currency).reduce((sum, post) => sum + post.delta, 0)).toBe(0);
    }
  }
});
