import { REACTION_CLASSES, REACTIONS, STRIKE_MATH, WEATHER } from './constants.js';
import { assertMoney, EngineError } from './errors.js';
import { displayAppraisal, geneShatterDeltaPoints, isGeneSterile, overloadWeight, shatterPayout, shatterProbability, spendableSuncoins } from './math.js';
import type { LedgerPosting, Plant, RandomSource, ReactionClass, ReactionId, Rarity, StrikeWeather } from './types.js';

export interface Reaction {
  readonly id: ReactionId | null;
  readonly class: ReactionClass;
}

export interface StrikePlan {
  readonly weather: StrikeWeather;
  readonly depth: number;
  readonly reaction: Reaction;
  readonly shatterProbability: number;
  readonly inversion?: ReactionId;
}

export function matchReaction(previous: StrikeWeather | undefined, weather: StrikeWeather,
  goodReactions: number, inversion?: ReactionId): Reaction {
  for (const id of Object.keys(REACTIONS) as ReactionId[]) {
    const rule = REACTIONS[id];
    if (rule.pair[0] !== previous || rule.pair[1] !== weather) continue;
    const classification = id === inversion ? (rule.class === 'good' ? 'bad' : 'good') : rule.class;
    if (classification !== 'good' || goodReactions < STRIKE_MATH.maxGoodReactions) {
      return { id, class: classification };
    }
    break;
  }
  return { id: null, class: 'neutral' };
}

export function planStrike(plant: Plant, weather: StrikeWeather, nowMs: number, inversion?: ReactionId): StrikePlan | null {
  utcDay(nowMs);
  if (plant.terminal || (plant.weatherFrozen ?? plant.harvestDisabled) || nowMs < (plant.readyAtMs ?? 0) ||
      plant.checksUsed >= WEATHER.maxChecks || plant.strikes.length >= WEATHER.maxStrikes ||
      plant.strikes.includes(weather)) return null;
  const depth = plant.strikes.length + 1;
  const reaction = matchReaction(plant.strikes.at(-1), weather, plant.goodReactions, inversion);
  const delta = REACTION_CLASSES[reaction.class].shatterDeltaPoints + geneShatterDeltaPoints(plant.gene);
  return { weather, depth, reaction, shatterProbability: shatterProbability(depth, reaction.class, delta),
    ...(inversion === undefined ? {} : { inversion }) };
}

export interface StrikeOptions {
  readonly nowMs: number;
  readonly failed: boolean;
  readonly random?: RandomSource;
  /** Daily Storm tray pieces remain at their fixed 1 kg. */
  readonly fixedWeight?: boolean;
  readonly account?: string;
}

export interface StrikeResult {
  readonly plant: Plant;
  readonly outcome: 'accepted' | 'intercepted' | 'shattered';
  readonly grossSuncoins: number;
  readonly defenderSuncoins: number;
  readonly escrowVoided: number;
  readonly postings: readonly LedgerPosting[];
}

function canDropFracture(plant: Plant): boolean {
  return !plant.noFractureDrop && (plant.provenance ?? 'ordinary') === 'ordinary';
}

function suncoins(plant: Plant): number {
  if (plant.provenance === 'experiment') return 0;
  return spendableSuncoins(plant.baseValue, plant.strikes.length, plant.goodReactions, plant.weightGrams);
}

export function plantAppraisal(plant: Plant): number {
  return displayAppraisal(plant.baseValue, plant.strikes.length, plant.goodReactions, plant.weightGrams, plant.gene);
}

/** Appraisal without genetic display multiplier — strictly 1.00× for NPC auction valuation. */
export function basePlantAppraisal(plant: Plant): number {
  return displayAppraisal(plant.baseValue, plant.strikes.length, plant.goodReactions, plant.weightGrams);
}

/** Ghost specimens are sterile and cannot be grafted. */
export function assertCanGraft(first: Pick<Plant, 'gene'>, second: Pick<Plant, 'gene'>): void {
  if (isGeneSterile(first.gene) || isGeneSterile(second.gene)) {
    throw new EngineError('GHOST_STERILE', 'Ghost specimens are sterile and cannot be grafted.');
  }
}

export function plantBeaconCloaked(plant: Plant, nowMs: number): boolean {
  return nowMs < (plant.beaconCloakedUntilMs ?? 0);
}

function payoutPostings(account: string, credit: number, escrow = 0, escrowAccount?: string): LedgerPosting[] {
  if (escrow !== 0 && !escrowAccount) throw new EngineError('MISSING_ESCROW_ACCOUNT', 'An escrow claim requires its recipient.');
  const postings: LedgerPosting[] = [];
  if (credit + escrow) postings.push({ account: 'system', currency: 'suncoins', delta: -(credit + escrow) });
  if (credit) postings.push({ account, currency: 'suncoins', delta: credit });
  if (escrowAccount && escrow) postings.push({ account: escrowAccount, currency: 'suncoins', delta: escrow });
  return postings;
}

export function applyStrike(plant: Plant, plan: StrikePlan, options: StrikeOptions): StrikeResult {
  const current = planStrike(plant, plan.weather, options.nowMs, plan.inversion);
  if (!current || current.depth !== plan.depth || current.reaction.id !== plan.reaction.id ||
      current.reaction.class !== plan.reaction.class || current.shatterProbability !== plan.shatterProbability) {
    throw new EngineError('INVALID_STRIKE_PLAN', 'Strike plan must match the current plant and reaction rules.');
  }
  if (options.failed && plan.shatterProbability === 0) {
    throw new EngineError('IMPOSSIBLE_SHATTER', 'A zero-risk strike cannot shatter.');
  }
  const checked = { ...plant, checksUsed: plant.checksUsed + 1 };
  const result = { grossSuncoins: 0, defenderSuncoins: 0, escrowVoided: 0, postings: [] };
  if (options.failed) {
    if (plant.glassShell) return { ...result, plant: { ...checked, glassShell: false }, outcome: 'intercepted' };
    assertMoney(plant.releasedTransfers);
    const grossSuncoins = shatterPayout(suncoins(plant));
    const defenderSuncoins = grossSuncoins - plant.releasedTransfers;
    const escrowVoided = plant.escrowClaim ?? 0;
    assertMoney(defenderSuncoins);
    assertMoney(escrowVoided);
    return {
      plant: { ...checked, terminal: 'shatter', escrowClaim: 0 },
      outcome: 'shattered', grossSuncoins, defenderSuncoins, escrowVoided,
      postings: payoutPostings(options.account ?? plant.id, defenderSuncoins),
    };
  }

  const overload = plan.reaction.id === 'overload' && !plant.overloadUsed;
  let weightGrams = plant.weightGrams;
  if (overload && !options.fixedWeight) {
    if (!options.random) throw new EngineError('MISSING_WEIGHT_DRAW', 'Overload requires a weight draw.');
    weightGrams = overloadWeight(weightGrams, options.random);
  }
  const next: Plant = {
    ...checked,
    strikes: [...plant.strikes, plan.weather],
    goodReactions: plant.goodReactions + Number(plan.reaction.class === 'good'),
    glassShell: plant.glassShell || plan.reaction.id === 'glasswort',
    overloadUsed: plant.overloadUsed || overload,
    weightGrams,
    ...(plan.reaction.id === 'eclipse' ? { eclipseFrame: true } : {}),
    ...(plan.reaction.id === 'black_ice' ? { beaconCloakedUntilMs: options.nowMs + REACTIONS.black_ice.cloakMinutes * 60_000 } : {}),
    ...(plan.reaction.id === 'fracture' && canDropFracture(plant) ? { fracturePending: true } : {}),
  };
  return { ...result, plant: next, outcome: 'accepted' };
}

export function utcDay(nowMs: number): number {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new EngineError('INVALID_TIME', 'Expected a UTC timestamp in milliseconds.');
  return Math.floor(nowMs / 86_400_000);
}

export function growthReadyAt(plantedAtMs: number, rarity: Rarity, fertilized = false): number {
  utcDay(plantedAtMs);
  const ready = plantedAtMs + (WEATHER.growthMinutes[rarity] - (fertilized ? WEATHER.fertilizerMinutes : 0)) * 60_000;
  utcDay(ready);
  return ready;
}

export interface FractureLedger {
  readonly day: number;
  readonly seedsDropped: number;
}

export interface FractureSeed {
  readonly rarity: 'rare';
  readonly bound: true;
  readonly no_fracture_drop: true;
}

export interface HarvestOptions {
  readonly nowMs: number;
  readonly account: string;
  readonly escrowAccount?: string;
  readonly fracture?: FractureLedger;
}

export function harvestPlant(plant: Plant, options: HarvestOptions) {
  if (plant.terminal || plant.harvestDisabled || options.nowMs < (plant.readyAtMs ?? 0)) {
    throw new EngineError('HARVEST_UNAVAILABLE', 'You can’t harvest this plant right now.');
  }
  const day = utcDay(options.nowMs);
  const fractureEligible = plant.fracturePending && canDropFracture(plant);
  if (fractureEligible && !options.fracture) {
    throw new EngineError('MISSING_FRACTURE_LEDGER', 'Fracture harvest requires the account’s daily seed ledger.');
  }
  const seedsDropped = options.fracture?.day === day ? options.fracture.seedsDropped : 0;
  assertMoney(seedsDropped);
  const grossSuncoins = suncoins(plant);
  const escrowReleased = plant.escrowClaim ?? 0;
  assertMoney(plant.releasedTransfers);
  const defenderSuncoins = grossSuncoins - plant.releasedTransfers - escrowReleased;
  assertMoney(defenderSuncoins);
  assertMoney(escrowReleased);
  const drop = REACTIONS.fracture.boundRareSeeds;
  const seeds: FractureSeed[] = fractureEligible && seedsDropped + drop <= REACTIONS.fracture.seedsPerAccountDay
    ? Array.from({ length: drop }, () => ({ rarity: 'rare', bound: true, no_fracture_drop: true }))
    : [];
  const settled: Plant = { ...plant, terminal: 'harvest', escrowClaim: 0 };
  return {
    plant: settled, appraisal: plantAppraisal(plant), grossSuncoins, defenderSuncoins, escrowReleased, seeds,
    fracture: { day, seedsDropped: seedsDropped + seeds.length },
    postings: payoutPostings(options.account, defenderSuncoins, escrowReleased, options.escrowAccount),
  };
}
