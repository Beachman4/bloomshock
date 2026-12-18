import { RAID } from './constants.js';
import { assertMoney } from './errors.js';
import { shatterPayout, spendableSuncoins } from './math.js';
import {
  createRaidBoard, day, hour, minute, raidBeacon, raidEligible, raidPercent, reject,
} from './raid-policy.js';
import type { BeaconInput, RaidAccount, RaidFruit, RaidVine, StandingGuard } from './raid-policy.js';
import type { LedgerPosting, Plant, RandomSource, TerminalState } from './types.js';

export {
  createRaidBoard, defaultQuietHours, drawRaidNemesis, editQuietHours, nemesisEligible, raidBeacon, raidEligible, raidStakingEnabled,
} from './raid-policy.js';
export type { BeaconInput, QuietHours, RaidAccount, RaidFruit, RaidVine, StandingGuard, Vine } from './raid-policy.js';

interface RaidBase {
  readonly id: string;
  readonly fruitId: string;
  readonly attacker: string;
  readonly defender: string;
  readonly baseReserve: number;
  readonly lanternEscrow: number;
  readonly commitAt: number;
  readonly extended: boolean;
  readonly guard?: StandingGuard;
  readonly window: number | null;
  readonly randomMatch: boolean;
  readonly revenge?: string;
  readonly trapSlot?: number;
}

interface RaidGame {
  readonly startAt: number;
  readonly vines: readonly RaidVine[];
  readonly cuts: readonly number[];
}

export type Raid =
  | (RaidBase & { readonly status: 'LOCKED' })
  | (RaidBase & { readonly status: 'COMMITTED'; readonly game?: RaidGame })
  | (RaidBase & { readonly status: 'CANCELLED'; readonly reason: TerminalState | 'shield' })
  | (RaidBase & { readonly status: 'RESOLVED'; readonly resolvedAt: number; readonly immediate: number;
      readonly claim: number; readonly claimState: 'pending' | 'paid' | 'void'; readonly successful: boolean;
      readonly replay?: { readonly seconds: 6; readonly cuts: readonly number[]; readonly trapped: boolean } });

export function raidAttackerView(raid: Raid) {
  return raid.status === 'COMMITTED' && raid.game ? {
    startAt: raid.game.startAt,
    vines: raid.game.vines.map(({ tell }) => ({ tell })),
    cuts: [...raid.game.cuts],
  } : undefined;
}

export interface RevengeReceipt {
  readonly attacker: string;
  readonly recipient: string;
  readonly issuedAt: number;
  readonly nextBeaconAt?: number;
  readonly nextBeaconFruitId?: string;
  readonly consumed?: true;
  readonly expired?: true;
  readonly assist?: true;
}

export function revengeValid(receipt: RevengeReceipt, now: number, fruitId?: string): boolean {
  const normalExpiry = receipt.issuedAt + day;
  if (receipt.consumed || receipt.expired || now < receipt.issuedAt || now >= receipt.issuedAt + 7 * day) return false;
  if (now < normalExpiry) return true;
  if (receipt.nextBeaconAt === undefined) return fruitId === undefined;
  return receipt.nextBeaconAt >= normalExpiry && now >= receipt.nextBeaconAt &&
    (fruitId === undefined || fruitId === receipt.nextBeaconFruitId);
}

export interface RaidDay {
  readonly used: number;
  readonly rewarded: number;
  readonly sos: number;
  readonly npc: number;
  readonly pact: number;
}

export interface RaidPact {
  readonly members: readonly [string, string];
  readonly startAt: number;
  readonly endAt: number;
}

export interface RaidState {
  readonly accounts: Readonly<Record<string, RaidAccount>>;
  readonly fruits: Readonly<Record<string, RaidFruit>>;
  readonly raids: Readonly<Record<string, Raid>>;
  readonly daily: Readonly<Record<string, RaidDay>>;
  readonly receipts: Readonly<Record<string, RevengeReceipt>>;
  readonly pendingAssists?: Readonly<Record<string, true>>;
  readonly npcRewards?: Readonly<Record<string, true>>;
  readonly pactCompletions?: Readonly<Record<string, number>>;
  readonly pacts?: Readonly<Record<string, RaidPact>>;
  readonly wanted?: Readonly<Record<string, { readonly until: number; readonly bounty: 'bound_bounty_hunter' }>>;
}

export interface RaidResult {
  readonly state: RaidState;
  readonly postings: readonly LedgerPosting[];
}

function dailyKey(account: string, now: number): string {
  return JSON.stringify([account, Math.floor(now / day)]);
}

function dailyAt(state: RaidState, account: string, now: number): RaidDay {
  return state.daily[dailyKey(account, now)] ?? { used: 0, rewarded: 0, sos: 0, npc: 0, pact: 0 };
}

function accountAt(state: RaidState, id: string): RaidAccount {
  return state.accounts[id] ?? reject('Unknown account.');
}

function saveRaid(state: RaidState, raid: Raid): RaidState {
  return { ...state, raids: { ...state.raids, [raid.id]: raid } };
}

function credit(state: RaidState, id: string, delta: number): RaidState {
  const account = accountAt(state, id);
  const balance = account.balance + delta;
  assertMoney(balance);
  return { ...state, accounts: { ...state.accounts, [id]: { ...account, balance } } };
}

function move(postings: LedgerPosting[], from: string, to: string, amount: number): void {
  assertMoney(amount);
  if (amount !== 0) postings.push(
    { account: from, currency: 'suncoins', delta: -amount }, { account: to, currency: 'suncoins', delta: amount },
  );
}

const wallet = (id: string) => `wallet:${id}`;
const grossAccount = (id: string) => `plant-gross:${id}`;

export function extendRaid(state: RaidState, id: string, now: number, verified: boolean, guard?: StandingGuard): RaidState {
  const raid = state.raids[id];
  if (!verified || raid?.status !== 'LOCKED' || now >= raid.commitAt || raid.extended) reject('SOS can’t help this raid now.');
  const daily = dailyAt(state, raid.defender, now);
  if (daily.sos >= RAID.sos.perDay) reject('No more SOS help today.');
  return saveRaid({
    ...state, daily: { ...state.daily, [dailyKey(raid.defender, now)]: { ...daily, sos: daily.sos + 1 } },
  }, { ...raid, extended: true, commitAt: raid.commitAt + RAID.sos.minutes * minute, ...(guard ? { guard } : {}) });
}

export function armStandingGuard(state: RaidState, defender: string, guard: Omit<StandingGuard, 'armedAt'>, now: number, verified: boolean): RaidState {
  const account = accountAt(state, defender);
  const guards = (account.guards ?? []).filter(item => now < item.armedAt + day);
  if (!verified || guards.length >= RAID.sos.maxGuards || guards.some(item => item.id === guard.id)) reject('You can’t stand guard here right now.');
  return { ...state, accounts: { ...state.accounts, [defender]: { ...account, guards: [...guards, { ...guard, armedAt: now }] } } };
}

export interface LockRaid {
  readonly id: string;
  readonly attacker: string;
  readonly fruitId: string;
  readonly now: number;
  readonly clock: BeaconInput;
  readonly randomMatch: boolean;
  readonly trapSlot?: number;
  readonly revenge?: string;
  readonly breakPact?: boolean;
}

function paired(raid: RaidBase, a: string, b: string): boolean {
  return (raid.attacker === a && raid.defender === b) || (raid.attacker === b && raid.defender === a);
}

export function lockRaid(state: RaidState, input: LockRaid): RaidState {
  const { id, attacker, fruitId, now } = input;
  const fruit = state.fruits[fruitId] ?? reject('Unknown fruit.');
  const defender = fruit.owner;
  const a = accountAt(state, attacker);
  const b = accountAt(state, defender);
  const beacon = raidBeacon(b, fruit, input.clock, now);
  const raids = Object.values(state.raids);
  const hits = raids.filter((raid): raid is Extract<Raid, { status: 'RESOLVED' }> => raid.status === 'RESOLVED' && raid.defender === defender);
  const pending = raids.filter(raid => raid.status === 'LOCKED' || raid.status === 'COMMITTED');
  const defenderPending = pending.filter(raid => raid.defender === defender);
  if (state.raids[id] || attacker === defender || a.charges < 1 || !beacon.exposed || !raidEligible(a, b, now) ||
      pending.some(raid => raid.fruitId === fruitId || (input.revenge && raid.revenge === input.revenge)) ||
      fruit.releasedTransfers > 0 || hits.some(raid => raid.fruitId === fruitId && raid.successful) ||
      hits.filter(raid => now < raid.resolvedAt + 8 * hour).length + defenderPending.length >= RAID.defenderHits ||
      (beacon.overnightWindow !== null && [...hits, ...defenderPending].some(raid => raid.window === beacon.overnightWindow))) {
    reject('You can’t raid this plant right now.');
  }
  if (input.revenge) {
    const receipt = state.receipts[input.revenge];
    if (!receipt || receipt.attacker !== defender || receipt.recipient !== attacker || !revengeValid(receipt, now, fruitId)) reject('This Revenge raid is no longer available.');
  } else if (raids.some(raid => !raid.revenge && paired(raid, attacker, defender) &&
      ((raid.status === 'RESOLVED' && now < raid.resolvedAt + day) || raid.status === 'LOCKED' || raid.status === 'COMMITTED'))) {
    reject('You two raided too recently. Try again in a day.');
  }
  if (beacon.overnightWindow === null && (!Number.isInteger(input.trapSlot) || input.trapSlot! < 0 || input.trapSlot! >= 6)) reject('Choose a defender trap slot.');
  const pact = Object.entries(state.pacts ?? {}).find(([, item]) =>
    item.endAt > now && item.members.includes(attacker) && item.members.includes(defender));
  if (pact && !input.breakPact) reject('You have a Pact with this player. Break it to raid them.');
  const baseReserve = raidPercent(fruit.suncoins, 25);
  const guard = b.guards?.find(item => now < item.armedAt + day);
  let next = saveRaid({ ...state, accounts: { ...state.accounts, [attacker]: { ...a, charges: a.charges - 1 } } }, {
    status: 'LOCKED', id, attacker, defender, fruitId, baseReserve,
    lanternEscrow: beacon.lantern ? raidPercent(fruit.suncoins, 35) - baseReserve : 0,
    commitAt: now + 10 * minute, window: beacon.overnightWindow, extended: false, randomMatch: input.randomMatch,
    ...(input.revenge ? { revenge: input.revenge } : {}),
    ...(input.trapSlot === undefined ? {} : { trapSlot: input.trapSlot }),
  });
  if (pact) {
    const [key, item] = pact;
    next = { ...next, pacts: { ...state.pacts, [key]: { ...item, endAt: now } },
      accounts: { ...next.accounts, [attacker]: { ...accountAt(next, attacker), brandedUntil: now + 7 * day } },
      wanted: { ...state.wanted, [attacker]: { until: now + 7 * day, bounty: 'bound_bounty_hunter' } } };
  }
  if (guard && dailyAt(next, defender, now).sos < RAID.sos.perDay) {
    next = extendRaid(next, id, now, true, guard);
    next = { ...next, accounts: { ...next.accounts, [defender]: { ...b, guards: b.guards!.filter(item => item.id !== guard.id) } } };
  }
  return next;
}

export function commitRaid(state: RaidState, id: string, now: number): RaidState {
  const raid = state.raids[id];
  if (raid?.status !== 'LOCKED' || now < raid.commitAt) reject('Raid cannot commit.');
  return saveRaid(state, { ...raid, status: 'COMMITTED' });
}

export function raidLocks(raid: Raid, now: number) {
  const committed = raid.status === 'COMMITTED' || (raid.status === 'LOCKED' && now >= raid.commitAt);
  const unlockAt = raid.status === 'COMMITTED' && raid.game ? raid.game.startAt + 20_000 : raid.commitAt + 10 * minute;
  return { harvestDisabled: committed, weatherFrozen: committed && now < unlockAt };
}

export function startRaidGame(state: RaidState, id: string, now: number, random: RandomSource): RaidState {
  const raid = state.raids[id];
  if (raid?.status !== 'COMMITTED' || raid.game || now < raid.commitAt || now >= raid.commitAt + 10 * minute) reject('This raid isn’t open to play.');
  return saveRaid(state, { ...raid, game: { startAt: now, vines: createRaidBoard(raid.window !== null, random, raid.trapSlot), cuts: [] } });
}

function finishRaid(state: RaidState, raid: Extract<Raid, { status: 'COMMITTED' }>, now: number): RaidResult {
  const game = raid.game;
  const cuts = game?.cuts ?? [];
  const kinds = cuts.map(slot => game!.vines[slot]!.kind);
  const trapped = kinds.includes('trap');
  const realCuts = kinds.filter(kind => kind === 'real').length;
  const percent = trapped ? 0 : RAID.cutPercents[realCuts - 1] ?? 0;
  const daily = dailyAt(state, raid.attacker, now);
  const allowance = daily.rewarded >= 5 ? 0 : RAID.allowancePerDay - daily.used;
  const immediate = Math.min(allowance, raidPercent(raid.baseReserve, percent));
  const claim = Math.min(allowance - immediate, raidPercent(raid.lanternEscrow, percent));
  const successful = percent > 0;
  const rewarded = immediate + claim > 0;
  const fruit = state.fruits[raid.fruitId]!;
  const defender = accountAt(state, raid.defender);
  const receipt = raid.revenge ? state.receipts[raid.revenge] : undefined;
  const pendingAssists = { ...state.pendingAssists };
  delete pendingAssists[raid.id];
  const postings: LedgerPosting[] = [];
  move(postings, grossAccount(raid.fruitId), wallet(raid.attacker), immediate);
  let next = saveRaid({
    ...state,
    accounts: { ...state.accounts, [raid.defender]: { ...defender, immunityUntil: Math.max(defender.immunityUntil ?? 0, now + 6 * hour) } },
    fruits: { ...state.fruits, [raid.fruitId]: { ...fruit, releasedTransfers: fruit.releasedTransfers + immediate,
      hazardBonus: !!fruit.hazardBonus || (raid.randomMatch && trapped && cuts.length > 0) } },
    daily: { ...state.daily, [dailyKey(raid.attacker, now)]: { ...daily, used: daily.used + immediate + claim, rewarded: daily.rewarded + Number(rewarded) } },
    pendingAssists,
    receipts: receipt && raid.revenge ? { ...state.receipts, [raid.revenge]: { ...receipt, consumed: true } } :
      !raid.revenge && rewarded ? { ...state.receipts, [raid.id]: { attacker: raid.attacker, recipient: raid.defender, issuedAt: now,
        ...(state.pendingAssists?.[raid.id] ? { assist: true as const } : {}) } } : state.receipts,
  }, {
    ...raid, status: 'RESOLVED', resolvedAt: now, immediate, claim, claimState: claim === 0 ? 'void' : 'pending', successful,
    ...(successful || trapped ? { replay: { seconds: 6, cuts, trapped } as const } : {}),
  });
  if (immediate) next = credit(next, raid.attacker, immediate);
  return { state: next, postings };
}

export function cutRaidVine(state: RaidState, id: string, slot: number, now: number): RaidResult {
  const raid = state.raids[id];
  if (raid?.status !== 'COMMITTED' || !raid.game || now < raid.game.startAt || now >= raid.game.startAt + 20_000 ||
      !Number.isInteger(slot) || !raid.game.vines[slot] || raid.game.cuts.includes(slot)) reject('You can’t cut that vine.');
  const game = { ...raid.game, cuts: [...raid.game.cuts, slot] };
  const updated = { ...raid, game };
  return game.cuts.length === 3 || game.vines[slot]!.kind === 'trap' ?
    finishRaid(state, updated, now) : { state: saveRaid(state, updated), postings: [] };
}

export function resolveRaid(state: RaidState, id: string, now: number, quit = false): RaidResult {
  const raid = state.raids[id];
  if (raid?.status !== 'COMMITTED' || now < raid.commitAt) reject('This raid isn’t finished yet.');
  if (raid.game ? (now < raid.game.startAt || (!quit && now < raid.game.startAt + 20_000)) :
      now < raid.commitAt + 10 * minute) reject('This raid is still going.');
  const resolvedAt = raid.game ? Math.min(now, raid.game.startAt + 20_000) : raid.commitAt + 10 * minute;
  return finishRaid(state, raid, resolvedAt);
}

function cancelRaid(state: RaidState, raid: Extract<Raid, { status: 'LOCKED' }>, reason: TerminalState | 'shield'): RaidState {
  const attacker = accountAt(state, raid.attacker);
  return saveRaid({ ...state, accounts: { ...state.accounts, [raid.attacker]: { ...attacker, charges: attacker.charges + 1 } } },
    { ...raid, status: 'CANCELLED', reason });
}

export function earnRaidShield(state: RaidState, id: string, now: number): RaidState {
  const account = accountAt(state, id);
  if (account.shields >= 2 || now < (account.lastShieldEarned ?? -Infinity) + 8 * hour) reject('Shield earn limit reached.');
  return { ...state, accounts: { ...state.accounts, [id]: { ...account, shields: account.shields + 1, lastShieldEarned: now } } };
}

export function shieldRaid(state: RaidState, id: string, now: number): RaidState {
  const raid = state.raids[id];
  if (raid?.status !== 'LOCKED' || now >= raid.commitAt) reject('Too late to shield. The raid already started.');
  const account = accountAt(state, raid.defender);
  if (account.shields < 1 || now < (account.lastShieldActivated ?? -Infinity) + 4 * hour) reject('No shield ready. You can use one every 4 hours.');
  return cancelRaid({ ...state, accounts: { ...state.accounts, [raid.defender]: {
    ...account, shields: account.shields - 1, lastShieldActivated: now,
  } } }, raid, 'shield');
}

export function settleRaidFruit(state: RaidState, fruitId: string, terminal: TerminalState, now: number, fee = 0): RaidResult {
  const fruit = state.fruits[fruitId];
  if (!fruit || fruit.terminal) reject('This plant is already gone.');
  assertMoney(fee);
  assertMoney(fruit.releasedTransfers);
  const raids = Object.values(state.raids).filter(raid => raid.fruitId === fruitId);
  if (raids.some(raid => raidLocks(raid, now).harvestDisabled)) reject('This plant is being raided. Wait for the raid to end.');
  let next = state;
  const postings: LedgerPosting[] = [];
  let harvestedClaims = 0;
  for (const raid of raids) {
    if (raid.status === 'LOCKED') next = cancelRaid(next, raid, terminal);
    if (raid.status !== 'RESOLVED' || raid.claimState !== 'pending') continue;
    if (terminal === 'harvest') {
      harvestedClaims += raid.claim;
      next = credit(next, raid.attacker, raid.claim);
      move(postings, grossAccount(fruitId), wallet(raid.attacker), raid.claim);
    } else if (Math.floor(now / day) === Math.floor(raid.resolvedAt / day)) {
      const ledger = dailyAt(next, raid.attacker, now);
      const used = ledger.used - raid.claim;
      assertMoney(used);
      next = { ...next, daily: { ...next.daily, [dailyKey(raid.attacker, now)]: { ...ledger, used } } };
    }
    next = saveRaid(next, { ...raid, claimState: terminal === 'harvest' ? 'paid' : 'void' });
  }
  if (terminal === 'harvest' || terminal === 'shatter') {
    const gross = terminal === 'harvest' ? fruit.suncoins : shatterPayout(fruit.suncoins);
    const payout = gross - fruit.releasedTransfers - harvestedClaims;
    assertMoney(payout);
    next = credit(next, fruit.owner, payout);
    move(postings, grossAccount(fruitId), wallet(fruit.owner), payout);
  } else {
    const repayment = fruit.releasedTransfers + fee;
    assertMoney(repayment);
    next = credit(next, fruit.owner, -repayment);
    move(postings, wallet(fruit.owner), 'burn:plant-fee', fee);
    move(postings, wallet(fruit.owner), grossAccount(fruitId), fruit.releasedTransfers);
  }
  return { state: { ...next, fruits: { ...next.fruits, [fruitId]: { ...fruit, terminal } } }, postings };
}

/** Settle an old-season committed raid before the fruit is automatically harvested. */
export function settleRaidForRollover(state: RaidState, id: string, now: number): RaidResult {
  const current = state.raids[id];
  if (!current) reject('Unknown raid.');
  const committed = current.status === 'LOCKED' ? commitRaid(state, id, now) : state;
  const raid = committed.raids[id];
  if (raid?.status !== 'COMMITTED' || now < raid.commitAt) reject('Raid cannot settle at rollover.');
  const deadline = raid.game ? raid.game.startAt + 20_000 : raid.commitAt + 10 * minute;
  return finishRaid(committed, raid, Math.min(now, deadline));
}

export function raidHazardAppraisal(fruit: RaidFruit, appraisal: number): number {
  const result = appraisal + (fruit.hazardBonus ? raidPercent(appraisal, RAID.hazardBonusPercent) : 0);
  assertMoney(result);
  return result;
}

export function earnNpcRaidReward(state: RaidState, rewardId: string, attacker: string, requested: number, now: number): RaidResult {
  assertMoney(requested);
  accountAt(state, attacker);
  if (state.npcRewards?.[rewardId]) reject('NPC raid reward already settled.');
  const daily = dailyAt(state, attacker, now);
  const amount = daily.rewarded >= RAID.rewardedRaidsPerDay ? 0 :
    Math.min(requested, RAID.npcPoolPerDay - daily.npc, RAID.allowancePerDay - daily.used);
  const postings: LedgerPosting[] = [];
  move(postings, `npc-raid-pool:${dailyKey(attacker, now)}`, wallet(attacker), amount);
  return {
    state: {
      ...credit(state, attacker, amount),
      npcRewards: { ...state.npcRewards, [rewardId]: true },
      daily: { ...state.daily, [dailyKey(attacker, now)]: {
        ...daily, npc: daily.npc + amount, used: daily.used + amount, rewarded: daily.rewarded + Number(amount > 0),
      } },
    },
    postings,
  };
}

export function createRaidPact(state: RaidState, a: string, b: string, now: number): RaidState {
  if (a === b || !raidEligible(accountAt(state, a), accountAt(state, b), now)) reject('You can’t make a Pact with this player yet.');
  if (Object.values(state.pacts ?? {}).some(pact => (pact.members.includes(a) || pact.members.includes(b)) &&
      now < pact.endAt + RAID.pact.cooldownDays * day)) reject('One of you has a Pact, or had one in the last 7 days.');
  const members: [string, string] = a < b ? [a, b] : [b, a];
  return { ...state, pacts: { ...state.pacts, [JSON.stringify(members)]: { members, startAt: now, endAt: now + 7 * day } } };
}

export function completePactContract(state: RaidState, account: string, completionId: string, reward: number, now: number): RaidResult {
  assertMoney(reward);
  const key = JSON.stringify([account, completionId]);
  if (state.pactCompletions?.[key] !== undefined) reject('Contract Pact bonus already snapshotted.');
  const active = Object.values(state.pacts ?? {}).some(pact => pact.members.includes(account) && pact.startAt <= now && now < pact.endAt);
  const daily = dailyAt(state, account, now);
  const bonus = active ? Math.min(raidPercent(reward, 5), 100 - daily.pact) : 0;
  const postings: LedgerPosting[] = [];
  move(postings, 'issuance:pact-contract-bonus', wallet(account), bonus);
  return {
    state: {
      ...credit(state, account, bonus),
      pactCompletions: { ...state.pactCompletions, [key]: bonus },
      daily: { ...state.daily, [dailyKey(account, now)]: { ...daily, pact: daily.pact + bonus } },
    },
    postings,
  };
}

/** Record the first beacon only. The original receipt facts remain unchanged. */
export function noteRevengeBeacon(state: RaidState, attacker: string, now: number, fruitId: string): RaidState {
  if (state.fruits[fruitId]?.owner !== attacker) reject('Beacon fruit must belong to the attacker.');
  const receipts = Object.fromEntries(Object.entries(state.receipts).map(([id, receipt]) =>
    [id, receipt.attacker === attacker && receipt.nextBeaconAt === undefined && revengeValid(receipt, now)
      ? { ...receipt, nextBeaconAt: now, nextBeaconFruitId: fruitId } : receipt]));
  return { ...state, receipts };
}

export type RaidSosPage = 'armed' | 'live' | 'saved' | 'raided' | 'expired';

export function raidSosPage(raid: Raid | undefined, expiresAt: number, now: number): RaidSosPage {
  if (now >= expiresAt) return 'expired';
  if (!raid) return 'armed';
  if (raid.status === 'CANCELLED') return raid.reason === 'shatter' ? 'expired' : 'saved';
  if (raid.status === 'RESOLVED' || raid.status === 'COMMITTED' || now >= raid.commitAt) return 'raided';
  return raid.extended ? 'saved' : 'live';
}

export function raidGuardSignals(raid: Raid): readonly ('extension' | 'saved' | 'replay')[] {
  if (!raid.guard?.installed) return [];
  if (raid.status === 'CANCELLED' && raid.reason !== 'shatter') return ['extension', 'saved'];
  if (raid.status === 'RESOLVED' && raid.replay) return ['extension', 'replay'];
  return ['extension'];
}

export function expireRevengeReceipts(state: RaidState, now: number): RaidState {
  const reserved = new Set(Object.values(state.raids).flatMap(raid =>
    (raid.status === 'LOCKED' || raid.status === 'COMMITTED') && raid.revenge ? [raid.revenge] : []));
  const receipts = Object.fromEntries(Object.entries(state.receipts).map(([id, receipt]) => {
    const fruit = receipt.nextBeaconFruitId === undefined ? undefined : state.fruits[receipt.nextBeaconFruitId];
    const closed = now >= receipt.issuedAt + day && fruit?.terminal !== undefined;
    return [id, now >= receipt.issuedAt && !receipt.consumed && !reserved.has(id) && (closed || !revengeValid(receipt, now))
      ? { ...receipt, expired: true as const } : receipt];
  }));
  return { ...state, receipts };
}

export type RaidSosVerification =
  | { readonly kind: 'app'; readonly account: string; readonly linkedToDefender: boolean }
  | { readonly kind: 'web'; readonly heldMs: number; readonly firstPartyCookie: boolean;
      readonly distinctIp: boolean; readonly distinctAsn: boolean; readonly rateLimitPassed: boolean };

export function verifyRaidSos(defender: string, tap: RaidSosVerification): boolean {
  return tap.kind === 'app' ? tap.account.length > 0 && tap.account !== defender && !tap.linkedToDefender :
    tap.heldMs >= RAID.sos.holdMs && tap.firstPartyCookie && tap.distinctIp && tap.distinctAsn && tap.rateLimitPassed;
}

export function reinforceRaid(state: RaidState, id: string, tap: RaidSosVerification, tokenExpiresAt: number, now: number): RaidState {
  const raid = state.raids[id];
  if (!raid || now >= tokenExpiresAt || !verifyRaidSos(raid.defender, tap)) reject('That tap didn’t count. Try again.');
  if (raid.status === 'LOCKED' && now < raid.commitAt) return extendRaid(state, id, now, true);
  if (raid.status === 'CANCELLED' || raid.revenge) reject('You can’t send a Revenge Assist for this raid.');
  if (raid.status !== 'RESOLVED') {
    if (state.pendingAssists?.[id]) return state;
    return { ...state, pendingAssists: { ...state.pendingAssists, [id]: true } };
  }
  const receipt = state.receipts[id];
  if (!receipt || now >= receipt.issuedAt + day || !revengeValid(receipt, now)) reject('It’s too late to send a Revenge Assist.');
  if (receipt.assist) return state;
  return { ...state, receipts: { ...state.receipts, [id]: { ...receipt, assist: true } } };
}

/** Snapshot the plant at the current strike depth before processing raid actions. */
export function raidFruitFromPlant(plant: Plant, metadata: Pick<RaidFruit, 'owner' | 'bedId' | 'overnight' | 'hazardBonus'>): RaidFruit {
  const experiment = plant.provenance === 'experiment';
  return {
    ...metadata,
    stacks: plant.strikes.length,
    suncoins: experiment ? 0 : spendableSuncoins(plant.baseValue, plant.strikes.length, plant.goodReactions, plant.weightGrams),
    releasedTransfers: plant.releasedTransfers,
    ...(experiment ? { privateGarden: true } : {}),
    ...(plant.beaconCloakedUntilMs === undefined ? {} : { cloakUntil: plant.beaconCloakedUntilMs }),
    ...(plant.terminal === undefined ? {} : { terminal: plant.terminal }),
  };
}

/** Synchronize the raid-owned fields before the next plant action. */
export function applyRaidToPlant(plant: Plant, state: RaidState, now: number): Plant {
  const fruit = state.fruits[plant.id] ?? reject('Unknown fruit.');
  let escrowClaim = 0;
  let harvestDisabled = false;
  let weatherFrozen = false;
  for (const raid of Object.values(state.raids)) {
    if (raid.fruitId !== plant.id) continue;
    if (raid.status === 'RESOLVED' && raid.claimState === 'pending') escrowClaim += raid.claim;
    const locks = raidLocks(raid, now);
    harvestDisabled ||= locks.harvestDisabled;
    weatherFrozen ||= locks.weatherFrozen;
  }
  return {
    ...plant, releasedTransfers: fruit.releasedTransfers, escrowClaim, harvestDisabled, weatherFrozen,
    ...(fruit.terminal === undefined ? {} : { terminal: fruit.terminal }),
  };
}
