import { expect, it } from 'vitest';
import { displayAppraisal, floorStable, M, previewStrike, R, spendableSuncoins, WEIGHT_TIERS } from '../src/index.js';

it('matches discrete Overload coin floors and stays within a gram of brute-force appraisal', () => {
  const baseValue = 1250;
  const weightGrams = 1275;
  const stacks = 4;
  const prior = 2;
  const factor = baseValue * M(R(5, 3));
  let coins = 0;
  let appraisal = 0;
  for (const { lowerKg, upperKg, probability } of WEIGHT_TIERS) {
    const low = lowerKg * 1000;
    const high = upperKg * 1000;
    const scale = probability / Math.log(high / low);
    for (let gram = low; gram < high; gram++) {
      const mass = Math.log1p(1 / gram) * scale;
      const g = Math.max(gram, weightGrams);
      const gross = floorStable(baseValue * Math.min(100, 37 * 1.15 ** 3 * (1 + .1 * Math.log2(g / 1000))));
      coins += mass * (gross - .4 * Math.floor(gross / 4));
      appraisal += mass * floorStable(factor * g / 1000);
    }
  }
  const result = previewStrike({ baseValue, weightGrams, stacks, goodReactions: prior, reaction: 'good', raidProbability: .4, overload: true });
  const pre = spendableSuncoins(baseValue, stacks, prior, weightGrams);
  expect(result.expectedSuncoins).toBeCloseTo(.55 * coins + .45 * Math.floor(pre / 4), 6);
  const oneGram = displayAppraisal(baseValue, 5, 3, 1000) / 1000 + 1;
  expect(Math.abs(result.expectedAppraisal - .55 * appraisal)).toBeLessThan(oneGram);
});

it('deducts Lantern escrow only from branches that keep a harvest payout', () => {
  const input = { baseValue: 120, weightGrams: 1000, stacks: 2, goodReactions: 0, reaction: 'neutral', raidProbability: .4,
    releasedTransfers: 150, escrowClaim: 70 } as const;
  // H = 720, S = 1020, and failure pays 180 gross or retains H under a shell.
  expect(previewStrike(input).harvestNowSuncoins).toBe(500);
  expect(previewStrike(input).expectedSuncoins).toBe(.75 * 950 + .25 * 180 - 150);
  expect(previewStrike({ ...input, glassShell: true }).expectedSuncoins).toBe(.75 * 950 + .25 * 650 - 150);
});
