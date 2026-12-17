import { ACTIVE_ROSTERS, GACHA, PET_ROSTER, SKU_REGISTRY } from './constants.js';
import { assertMoney, EngineError } from './errors.js';
import { uniformDraw } from './prng.js';
import type { LedgerPosting, PetRarity, RandomSource } from './types.js';

export type HatchRosterVersion = 'launch' | 'season2' | 'season3' | 'season4' | 'year1';
export const HATCH_PROB_TABLE_VERSION = 'gacha_v1';

const mythicCounts: Readonly<Record<HatchRosterVersion, number>> = Object.freeze({
  launch: 16, season2: 20, season3: 24, season4: 28, year1: 32,
});

export function hatchRoster(version: HatchRosterVersion): readonly string[] {
  if (version === 'launch' || version === 'year1') return ACTIVE_ROSTERS[version];
  if (!Object.hasOwn(mythicCounts, version)) throw new EngineError('INVALID_ROSTER', 'Unknown roster version.');
  return [...ACTIVE_ROSTERS.launch, ...PET_ROSTER.mythic.slice(16, mythicCounts[version])];
}

export function mythicProbability(n: number): number {
  const { baseThrough, guaranteeAt } = GACHA.pity;
  if (!Number.isInteger(n) || n < 1 || n > guaranteeAt) {
    throw new EngineError('INVALID_PITY', 'Expected a pull number from 1 to 80.');
  }
  if (n === guaranteeAt) return 1;
  return (1 + 2 * Math.max(0, n - baseThrough)) / 100;
}

export function pityOdds(c: number) {
  const n = c + 1;
  const mythic = mythicProbability(n);
  const remaining = (1 - mythic) / (1 - GACHA.odds.mythic);
  return {
    c, n, pullsToGuarantee: GACHA.pity.guaranteeAt - c,
    rarityOdds: { mythic, common: remaining * GACHA.odds.common, rare: remaining * GACHA.odds.rare, epic: remaining * GACHA.odds.epic },
  };
}

export function expectedMythicPulls(): number {
  let survival = 1;
  let expectation = 0;
  for (let n = 1; n <= GACHA.pity.guaranteeAt; n++) {
    expectation += survival;
    survival *= 1 - mythicProbability(n);
  }
  return expectation;
}

export function starsForCopies(copies: number): number {
  assertMoney(copies);
  return GACHA.fusionCopies.filter(required => copies >= required).length;
}

const maxCopies = GACHA.fusionCopies[4];

export interface HatchBalances {
  readonly tickets: number;
  readonly promo: number;
  readonly purchased: number;
  readonly dust: number;
  readonly essence: number;
}

export interface HatchState {
  readonly accountId: string;
  readonly rosterVersion: HatchRosterVersion;
  readonly c: number;
  readonly copies: Readonly<Partial<Record<string, number>>>;
  readonly balances: HatchBalances;
}

export function hatchBannerLocked(state: HatchState): boolean {
  return !hatchRoster(state.rosterVersion).some(id => id.startsWith('pet_m_') && (state.copies[id] ?? 0) < maxCopies);
}

function validateState(state: HatchState): void {
  if (!state.accountId.trim()) throw new EngineError('INVALID_ACCOUNT', 'Expected an account id.');
  pityOdds(state.c);
  const roster = hatchRoster(state.rosterVersion);
  for (const amount of Object.values(state.balances)) assertMoney(amount);
  for (const [id, copies] of Object.entries(state.copies)) {
    if (!roster.includes(id) || copies === undefined || !Number.isInteger(copies) || copies < 0 || copies > maxCopies) {
      throw new EngineError('INVALID_COPIES', 'Expected an active roster pet with 0 to 16 copies.');
    }
  }
}

function validateTarget(state: HatchState, target: string): void {
  if (!target.startsWith('pet_m_') || !hatchRoster(state.rosterVersion).includes(target) || (state.copies[target] ?? 0) >= maxCopies) {
    throw new EngineError('INVALID_HATCH_TARGET', 'Select an incomplete Mythic in the active roster.');
  }
}

export function expandHatchRoster(state: HatchState, version: HatchRosterVersion): HatchState {
  validateState(state);
  hatchRoster(version);
  if (mythicCounts[version] < mythicCounts[state.rosterVersion]) {
    throw new EngineError('INVALID_ROSTER', 'Roster expansion cannot remove pets.');
  }
  return { ...state, rosterVersion: version };
}

export function hatchDisclosure(state: HatchState, target: string, localizedPrice: string) {
  validateState(state);
  validateTarget(state, target);
  if (!localizedPrice.trim()) throw new EngineError('INVALID_PRICE', 'Expected a localized price.');
  const pity = pityOdds(state.c);
  const itemOdds = hatchRoster(state.rosterVersion).map(petId => {
    const rarity = petRarity(petId);
    return {
      petId,
      rarity,
      probability: rarity === 'mythic' ? (petId === target ? pity.rarityOdds.mythic : 0) : pity.rarityOdds[rarity] / PET_ROSTER[rarity].length,
    };
  });
  return {
    ...pity, itemOdds, target, localizedPrice, rosterVersion: state.rosterVersion,
    probTableVersion: HATCH_PROB_TABLE_VERSION, dewdropsPerPull: GACHA.dewdropsPerPull,
    targetDelivery: GACHA.targetDelivery, fusionCopies: GACHA.fusionCopies,
    dust: GACHA.dust, essence: GACHA.essence, dustUse: 'cosmetic_furniture_only',
    retarget: GACHA.retarget, lockWhenComplete: GACHA.lockWhenComplete,
    fundingOrder: GACHA.fundingOrder, refund: GACHA.refund, pityCarriesOver: true,
  } as const;
}

function petRarity(id: string): PetRarity {
  if (id.startsWith('pet_c_')) return 'common';
  if (id.startsWith('pet_r_')) return 'rare';
  if (id.startsWith('pet_e_')) return 'epic';
  return 'mythic';
}

export interface HatchFunding {
  readonly tickets: number;
  readonly promo: number;
  readonly purchased: number;
}

export type HatchPosting = LedgerPosting | {
  readonly account: string;
  readonly currency: 'hatch_ticket';
  readonly delta: number;
};

export interface HatchRequest {
  readonly accountId: string;
  readonly idempotencyKey: string;
  readonly probTableVersion: string;
  readonly rosterVersion: HatchRosterVersion;
  readonly target: string;
  readonly count: number;
}

export type HatchPull =
  | { readonly funding: HatchFunding; readonly refunded: true }
  | { readonly funding: HatchFunding; readonly refunded: false; readonly petId: string; readonly rarity: PetRarity; readonly stars: number };

export interface HatchReceipt {
  readonly request: HatchRequest;
  readonly pulls: readonly HatchPull[];
  readonly postings: readonly HatchPosting[];
}

export interface HatchResult {
  readonly state: HatchState;
  readonly receipt: HatchReceipt;
  readonly replayed: boolean;
}

function postingPair(postings: HatchPosting[], accountId: string, wallet: keyof HatchBalances, delta: number): void {
  if (delta === 0) return;
  const accounts = [`account:${accountId}`, 'system:hatchery'];
  for (const [index, account] of accounts.entries()) {
    const leg = { account, delta: index === 0 ? delta : -delta };
    if (wallet === 'tickets') postings.push({ ...leg, currency: 'hatch_ticket' });
    else if (wallet === 'promo' || wallet === 'purchased') postings.push({ ...leg, currency: 'dewdrops', subledger: wallet });
    else postings.push({ ...leg, currency: wallet });
  }
}

function rollPet(c: number, target: string, random: RandomSource): { petId: string; rarity: PetRarity } {
  const { mythic, common, rare } = pityOdds(c).rarityOdds;
  const roll = uniformDraw(random);
  if (roll < mythic) return { petId: target, rarity: 'mythic' } as const;
  const rarity = roll < mythic + common ? 'common' : roll < mythic + common + rare ? 'rare' : 'epic';
  const pets = PET_ROSTER[rarity];
  return { petId: pets[Math.floor(uniformDraw(random) * pets.length)]!, rarity };
}

/** The caller supplies receipts and commits state, receipt and postings in one account transaction. */
export function resolveHatch(state: HatchState, request: HatchRequest, receipts: readonly HatchReceipt[], random: RandomSource): HatchResult {
  const { accountId, idempotencyKey, rosterVersion, probTableVersion, count } = request;
  if (accountId !== state.accountId || !accountId.trim() || !idempotencyKey.trim()) {
    throw new EngineError('INVALID_HATCH_REQUEST', 'Expected matching account and nonempty idempotency key.');
  }
  const previous = receipts.find(({ request: saved }) => saved.accountId === accountId && saved.idempotencyKey === idempotencyKey);
  if (previous) {
    const saved = previous.request;
    if (saved.rosterVersion !== rosterVersion || saved.probTableVersion !== probTableVersion || saved.count !== count || saved.target !== request.target) {
      throw new EngineError('IDEMPOTENCY_CONFLICT', 'This key already belongs to a different request.');
    }
    return { state, receipt: previous, replayed: true };
  }
  validateState(state);
  if (probTableVersion !== HATCH_PROB_TABLE_VERSION || rosterVersion !== state.rosterVersion) {
    throw new EngineError('STALE_HATCH_TABLE', 'Refresh hatch probabilities and roster before purchasing.');
  }
  if (hatchBannerLocked(state)) throw new EngineError('HATCH_LOCKED', 'The active Mythic roster is complete.');
  validateTarget(state, request.target);
  assertMoney(count);
  if (count === 0) throw new EngineError('INVALID_PULL_COUNT', 'Expected at least one pull.');

  const balances = { ...state.balances };
  const required = BigInt(Math.max(0, count - balances.tickets)) * BigInt(GACHA.dewdropsPerPull);
  if (required > BigInt(balances.promo) + BigInt(balances.purchased)) {
    throw new EngineError('INSUFFICIENT_HATCH_FUNDS', 'The entire batch must be fundable.');
  }

  const pulls: HatchPull[] = [];
  const postings: HatchPosting[] = [];
  const copies = { ...state.copies };
  const mythics = hatchRoster(rosterVersion).filter(id => id.startsWith('pet_m_')).sort();
  let c = state.c;
  let target: string | undefined = request.target;
  const available = { ...balances };
  for (let i = 0; i < count; i++) {
    const tickets = Math.min(1, available.tickets);
    const price = tickets ? 0 : GACHA.dewdropsPerPull;
    const promo = Math.min(price, available.promo);
    const purchased = price - promo;
    const funding = { tickets, promo, purchased };
    available.tickets -= tickets;
    available.promo -= promo;
    available.purchased -= purchased;
    for (const wallet of ['tickets', 'promo', 'purchased'] as const) {
      postingPair(postings, accountId, wallet, -funding[wallet]);
      if (target === undefined) postingPair(postings, accountId, wallet, funding[wallet]);
      else balances[wallet] -= funding[wallet];
    }
    if (target === undefined) {
      pulls.push({ funding, refunded: true });
      continue;
    }
    const { petId, rarity } = rollPet(c, target, random);
    c = rarity === 'mythic' ? 0 : c + 1;
    const owned = copies[petId] ?? 0;
    if (owned === maxCopies) {
      const wallet = rarity === 'mythic' ? 'essence' : 'dust';
      const reward = rarity === 'mythic' ? GACHA.essence.overflow : GACHA.dust[rarity];
      balances[wallet] += reward;
      assertMoney(balances[wallet]);
      postingPair(postings, accountId, wallet, reward);
    } else {
      copies[petId] = owned + 1;
    }
    pulls.push({ funding, refunded: false, petId, rarity, stars: starsForCopies(copies[petId]!) });
    if (rarity === 'mythic' && copies[petId] === maxCopies) {
      target = mythics.find(id => (copies[id] ?? 0) < maxCopies);
    }
  }
  return {
    state: { ...state, c, balances, copies },
    receipt: { request: { ...request }, pulls, postings },
    replayed: false,
  };
}

export function craftMythic(state: HatchState, target: string) {
  validateState(state);
  if (!target.startsWith('pet_m_') || !hatchRoster(state.rosterVersion).includes(target)) {
    throw new EngineError('INVALID_HATCH_TARGET', 'Select a Mythic in the active roster.');
  }
  const { targetCraft, overflow } = GACHA.essence;
  if (state.balances.essence < targetCraft) throw new EngineError('INSUFFICIENT_ESSENCE', 'Crafting requires 400 Mythic Essence.');
  const owned = state.copies[target] ?? 0;
  const delta = -targetCraft + (owned === maxCopies ? overflow : 0);
  const postings: HatchPosting[] = [];
  postingPair(postings, state.accountId, 'essence', -targetCraft);
  if (owned === maxCopies) postingPair(postings, state.accountId, 'essence', overflow);
  return {
    state: { ...state, copies: { ...state.copies, [target]: Math.min(maxCopies, owned + 1) },
      balances: { ...state.balances, essence: state.balances.essence + delta } },
    postings,
  };
}

export function hatchDrawBenchmarks() {
  const pack = SKU_REGISTRY.bs_dew_19999;
  const dollarsPerPull = pack.priceCents * GACHA.dewdropsPerPull / pack.entitlements.dewdrops.amount / 100;
  const expected = expectedMythicPulls();
  const total = (version: 'launch' | 'year1', pulls: number) => mythicCounts[version] * maxCopies * pulls * dollarsPerPull;
  const catalogDollars = Object.values(SKU_REGISTRY).reduce((sum, sku) =>
    sum + (sku.cap === 'once_per_item' ? sku.priceCents * sku.entitlements.itemCount : 0), 0) / 100;
  return {
    launchExpected: Math.round(total('launch', expected)), launchHardPity: Math.round(total('launch', 80)),
    year1Expected: Math.round(total('year1', expected)), year1HardPity: Math.round(total('year1', 80)),
    year1WithCatalog: Math.round(total('year1', expected) + catalogDollars),
  };
}
