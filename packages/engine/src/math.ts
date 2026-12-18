import { BELL_JAR, GENES, LEGACY, RAID, REACTION_CLASSES, STRIKE_MATH, WEIGHT_TIERS } from './constants.js';
import { assertMoney, EngineError } from './errors.js';
import { uniformDraw } from './prng.js';
import type { GenePattern, GeneVariant, RandomSource, ReactionClass } from './types.js';

export function floorStable(value: number): number {
  return Math.floor(value + Math.max(1, Math.abs(value)) * 1e-12);
}

function validateStacks(stacks: number, reactions: number): void {
  if (!Number.isInteger(stacks) || stacks < 0 || stacks > 5 ||
      !Number.isSafeInteger(reactions) || reactions < 0) {
    throw new EngineError('INVALID_STACKS', 'Expected 0–5 stacks and a non-negative integer reaction count.');
  }
}

function validateWeight(weightGrams: number): void {
  assertMoney(weightGrams);
  if (weightGrams === 0) throw new EngineError('INVALID_WEIGHT', 'Weight must be positive.');
}

export function R(stacks: number, goodReactions: number): number {
  validateStacks(stacks, goodReactions);
  const growth = STRIKE_MATH.g.slice(1, stacks + 1).reduce<number>((product, factor) => product * factor, 1);
  return growth * REACTION_CLASSES.good.appraisalMultiplier ** Math.min(goodReactions, STRIKE_MATH.maxGoodReactions);
}

export function M(rawMultiplier: number): number {
  if (!Number.isFinite(rawMultiplier) || rawMultiplier < 1) {
    throw new EngineError('INVALID_MULTIPLIER', 'Expected a finite multiplier of at least 1.');
  }
  const excess = rawMultiplier - 1;
  return 1 + STRIKE_MATH.hyperbolicScale * (excess / (STRIKE_MATH.hyperbolicScale + excess));
}

export function geneAppraisalMultiplier(gene?: GeneVariant | null): number {
  return gene ? GENES.variants[gene].appraisalMultiplier : 1;
}

export function geneShatterDeltaPoints(gene?: GeneVariant | null): number {
  return gene ? GENES.variants[gene].shatterDeltaPoints : 0;
}

export function isGeneSterile(gene?: GeneVariant | null): boolean {
  return gene ? GENES.variants[gene].sterile : false;
}

export function rollPlantGene(random: RandomSource): { readonly gene?: GeneVariant; readonly genePattern?: GenePattern } {
  const draw = uniformDraw(random);
  if (draw < GENES.odds.ghost) return { gene: 'ghost' };
  if (draw < GENES.odds.ghost + GENES.odds.half_moon) {
    const pattern = Math.floor(uniformDraw(random) * GENES.patterns) as GenePattern;
    return { gene: 'half_moon', genePattern: pattern };
  }
  return {};
}

export function rollMysteryBulbGene(
  medal: 'silver' | 'gold' | 'storm',
  random: RandomSource,
): { readonly gene: GeneVariant; readonly genePattern?: GenePattern } {
  const ghostOdds = GENES.mysteryBulb[medal].ghost;
  if (ghostOdds > 0 && uniformDraw(random) < ghostOdds) return { gene: 'ghost' };
  const pattern = Math.floor(uniformDraw(random) * GENES.patterns) as GenePattern;
  return { gene: 'half_moon', genePattern: pattern };
}

export function displayAppraisal(
  baseValue: number,
  stacks: number,
  goodReactions: number,
  weightGrams: number,
  gene?: GeneVariant | null,
): number {
  assertMoney(baseValue);
  validateWeight(weightGrams);
  return appraisalAtWeight(baseValue * M(R(stacks, goodReactions)) * geneAppraisalMultiplier(gene), weightGrams);
}

function appraisalAtWeight(factor: number, grams: number): number {
  const appraisal = floorStable(factor * (grams / 1000));
  assertMoney(appraisal);
  return appraisal;
}

function suncoinFactor(stacks: number, reactions: number): number {
  return STRIKE_MATH.D[stacks]! * REACTION_CLASSES.good.suncoinMultiplier ** Math.min(reactions, STRIKE_MATH.maxGoodReactions);
}

function suncoinsAtWeight(baseValue: number, factor: number, grams: number): number {
  const coins = floorStable(baseValue * Math.min(STRIKE_MATH.suncoinCap, factor * (1 + .10 * Math.log2(grams / 1000))));
  assertMoney(coins);
  return coins;
}

/** The general §3.4 formula, including its weight term at zero stacks. */
export function spendableSuncoins(baseValue: number, stacks: number, goodReactions: number, weightGrams: number): number {
  assertMoney(baseValue);
  validateStacks(stacks, goodReactions);
  validateWeight(weightGrams);
  return suncoinsAtWeight(baseValue, suncoinFactor(stacks, goodReactions), weightGrams);
}

function floorPercent(amount: number, percent: number): number {
  // Split the quotient and remainder to keep intermediate integers safe.
  return Math.floor(amount / 100) * percent + Math.floor((amount % 100) * percent / 100);
}

export function shatterPayout(preStrikeSuncoins: number): number {
  assertMoney(preStrikeSuncoins);
  return floorPercent(preStrikeSuncoins, STRIKE_MATH.shatterPayoutPercent);
}

export function rollWeight(random: RandomSource): number {
  const tierRoll = uniformDraw(random);
  const withinTier = uniformDraw(random);
  let boundary = 0;
  for (const { lowerKg, upperKg, probability } of WEIGHT_TIERS) {
    // The GDD odds are exact in units of 1 in 100,000.
    boundary += Math.round(probability * 100_000);
    if (tierRoll < boundary / 100_000) {
      return Math.min(upperKg * 1000 - 1, Math.floor(1000 * lowerKg * (upperKg / lowerKg) ** withinTier));
    }
  }
  throw new EngineError('INVALID_WEIGHT_TIER', 'Weight odds do not cover the draw.');
}

/** A floor changes the bottom of the distribution only. Consume exactly one weight roll. */
export function rollWeightAtLeast(random: RandomSource, floorGrams: number): number {
  assertMoney(floorGrams);
  if (floorGrams > 4_500_000) throw new EngineError('INVALID_WEIGHT', 'Floor exceeds the maximum plant weight.');
  return Math.max(floorGrams, rollWeight(random));
}

/** Keep the original draw or one independent additional draw, whichever is heavier. */
export function overloadWeight(weightGrams: number, random: RandomSource): number {
  validateWeight(weightGrams);
  return Math.max(weightGrams, rollWeight(random));
}

export function shatterProbability(strike: number, reaction: ReactionClass, shatterDeltaPoints: number = REACTION_CLASSES[reaction].shatterDeltaPoints): number {
  validateStacks(strike, 0);
  if (strike === 0 || !Number.isFinite(shatterDeltaPoints)) {
    throw new EngineError('INVALID_SHATTER_CHANCE', 'Expected a strike depth of 1–5 and a finite shatter adjustment.');
  }
  return Math.min(STRIKE_MATH.maxShatterPoints, Math.max(0, STRIKE_MATH.baseShatterPoints[strike]! + shatterDeltaPoints)) / 100;
}

export interface StrikePreviewInput {
  readonly baseValue: number;
  readonly weightGrams: number;
  readonly stacks: number;
  readonly goodReactions: number;
  readonly reaction: ReactionClass;
  readonly raidProbability: number;
  readonly releasedTransfers?: number;
  readonly escrowClaim?: number;
  readonly alreadyRaided?: boolean;
  readonly glassShell?: boolean;
  /** True when this strike grants the unused Overload draw. */
  readonly overload?: boolean;
  readonly gene?: GeneVariant | null;
}

export interface StrikePreview {
  readonly shatterProbability: number;
  readonly harvestNowSuncoins: number;
  readonly harvestNowAppraisal: number;
  readonly expectedSuncoins: number;
  /** Expected display appraisal, based on floored outcomes (approximated for broad Overload tiers). */
  readonly expectedAppraisal: number;
  /** A ratio is undefined if harvesting now is worth zero in that currency. */
  readonly suncoinRatio: number | null;
  /** Expected appraisal divided by current appraisal, using unfloored values. */
  readonly appraisalRatio: number | null;
}

function nextReactionCount(count: number, reaction: ReactionClass): number {
  return Math.min(STRIKE_MATH.maxGoodReactions, count + Number(reaction === 'good'));
}

function effectiveReaction(count: number, reaction: ReactionClass): ReactionClass {
  return count >= STRIKE_MATH.maxGoodReactions && reaction === 'good' ? 'neutral' : reaction;
}

/** GDD §3.4 normalized reference EV, before any live-state branches. */
export function normalizedEV(strike: 3 | 4 | 5, reaction: ReactionClass): { suncoins: number; appraisal: number } {
  const prior = strike - 3;
  const next = nextReactionCount(prior, reaction);
  const p = shatterProbability(strike, reaction);
  const h = spendableSuncoins(120, strike - 1, prior, 2000);
  const s = spendableSuncoins(120, strike, next, 2000);
  return {
    suncoins: ((1 - p) * (s - .4 * floorPercent(s, RAID.reservePercent)) + p * shatterPayout(h)) / h,
    appraisal: (1 - p) * M(R(strike, next)) / M(R(strike - 1, prior)),
  };
}

/** I-12. Coin payouts integrate exactly over the discrete weight distribution. */
export function previewStrike(input: StrikePreviewInput): StrikePreview {
  const { baseValue, weightGrams, stacks, goodReactions, releasedTransfers = 0, escrowClaim = 0 } = input;
  assertMoney(releasedTransfers);
  assertMoney(escrowClaim);
  const q = input.alreadyRaided || releasedTransfers > 0 || escrowClaim > 0 ? 0 : input.raidProbability;
  if (!(input.raidProbability >= 0 && input.raidProbability <= 1)) {
    throw new EngineError('INVALID_RAID_CHANCE', 'Expected a raid probability in [0, 1].');
  }
  const h = spendableSuncoins(baseValue, stacks, goodReactions, weightGrams);
  const geneMult = geneAppraisalMultiplier(input.gene);
  const currentAppraisalFactor = baseValue * M(R(stacks, goodReactions)) * geneMult;
  const rawAppraisal = currentAppraisalFactor * (weightGrams / 1000);
  const appraisal = appraisalAtWeight(currentAppraisalFactor, weightGrams);
  const reaction = effectiveReaction(goodReactions, input.reaction);
  const strike = stacks + 1;
  const p = shatterProbability(strike, reaction, REACTION_CLASSES[reaction].shatterDeltaPoints + geneShatterDeltaPoints(input.gene));
  const next = nextReactionCount(goodReactions, reaction);
  const suncoinMultiplier = suncoinFactor(strike, next);
  const appraisalFactor = baseValue * M(R(strike, next)) * geneMult;
  let successCoins = 0;
  let successAppraisal = 0;
  let rawSuccessAppraisal = 0;

  const addCoins = (gross: number, mass: number) => {
    successCoins += mass * (gross - q * floorPercent(gross, RAID.reservePercent));
  };
  const addOutcome = (grams: number, mass: number) => {
    addCoins(suncoinsAtWeight(baseValue, suncoinMultiplier, grams), mass);
    successAppraisal += mass * appraisalAtWeight(appraisalFactor, grams);
    rawSuccessAppraisal += mass * appraisalFactor * (grams / 1000);
  };

  if (input.overload && reaction !== 'neutral') {
    // Within a tier, the mass of gram g is log((g+1)/g) / log(upper/lower).
    // Collapse all draws below the existing weight into a single outcome.
    let keptMass = 0;
    for (const tier of WEIGHT_TIERS) {
      const low = tier.lowerKg * 1000;
      const high = tier.upperKg * 1000;
      const start = Math.min(high, Math.max(low, weightGrams));
      const scale = tier.probability / Math.log(high / low);
      keptMass += start === high ? tier.probability : scale * Math.log(start / low);
      if (high - start <= 32) {
        for (let grams = start; grams < high; grams++) addOutcome(grams, scale * Math.log1p(1 / grams));
        continue;
      }
      appraisalAtWeight(appraisalFactor, high - 1);
      // Integrate continuous grams with a half-gram correction. Within each
      // gram, the decreasing 1/g density shifts the mean from its midpoint
      // by at most 1/(4*g) grams. The final appraisal floor adds about one
      // unit of error before weighting by the reroll mass.
      const tierAppraisal = appraisalFactor / 1000 * scale * (high - start - .5 * Math.log(high / start));
      successAppraisal += tierAppraisal;
      rawSuccessAppraisal += tierAppraisal;
      const coinsAt = (grams: number) => suncoinsAtWeight(baseValue, suncoinMultiplier, grams);
      const minimum = coinsAt(start);
      const maximum = coinsAt(high - 1);
      if (minimum === maximum) {
        addCoins(minimum, scale * Math.log(high / start));
        continue;
      }
      const coinsPerLogWeight = baseValue * suncoinMultiplier;
      const net = (gross: number) => gross - q * floorPercent(gross, RAID.reservePercent);
      if (high - start < maximum - minimum) {
        for (let grams = start; grams < high; grams++) addCoins(coinsAt(grams), scale * Math.log1p(1 / grams));
        continue;
      }
      // Sum the coin steps from their integer-gram thresholds. Each step
      // contributes exactly its increment times the mass above its threshold.
      let tierCoins = net(minimum) * Math.log(high / start);
      const logHigh = Math.log(high);
      const exponentStep = 10 / (coinsPerLogWeight * (1 + 1e-12));
      const ratio = 2 ** exponentStep;
      let crossing = 1000 * 2 ** (exponentStep * (minimum + 1) - 10);
      for (let coins = minimum + 1; coins <= maximum; coins++) {
        let grams = Math.ceil(crossing);
        // Verify a crossing close enough to an integer for float roundoff
        // to affect the result. Search from the same discrete payout function.
        if (Math.abs(crossing - Math.round(crossing)) < 1e-6) {
          const rounded = Math.round(crossing);
          grams = coinsAt(rounded) >= coins ? rounded : rounded + 1;
        }
        const increment = 1 - (coins % (100 / RAID.reservePercent) === 0 ? q : 0);
        tierCoins += increment * (logHigh - Math.log(grams));
        // Refresh to bound accumulated roundoff while walking the geometric thresholds.
        crossing = coins % 256 === 0 ? 1000 * 2 ** (exponentStep * (coins + 1) - 10) : crossing * ratio;
      }
      successCoins += scale * tierCoins;
    }
    if (keptMass > 0) addOutcome(weightGrams, keptMass);
  } else {
    addOutcome(weightGrams, 1);
  }

  const harvestNowSuncoins = h - releasedTransfers - escrowClaim;
  const failCoins = input.glassShell ? h : shatterPayout(h);
  if (releasedTransfers > failCoins) {
    throw new EngineError('INVALID_TRANSFERS', 'Released transfers exceed the failure payout.');
  }
  assertMoney(harvestNowSuncoins);
  const expectedSuncoins = (1 - p) * (successCoins - escrowClaim) +
    p * (failCoins - (input.glassShell ? escrowClaim : 0)) - releasedTransfers;
  const expectedAppraisal = (1 - p) * successAppraisal + (input.glassShell ? p * appraisal : 0);
  return {
    shatterProbability: p, harvestNowSuncoins, harvestNowAppraisal: appraisal, expectedSuncoins, expectedAppraisal,
    suncoinRatio: harvestNowSuncoins === 0 ? null : expectedSuncoins / harvestNowSuncoins,
    appraisalRatio: rawAppraisal === 0 ? null :
      (1 - p) * rawSuccessAppraisal / rawAppraisal + (input.glassShell ? p : 0),
  };
}

export function legacyFromBalance(balance: number): number {
  assertMoney(balance);
  return Math.min(LEGACY.balanceCap, Math.floor(LEGACY.coefficient * Math.log10(1 + balance / LEGACY.balanceDivisor)));
}

export function disputeCredit(originalBalance: number, cumulativeReleasedDisputes: number, previouslyCreditedLegacy: number): number {
  assertMoney(originalBalance);
  assertMoney(cumulativeReleasedDisputes);
  assertMoney(previouslyCreditedLegacy);
  const capThreshold = LEGACY.balanceDivisor * (10 ** (LEGACY.balanceCap / LEGACY.coefficient) - 1);
  const total = legacyFromBalance(Math.min(capThreshold, originalBalance) + Math.min(capThreshold, cumulativeReleasedDisputes));
  if (previouslyCreditedLegacy > total) {
    throw new EngineError('INVALID_DISPUTE_CREDIT', 'Previously credited Legacy exceeds the cumulative entitlement.');
  }
  return total - previouslyCreditedLegacy;
}

export function bellJarPrice(lockedBasePrice: number, useGuildVoucher = false): number {
  assertMoney(lockedBasePrice);
  const result = useGuildVoucher ? lockedBasePrice : lockedBasePrice + Math.ceil(lockedBasePrice / 4);
  assertMoney(result);
  return result;
}
