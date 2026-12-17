import { capAuctionTreasury } from './auction.js';
import { assertMoney, EngineError } from './errors.js';
import { legacyFromBalance } from './math.js';
import { settleRaidFruit, settleRaidForRollover } from './raid.js';
import type { AuctionState, DisputeBalance } from './auction.js';
import type { RaidState } from './raid.js';
import type { LedgerPosting } from './types.js';

const day = 86_400_000;

export interface RolloverSeed {
  readonly id: string;
  readonly buyPrice: number;
  readonly purchasedEntitlement: boolean;
}

export interface MailboxEntitlement {
  readonly id: string;
  readonly entitlement: unknown;
  readonly expiresAt: number;
}

export interface SeasonAssets {
  readonly beds: readonly number[];
  readonly dewdrops: { readonly purchased: number; readonly promo: number };
  readonly pets: readonly { readonly id: string; readonly stars: 1 | 2 | 3 | 4 | 5 }[];
  readonly pity: number;
  readonly essence: number;
  readonly dust: number;
  readonly dome: readonly string[];
  readonly skins: readonly string[];
  readonly galleries: readonly string[];
  readonly guild: string | null;
  readonly seeds: readonly RolloverSeed[];
  readonly purchasedSelectorTokens: readonly string[];
  readonly fertilizers: readonly string[];
  readonly bottledStorms: readonly string[];
  readonly hatchTickets: number;
  readonly guildVouchers: number;
  readonly headStartCrates: readonly string[];
  readonly bellJarReservations: readonly string[];
  readonly mailbox: readonly MailboxEntitlement[];
  readonly earnedUnclaimedPassRewards: readonly Omit<MailboxEntitlement, 'expiresAt'>[];
  readonly paidGuildStorm: { readonly activationId: string; readonly endsAt: number } | null;
}

export interface SeasonSnapshot {
  readonly auction: AuctionState;
  readonly raid: RaidState;
  readonly assets: Readonly<Record<string, SeasonAssets>>;
  readonly rolledSeasons: readonly string[];
}

export interface RolloverInput {
  readonly season: string;
  readonly nextSeason: string;
  readonly nextResetAt: number;
  readonly nextSeasonalSupply: number;
  readonly now: number;
}

export interface RolloverReport {
  readonly 1: { readonly preservedBeds: number };
  readonly 2: { readonly accountsPreserved: number };
  readonly 3: { readonly accountsPreserved: number };
  readonly 4: { readonly accountsPreserved: number };
  readonly 5: { readonly balances: Readonly<Record<string, DisputeBalance>> };
  readonly 6: { readonly harvested: readonly string[] };
  readonly 7: { readonly preservedPurchasedSeedsAndTokens: number };
  readonly 8: { readonly convertedSeedIds: readonly string[]; readonly seedSuncoins: number; readonly clearedSeeds: number;
    readonly clearedFertilizers: number; readonly clearedBottledStorms: number };
  readonly 9: { readonly accountsPreserved: number };
  readonly 10: { readonly accountsPreserved: number };
  readonly 11: { readonly expiredReservations: number };
  readonly 12: { readonly preservedMail: number; readonly autoDelivered: number };
  readonly 13: { readonly treasury: number; readonly frozenDisputes: readonly string[] };
  readonly 14: { readonly expiredReceipts: number; readonly activePaidEvents: number };
}

export interface RolloverResult {
  readonly state: SeasonSnapshot;
  readonly report: RolloverReport;
  readonly postings: readonly LedgerPosting[];
}

function reject(message: string): never {
  throw new EngineError('INVALID_ROLLOVER', message);
}

function transfer(postings: LedgerPosting[], currency: LedgerPosting['currency'], from: string, to: string, amount: number): void {
  assertMoney(amount);
  if (amount) postings.push({ currency, account: from, delta: -amount }, { currency, account: to, delta: amount });
}

/** Finish raid settlement, harvest, convert seeds and balance, then apply the expiry and preservation rules. */
export function rollSeason(snapshot: SeasonSnapshot, input: RolloverInput): RolloverResult {
  const { auction } = snapshot;
  if (snapshot.rolledSeasons.includes(input.season) || input.season !== auction.season ||
      input.nextSeason === input.season || snapshot.rolledSeasons.includes(input.nextSeason) ||
      input.now !== auction.resetAt || input.nextResetAt !== input.now + 30 * day) reject('Invalid or repeated season rollover.');
  assertMoney(input.nextSeasonalSupply);
  const listings = Object.values(auction.listings);
  if (listings.some(listing => listing.status === 'open')) reject('Normal auction escrow must settle before rollover.');
  const frozen = listings.filter(listing => listing.status === 'disputed');
  for (const [id, account] of Object.entries(snapshot.raid.accounts)) {
    if (account.balance !== auction.accounts[id]?.balance) reject('Raid and auction wallet snapshots must match.');
  }
  let raid = snapshot.raid;
  const postings: LedgerPosting[] = [];
  for (const item of Object.values(raid.raids)) {
    if (item.status !== 'COMMITTED' && !(item.status === 'LOCKED' && item.commitAt <= input.now)) continue;
    const settled = settleRaidForRollover(raid, item.id, input.now);
    raid = settled.state;
    postings.push(...settled.postings);
  }
  const harvested: string[] = [];
  for (const [id, fruit] of Object.entries(raid.fruits)) {
    if (fruit.terminal) continue;
    const settled = settleRaidFruit(raid, id, 'harvest', input.now);
    raid = settled.state;
    harvested.push(id);
    postings.push(...settled.postings);
  }
  const accounts = { ...auction.accounts };
  const balances: Record<string, DisputeBalance> = Object.create(null) as Record<string, DisputeBalance>;
  const assets = { ...snapshot.assets };
  const convertedSeedIds: string[] = [];
  let seedSuncoins = 0;
  let clearedSeeds = 0;
  let clearedFertilizers = 0;
  let clearedBottledStorms = 0;
  let preservedBeds = 0;
  let preservedPurchasedSeedsAndTokens = 0;
  let expiredReservations = 0;
  let preservedMail = 0;
  let autoDelivered = 0;
  let activePaidEvents = 0;
  for (const [id, previous] of Object.entries(snapshot.assets)) {
    const account = accounts[id] ?? reject('Asset owner has no wallet.');
    const ordinary = previous.seeds.filter(seed => !seed.purchasedEntitlement);
    for (const seed of ordinary) assertMoney(seed.buyPrice);
    ordinary.sort((a, b) => b.buyPrice - a.buyPrice || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let proceeds = 0;
    for (const seed of ordinary.slice(0, 5)) {
      proceeds += Math.floor(seed.buyPrice / 2);
      convertedSeedIds.push(seed.id);
    }
    assertMoney(proceeds);
    seedSuncoins += proceeds;
    assertMoney(seedSuncoins);
    accounts[id] = { ...account, balance: (raid.accounts[id]?.balance ?? account.balance) + proceeds };
    transfer(postings, 'suncoins', 'issuance:ordinary-seed-conversion', `wallet:${id}`, proceeds);
  }
  for (const [id, account] of Object.entries(accounts)) {
    const balance = Object.hasOwn(snapshot.assets, id) ? account.balance : raid.accounts[id]?.balance ?? account.balance;
    const creditedLegacy = legacyFromBalance(balance);
    const legacy = account.legacy + creditedLegacy;
    assertMoney(legacy);
    balances[id] = { originalBalance: balance, cumulativeReleased: 0, creditedLegacy };
    accounts[id] = { ...account, balance: 0, legacy };
    transfer(postings, 'suncoins', `wallet:${id}`, 'retired:season-rollover', balance);
    transfer(postings, 'legacy', 'issuance:season-legacy', `wallet:${id}`, creditedLegacy);
  }
  for (const [id, previous] of Object.entries(snapshot.assets)) {
    const seeds = previous.seeds.filter(seed => seed.purchasedEntitlement);
    const mailed = previous.earnedUnclaimedPassRewards.map(reward => ({ ...reward, expiresAt: input.now + 90 * day }));
    const paidGuildStorm = previous.paidGuildStorm && previous.paidGuildStorm.endsAt > input.now ? previous.paidGuildStorm : null;
    assets[id] = { ...previous, seeds, fertilizers: [], bottledStorms: [], bellJarReservations: [],
      mailbox: [...previous.mailbox, ...mailed], earnedUnclaimedPassRewards: [], paidGuildStorm };
    clearedSeeds += previous.seeds.length - seeds.length;
    clearedFertilizers += previous.fertilizers.length;
    clearedBottledStorms += previous.bottledStorms.length;
    preservedBeds += previous.beds.length;
    preservedPurchasedSeedsAndTokens += seeds.length + previous.purchasedSelectorTokens.length;
    expiredReservations += previous.bellJarReservations.length;
    preservedMail += previous.mailbox.length;
    autoDelivered += mailed.length;
    activePaidEvents += Number(!!paidGuildStorm);
  }
  const expiredReceipts = Object.keys(raid.receipts).length;
  const accountsPreserved = Object.keys(assets).length;
  const capped = capAuctionTreasury({
    ...auction, season: input.nextSeason, resetAt: input.nextResetAt, seasonalSupply: input.nextSeasonalSupply,
    accounts, disputes: { ...auction.disputes, [input.season]: balances },
  });
  return {
    state: {
      auction: capped.state,
      raid: { ...raid, receipts: {}, pendingAssists: {}, accounts: Object.fromEntries(Object.entries(raid.accounts).map(([id, account]) =>
        [id, { ...account, balance: 0 }])) },
      assets,
      rolledSeasons: [...snapshot.rolledSeasons, input.season],
    },
    report: {
      1: { preservedBeds }, 2: { accountsPreserved }, 3: { accountsPreserved }, 4: { accountsPreserved },
      5: { balances }, 6: { harvested }, 7: { preservedPurchasedSeedsAndTokens },
      8: { convertedSeedIds, seedSuncoins, clearedSeeds, clearedFertilizers, clearedBottledStorms },
      9: { accountsPreserved }, 10: { accountsPreserved }, 11: { expiredReservations }, 12: { preservedMail, autoDelivered },
      13: { treasury: capped.state.treasury, frozenDisputes: frozen.map(listing => listing.id) }, 14: { expiredReceipts, activePaidEvents },
    },
    postings: [...postings, ...capped.postings],
  };
}
