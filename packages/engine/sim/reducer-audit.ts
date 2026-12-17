import { strict as assert } from 'node:assert';
import {
  EngineError, bidAuction, commitRaid, cutRaidVine, earnNpcRaidReward, freezeAuctionDispute,
  listAuction, lockRaid, resolveRaid, rollSeason, settleAuction, settleRaidFruit, startRaidGame,
} from '../src/index.js';
import type { AuctionState, LedgerPosting, RaidState, SeasonAssets, TerminalState } from '../src/index.js';

const minute = 60_000;
const day = 1440 * minute;
const now = 10 * day;
const reset = 30 * day;

type Balances = Map<string, number>;

function balanceKey(currency: string, account: string) {
  return `${currency}/${account}`;
}

function audit(before: Balances, after: Balances, postings: readonly LedgerPosting[]) {
  const totals = new Map<string, number>();
  const deltas = new Map<string, number>();
  for (const { currency, account, delta } of postings) {
    assert(Number.isSafeInteger(delta));
    totals.set(currency, (totals.get(currency) ?? 0) + delta);
    const key = balanceKey(currency, account);
    deltas.set(key, (deltas.get(key) ?? 0) + delta);
  }
  for (const [currency, total] of totals) assert.equal(total, 0, currency);
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const balance = after.get(key) ?? 0;
    assert(Number.isSafeInteger(balance) && balance >= 0, key);
    assert.equal(balance - (before.get(key) ?? 0), deltas.get(key) ?? 0, key);
  }
}

function wallets(accounts: RaidState['accounts'] | AuctionState['accounts']): Balances {
  return new Map(Object.entries(accounts).map(([id, account]) => [`suncoins/wallet:${id}`, account.balance]));
}

function auctionBalances(state: AuctionState) {
  const result = wallets(state.accounts);
  result.set('suncoins/auction:treasury', state.treasury);
  for (const [id, account] of Object.entries(state.accounts)) result.set(`legacy/wallet:${id}`, account.legacy);
  for (const [id, listing] of Object.entries(state.listings)) {
    const held = listing.status === 'open' || listing.status === 'disputed';
    result.set(`suncoins/auction-escrow:${id}`, held ? listing.leader?.max ?? 0 : 0);
  }
  for (const [season, balance] of Object.entries(state.archivedTreasury ?? {})) {
    result.set(`suncoins/auction:archived-treasury:${season}`, balance);
  }
  return result;
}

const emptyAssets: SeasonAssets = {
  beds: [], dewdrops: { purchased: 0, promo: 0 }, pets: [], pity: 0, essence: 0, dust: 0,
  dome: [], skins: [], galleries: [], guild: null, seeds: [], purchasedSelectorTokens: [],
  fertilizers: [], bottledStorms: [], hatchTickets: 0, guildVouchers: 0, headStartCrates: [],
  bellJarReservations: [], mailbox: [], earnedUnclaimedPassRewards: [], paidGuildStorm: null,
};

type ProfileResult = { minted: number; allowed: number };
type Random = () => number;

function rejected(action: () => unknown, message: RegExp) {
  assert.throws(action, error => error instanceof EngineError && message.test(error.message));
}

export function raidProfile(random: Random, kind: 'pair' | 'ring' | 'revenge' | 'lantern' | 'repayment' | 'npc',
  terminal: TerminalState): ProfileResult {
  const lantern = kind === 'lantern';
  const account = { balance: 5000, charges: 5, shields: 0, voluntaryHold: true, ...(lantern ? { lanternBedId: 'bed' } : {}) };
  const coins = 200 + Math.floor(random() * 3000);
  const fruit = { suncoins: coins, stacks: lantern ? 2 : 3, bedId: 'bed', releasedTransfers: 0 };
  let state: RaidState = {
    accounts: { a: account, b: account, c: account },
    fruits: { f: { ...fruit, owner: 'b' }, g: { ...fruit, owner: 'a' }, h: { ...fruit, owner: 'c' } },
    raids: {}, receipts: {}, daily: {},
  };
  const net = new Map<string, number>();
  let npcMint = 0;
  function step(result: { state: RaidState; postings: readonly LedgerPosting[] }) {
    audit(wallets(state.accounts), wallets(result.state.accounts), result.postings);
    for (const post of result.postings) {
      if (post.account.startsWith('plant-gross:')) net.set(post.account, (net.get(post.account) ?? 0) - post.delta);
      if (post.account.startsWith('npc-raid-pool:')) npcMint -= post.delta;
    }
    state = result.state;
  }
  if (kind === 'npc') {
    for (let i = 0; i < 9; i++) step(earnNpcRaidReward(state, String(i), 'a', 100 + Math.floor(random() * 400), now));
    rejected(() => earnNpcRaidReward(state, '0', 'a', 1000, now), /already settled/);
    assert(npcMint <= 500);
    return { minted: npcMint, allowed: 500 };
  }
  const at = now + 10 * minute;
  function lock(id: string, attacker: string, fruitId: string, time: number, revenge?: string) {
    return lockRaid(state, { id, attacker, fruitId, now: time, randomMatch: false, trapSlot: 0,
      clock: { quiet: { startMinute: 0, durationMinutes: 0 }, offsetMinutes: 0 }, ...(revenge ? { revenge } : {}) });
  }
  function raid(id: string, attacker: string, fruitId: string, time: number, revenge?: string) {
    step({ state: lock(id, attacker, fruitId, time, revenge), postings: [] });
    const play = time + 10 * minute;
    step({ state: commitRaid(state, id, play), postings: [] });
    step({ state: startRaidGame(state, id, play, random), postings: [] });
    const raid = state.raids[id];
    assert(raid?.status === 'COMMITTED' && raid.game);
    const slots = raid.game.vines.flatMap((vine, index) => vine.kind === 'real' ? [index] : []);
    const cuts = 1 + Math.floor(random() * 3);
    for (const slot of slots.slice(0, cuts)) step(cutRaidVine(state, id, slot, play));
    const after = state.raids[id];
    if (after?.status === 'COMMITTED') step(resolveRaid(state, id, play, true));
    assert((net.get(`plant-gross:${fruitId}`) ?? 0) <= Math.floor(coins / 4));
  }
  let allowed = 0;
  function settle(id: string, kind: TerminalState, time: number) {
    const gross = kind === 'harvest' ? coins : kind === 'shatter' ? Math.floor(coins / 4) : 0;
    step(settleRaidFruit(state, id, kind, time, kind === 'graft' || kind === 'preserve' ? 61 : 0));
    assert.equal(net.get(`plant-gross:${id}`) ?? 0, gross);
    allowed += gross;
  }
  raid('r', 'a', 'f', now);
  if (kind === 'pair') rejected(() => lock('repeat', 'b', 'g', at), /raided too recently/);
  if (terminal === 'preserve' || terminal === 'graft') {
    const poor = { ...state, accounts: { ...state.accounts, b: { ...state.accounts.b!, balance: 61 } } };
    rejected(() => settleRaidFruit(poor, 'f', terminal, at, 61), /non-negative/i);
  }
  settle('f', terminal, at);
  rejected(() => settleRaidFruit(state, 'f', terminal, at), /This plant is already gone/);
  if (kind === 'revenge') {
    raid('reverse', 'b', 'g', at + minute, 'r');
    assert.equal(state.receipts.reverse, undefined);
    assert.equal(state.receipts.r?.consumed, true);
    settle('g', 'harvest', at + 11 * minute);
  }
  if (kind === 'ring') {
    raid('second', 'b', 'h', at + minute);
    settle('h', 'shatter', at + 11 * minute);
    raid('third', 'c', 'g', at + 12 * minute);
    settle('g', 'harvest', at + 22 * minute);
  }
  return { minted: [...net.values()].reduce((a, b) => a + b, 0), allowed };
}

export function auctionProfile(random: Random, kind: 'wash' | 'listing' | 'npc' | 'dispute' | 'seeds'): ProfileResult {
  const account = { balance: 20_000, legacy: 0, createdAt: 0, activeDays: 5, harvests: 50, contracts: 10 };
  const treasury = 900;
  let state: AuctionState = {
    season: 's1', resetAt: reset, seasonalSupply: 20_000, treasury,
    accounts: { a: account, b: account, c: account },
    trophies: Object.fromEntries(Array.from({ length: 4 }, (_, i) =>
      [String(i), { owner: 'a', appraisal: 500, species: 'flora', provenance: 'earned' }])),
    listings: {}, disputes: {},
  };
  let minted = 0;
  function step(result: { state: AuctionState; postings: readonly LedgerPosting[] }, allowConversion = false) {
    audit(auctionBalances(state), auctionBalances(result.state), result.postings);
    for (const post of result.postings) {
      if (post.currency === 'suncoins' && post.delta < 0 && !/^(wallet:|auction[:\-])/.test(post.account)) {
        assert(allowConversion && post.account === 'issuance:ordinary-seed-conversion', post.account);
        minted -= post.delta;
      }
    }
    state = result.state;
  }
  function list(id: string, reserve: number) {
    return listAuction(state, { id, seller: 'a', trophyId: id, reserve, durationMs: day, now });
  }
  if (kind === 'listing') {
    for (const id of ['0', '1', '2']) {
      const result = list(id, 1);
      assert.deepEqual(result.postings, [
        { currency: 'suncoins', account: 'wallet:a', delta: -1 },
        { currency: 'suncoins', account: 'burn:auction', delta: 1 },
      ]);
      step(result);
    }
    rejected(() => list('3', 1), /list this trophy right now/);
  }
  if (kind !== 'listing' && kind !== 'seeds') {
    const reserve = 1 + Math.floor(random() * 100);
    step(list('0', reserve));
    const bidder = kind === 'npc' ? { kind: 'npc', id: 'collector' } as const : { kind: 'player', id: 'b' } as const;
    step(bidAuction(state, '0', bidder, reserve + 30, now, () => ({ min: 1, max: 500 })));
    if (kind === 'wash') step(bidAuction(state, '0', { kind: 'player', id: 'c' }, reserve + 75, now + 1));
    if (kind === 'dispute') step(freezeAuctionDispute(state, '0'));
    else {
      step(settleAuction(state, '0', now + day));
      if (kind === 'wash') rejected(() => listAuction(state, {
        id: 'relist', seller: 'c', trophyId: '0', reserve, durationMs: day, now: now + day,
      }), /list this trophy right now/);
      else assert.equal(state.trophies['0']?.retired, true);
    }
  }

  let allowed = 0;
  if (kind === 'dispute' || kind === 'seeds') {
    const seeds = kind === 'seeds' ? Array.from({ length: 12 }, (_, i) => ({
      id: String(i), buyPrice: 100 + i * 19, purchasedEntitlement: i === 11,
    })) : [];
    allowed = seeds.slice(6, 11).reduce((sum, seed) => sum + Math.floor(seed.buyPrice / 2), 0);
    const rolled = rollSeason({
      auction: state, assets: { a: { ...emptyAssets, seeds } }, rolledSeasons: [],
      raid: { accounts: {}, fruits: {}, raids: {}, daily: {}, receipts: {} },
    }, { season: 's1', nextSeason: 's2', now: reset, nextResetAt: reset + 30 * day, nextSeasonalSupply: 20_000 });
    step({ state: rolled.state.auction, postings: rolled.postings }, true);
    if (kind === 'dispute') {
      step(settleAuction(state, '0', reset, random() < .5 ? 'honor' : 'void'));
      rejected(() => settleAuction(state, '0', reset, 'honor'), /Auction cannot settle/);
    }
  }
  assert.equal(minted, allowed);
  return { minted, allowed };
}

