import { describe, expect, it } from 'vitest';
import {
  ACTIVE_ROSTERS, AUCTION, BELL_JAR, CURRENCIES, DAILY_STORM, ECONOMY, EngineError, GACHA,
  M, PET_ROSTER, R, RAID, REACTIONS, SKU_REGISTRY, SplitMix64, UA, WEATHER, WEIGHT_TIERS,
  bellJarPrice, dailyStormForecastStream, dailyStormShatterRoll, displayAppraisal, disputeCredit,
  floorStable, legacyFromBalance, normalizedEV, offlineStream, overloadWeight, previewStrike, rollWeight,
  shatterPayout, shatterProbability, spendableSuncoins,
} from '../src/index.js';

function draws(...values: number[]): () => number {
  let index = 0;
  return () => values[index++]!;
}

describe('deterministic random streams', () => {
  it('matches the seed-zero SplitMix64 reference vector and 53-bit conversion', () => {
    const rng = new SplitMix64(0n);
    expect([rng.nextUint64(), rng.nextUint64(), rng.nextUint64()]).toEqual([
      0xe220a8397b1dcdafn, 0x6e789e6aa1b965f4n, 0x06c45d188009454fn,
    ]);
    expect(new SplitMix64(0n).nextDouble()).toBe(Number(0xe220a8397b1dcdafn >> 11n) / 2 ** 53);
    expect(new SplitMix64(2n ** 64n).nextDouble()).toBe(new SplitMix64(0n).nextDouble());
  });

  it('mixes key types and boundaries and separates Daily Storm domains', () => {
    const a = offlineStream('epoch', 'ab', 'c', 4).nextUint64();
    expect(offlineStream('epoch', 'ab', 'c', 4).nextUint64()).toBe(a);
    expect(offlineStream('epoch', 'a', 'bc', 4).nextUint64()).not.toBe(a);
    expect(offlineStream('epoch', 'ab', 'c', '4').nextUint64()).not.toBe(a);
    const roll = dailyStormShatterRoll('storm', 2, 3);
    expect(roll).toBe(dailyStormShatterRoll('storm', 2, 3));
    expect(roll).not.toBe(dailyStormShatterRoll('storm', 3, 2));
    const forecast = dailyStormForecastStream('storm');
    expect(forecast.nextDouble()).not.toBe(roll);
    expect(dailyStormForecastStream('storm').nextDouble()).not.toBe(forecast.nextDouble());
  });
});

describe('payouts and decision EV', () => {
  it('reproduces the FTUE trophy and the Aurora ad preview', () => {
    expect(R(5, 3)).toBe(885.9375);
    expect(R(5, 4)).toBe(885.9375);
    expect(M(885.9375)).toBeCloseTo(813.98611486, 8);
    expect(displayAppraisal(400, 5, 3, 5000)).toBe(1_627_972);
    expect(M(R(4, 2)).toFixed(2)).toBe('230.84');
    expect(M(R(5, 3)).toFixed(2)).toBe('813.99');
    expect((M(R(5, 3)) / M(R(4, 2))).toFixed(2)).toBe('3.53');
    expect(shatterProbability(5, 'good')).toBe(.45);
    expect(shatterProbability(1, 'good')).toBe(0);
    expect(shatterProbability(2, 'bad')).toBe(.15);
    expect(shatterProbability(5, 'bad', 100)).toBe(.95);
    expect(shatterPayout(793)).toBe(198);
    expect(shatterPayout(Number.MAX_SAFE_INTEGER)).toBe(2_251_799_813_685_247);
    expect(floorStable(1121.9999999999998)).toBe(1122);
    expect(spendableSuncoins(120, 5, 3, 4_499_999)).toBe(12_000);
    expect(() => shatterPayout(-3)).toThrow(EngineError);
  });

  it.each([
    [3, 'good', '1.345', '4.030'], [3, 'neutral', '1.019', '2.244'], [3, 'bad', '0.865', '1.795'],
    [4, 'good', '1.396', '2.581'], [4, 'neutral', '1.015', '1.362'], [4, 'bad', '0.806', '0.991'],
    [5, 'good', '1.472', '1.939'], [5, 'neutral', '1.010', '0.967'], [5, 'bad', '0.725', '0.604'],
  ] as const)('reproduces strike %i %s reference EV', (strike, reaction, suncoins, appraisal) => {
    const ev = normalizedEV(strike, reaction);
    expect(ev.suncoins.toFixed(3)).toBe(suncoins);
    expect(ev.appraisal.toFixed(3)).toBe(appraisal);
  });

  it('applies the live shell and already-released transfers to both branches', () => {
    const preview = previewStrike({
      baseValue: 120, weightGrams: 2000, stacks: 2, goodReactions: 0, reaction: 'neutral',
      raidProbability: .4, releasedTransfers: 100, glassShell: true,
    });
    expect(preview.harvestNowSuncoins).toBe(692);
    expect(preview.expectedSuncoins).toBe(.75 * 1122 + .25 * 792 - 100);
    expect(preview.suncoinRatio).toBeCloseTo((.75 * 1122 + .25 * 792 - 100) / 692, 12);
    expect(preview.expectedAppraisal).toBe(.75 * 10039 + .25 * 3355);
  });

  it('uses the current raid risk and shatter salvage before any transfer', () => {
    const preview = previewStrike({
      baseValue: 120, weightGrams: 2000, stacks: 2, goodReactions: 0, reaction: 'neutral', raidProbability: .4,
    });
    expect(preview.expectedSuncoins).toBeCloseTo(.75 * (1122 - .4 * 280) + .25 * 198, 12);
    expect(preview.expectedAppraisal).toBe(.75 * 10039);
  });

  it('integrates the final gram of the Overload tail and knocks out appraisal on shatter', () => {
    const weight = 4_499_998;
    const lastGramMass = .00001 * (1 - Math.log(4499.999 / 1000) / Math.log(4.5));
    const factor = 120 * (1 + 9999 * (63 - 1) / (9999 + 63 - 1));
    const expected = .9 * (
      (1 - lastGramMass) * Math.floor(factor * weight / 1000) +
      lastGramMass * Math.floor(factor * (weight + 1) / 1000)
    );
    const preview = previewStrike({
      baseValue: 120, weightGrams: weight, stacks: 2, goodReactions: 0, reaction: 'good', raidProbability: 0, overload: true,
    });
    expect(preview.expectedAppraisal).toBeCloseTo(expected, 7);
  });

  it('uses all six weight tiers and floors the log-uniform draw to grams', () => {
    expect(WEIGHT_TIERS.map(tier => tier.probability)).toEqual([.75, .20, .04, .009, .00099, .00001]);
    expect(WEIGHT_TIERS.reduce((sum, tier) => sum + tier.probability, 0)).toBeCloseTo(1, 15);
    const cuts = [0, .75, .95, .99, .999, .99999, 1];
    const weights = [1000, 3000, 10_000, 50_000, 250_000, 1_000_000, 4_500_000];
    for (let index = 0; index < 6; index++) {
      expect(rollWeight(draws(cuts[index]!, 0))).toBe(weights[index]);
      expect(rollWeight(draws(cuts[index + 1]! - 1e-12, 1 - 2 ** -53))).toBe(weights[index + 1]! - 1);
    }
    expect(rollWeight(draws(0, .5))).toBe(1732);
    expect(overloadWeight(2000, draws(0, .5))).toBe(2000);
    expect(overloadWeight(2000, draws(.95, 0))).toBe(10_000);
    expect(() => rollWeight(draws(1, 0))).toThrow(EngineError);
  });

  it('caps cumulative dispute credits and rounds Bell Jar prices up', () => {
    expect(legacyFromBalance(0)).toBe(0);
    expect(legacyFromBalance(18_000)).toBe(50);
    expect(legacyFromBalance(198_000)).toBe(100);
    expect(legacyFromBalance(Number.MAX_SAFE_INTEGER)).toBe(100);
    let credited = 50;
    for (const cumulative of [1000, 12_345, 70_000, 180_000, Number.MAX_SAFE_INTEGER]) {
      credited += disputeCredit(18_000, cumulative, credited);
      expect(credited).toBeLessThanOrEqual(100);
    }
    expect(credited).toBe(100);
    expect(disputeCredit(18_000, 180_000, 100)).toBe(0);
    expect(bellJarPrice(1001)).toBe(1252);
    expect(bellJarPrice(1001, true)).toBe(1001);
  });
});

describe('immutable design data', () => {
  it('matches every SKU id and price and the full prestige catalog total', () => {
    expect(Object.fromEntries(Object.entries(SKU_REGISTRY).map(([id, sku]) => [id, sku.priceCents]))).toEqual({
      bs_dew_099: 99, bs_dew_499: 499, bs_dew_999: 999, bs_dew_1999: 1999, bs_dew_4999: 4999,
      bs_dew_9999: 9999, bs_dew_19999: 19999, bs_totem_1999: 1999, bs_totem_4999: 4999, bs_totem_9999: 9999,
      bs_arch_9999: 9999, bs_gal_4999: 4999, bs_petevo_4999: 4999, bs_wx_9999: 9999, bs_set_4999: 4999,
      bs_starter_099: 99, bs_starter_299: 299, bs_hatch_499: 499, bs_gh_pass_999: 999,
      bs_season_1499: 1499, bs_petset_1999: 1999, bs_gallery_4999: 4999,
    });
    const prestige = Object.values(SKU_REGISTRY).filter(sku => sku.cap === 'once_per_item');
    expect(prestige.map(sku => sku.entitlements.itemCount)).toEqual([12, 24, 32, 12, 12]);
    expect(prestige.reduce((sum, sku) => sum + sku.entitlements.itemCount * sku.priceCents, 0)).toBe(579_908);
    expect(Object.values(SKU_REGISTRY).filter(sku => 'fulfillmentFailure' in sku)
      .map(sku => sku.fulfillmentFailure.dewdrops.amount)).toEqual([2300, 6000, 12500]);
    expect(SKU_REGISTRY.bs_starter_099.excludes).toBe('bs_starter_299');
    expect(SKU_REGISTRY.bs_starter_299.excludes).toBe('bs_starter_099');
  });

  it('reconciles the economy rows and mature budget', () => {
    const seedClasses = Object.values(ECONOMY.seedClasses);
    expect(seedClasses.reduce((sum, row) => sum + row.dailySpend, 0)).toBe(3500);
    expect(seedClasses.reduce((sum, row) => sum + row.averagePayout * row.dailyHarvests, 0)).toBe(7000);
    expect(seedClasses.reduce((sum, row) => sum + row.dailyHarvests, 0)).toBeCloseTo(36.1, 12);
    expect(Object.values(ECONOMY.faucets).reduce((sum, amount) => sum + amount, 0)).toBe(10_000);
    expect(Object.values(ECONOMY.sinks).reduce((sum, amount) => sum + amount, 0)).toBe(9500);
  });

  it('sets the roster, base odds, pity curve and overflow values', () => {
    expect(new Set(Object.values(PET_ROSTER).flat()).size).toBe(68);
    expect(ACTIVE_ROSTERS.launch.filter(id => id.startsWith('pet_m_'))).toHaveLength(16);
    expect(ACTIVE_ROSTERS.year1.filter(id => id.startsWith('pet_m_'))).toHaveLength(32);
    expect(GACHA.odds).toEqual({ common: .55, rare: .32, epic: .12, mythic: .01 });
    expect(GACHA.pity).toEqual({ baseThrough: 60, increasePerPull: .02, guaranteeAt: 80, expectedPulls: 49.711 });
    expect(GACHA.fusionCopies).toEqual([1, 2, 4, 8, 16]);
    expect(GACHA.dust).toEqual({ common: 5, rare: 15, epic: 40 });
    expect(GACHA.essence).toEqual({ overflow: 100, targetCraft: 400 });
  });

  it('freezes config trees and preserves core limits', () => {
    function expectFrozen(value: unknown): void {
      if (value !== null && typeof value === 'object') {
        expect(Object.isFrozen(value)).toBe(true);
        Object.values(value).forEach(expectFrozen);
      }
    }
    [ACTIVE_ROSTERS, AUCTION, BELL_JAR, CURRENCIES, DAILY_STORM, ECONOMY, GACHA, PET_ROSTER,
      RAID, REACTIONS, SKU_REGISTRY, UA, WEATHER, WEIGHT_TIERS].forEach(expectFrozen);
    expect(Object.values(CURRENCIES).map(currency => currency.glyph)).toEqual(['✦', '☀', '💧', '🏛', '✧', '❀']);
    expect(Object.values(WEATHER.odds)).toEqual([.25, .22, .18, .16, .12, .07]);
    expect([WEATHER.epochMinutes, WEATHER.exactEpochs, WEATHER.bandEpochs, WEATHER.maxChecks]).toEqual([12, 3, 3, 6]);
    expect(Object.keys(REACTIONS)).toHaveLength(7);
    expect(RAID.cutPercents).toEqual([30, 60, 100]);
    expect(AUCTION.closeMinutesBeforeReset).toBe(4330);
    expect(Object.values(DAILY_STORM.tray)).toEqual([8, 1, 2, 2, 2]);
    expect(DAILY_STORM.medals).toEqual({ bronze: 40, silver: 65, gold: 85, storm: 100 });
    expect(BELL_JAR.free).toEqual({ slots: 1, expiryHours: 10 });
    expect(BELL_JAR.pass).toEqual({ slots: 2, expiryHours: 14 });
    expect(UA.gate.minInstalls).toBe(300);
    expect(UA.scenarios.scaleGate.projections[2]).toEqual([.06, 24.5, .08, 1.265]);
  });
});
