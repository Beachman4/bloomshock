import { describe, expect, it } from 'vitest';
import { estimateUaSettlement, evaluateUaScaleGate, netRevenue, nextUaBudget, settledUaCash, targetGrossArppu, uaProjections } from '../src/index.js';
import type { UaCohort } from '../src/index.js';

const cohort: UaCohort = {
  cohortId: 'a', installs: 300, acquisitionSpendCents: 20_000, netAdRevenueCents: 1200, retainedD1: 135, retainedD7: 60,
  payers: [
    { payerId: 'top', grossIapCents: 7000, refundedIapCents: 1000 },
    ...Array.from({ length: 17 }, (_, i) => ({ payerId: `payer-${i}`, grossIapCents: 1500, refundedIapCents: 0 })),
  ],
};

describe('GDD §7.1 UA', () => {
  it('includes refunds, variable install cost, and fees', () => {
    expect(netRevenue(20_000, 500, 100, .02)).toBe(16_760);
    expect(targetGrossArppu(100, 8, .06, .02)).toBeCloseTo(2320.928371, 6);
    expect(targetGrossArppu(100, 8, 0, .02)).toBeNull();
    expect(targetGrossArppu(100, 8, .06, 1)).toBeNull();
    expect(() => netRevenue(-1, 0, 1, .02)).toThrow();
  });

  it.each([
    ['downside', [1.0, 7.9, 21.4]], ['base', [6.7, 32.2, 75.3]], ['scaleGate', [16.7, 61.0, 126.5]],
  ] as const)('reproduces every published %s projection', (scenario, published) => {
    const projections = uaProjections(scenario);
    expect(projections.map(cell => cell.day)).toEqual([1, 3, 7]);
    expect(projections.map(cell => Math.round(cell.netRoas * 1000) / 10)).toEqual(published);
  });

  it('requires two distinct passing cohorts and removes one top payer at full acquisition cost', () => {
    const result = evaluateUaScaleGate([cohort, { ...cohort, cohortId: 'b' }]);
    expect(result).toMatchObject({ passed: true, qualifyingCohorts: 2, failures: [] });
    expect(result.cohorts[0]).toEqual({
      cohortId: 'a', failures: [], ordinaryRoas: 1.33875, topPayerExcludedRoas: 1.08375, excludedPayerId: 'top',
    });
    expect(evaluateUaScaleGate([cohort]).failures).toEqual(['independent_qualifying_cohorts']);
    expect(() => evaluateUaScaleGate([cohort, cohort])).toThrow(/distinct/);
  });

  it('reports each failed criterion, including exclusion with passing ordinary ROAS', () => {
    const whale = {
      ...cohort, acquisitionSpendCents: 23_000, payers: [
        { payerId: 'whale', grossIapCents: 15_000, refundedIapCents: 0 }, ...cohort.payers.slice(1),
      ],
    };
    const low = { ...cohort, cohortId: 'b', installs: 299, retainedD1: 134, retainedD7: 59, payers: [] };
    const result = evaluateUaScaleGate([whale, low]);
    expect(result.passed).toBe(false);
    expect(result.cohorts[0]?.failures).toEqual(['top_payer_excluded_roas']);
    expect(result.cohorts[1]?.failures).toEqual([
      'installs', 'ordinary_roas', 'top_payer_excluded_roas', 'd1_retention', 'd7_retention', 'd7_conversion',
    ]);
  });

  it('excludes attributable net ads only for the selected top spender', () => {
    const top = { payerId: 'top', grossIapCents: 7000, refundedIapCents: 1000, netAdRevenueCents: 500 };
    const result = evaluateUaScaleGate([{ ...cohort, payers: [top, ...cohort.payers.slice(1)] }]);
    expect(result.cohorts[0]).toMatchObject({ ordinaryRoas: 1.33875, topPayerExcludedRoas: 1.05875 });
  });

  it('models platform payout dates without treating estimates as cash', () => {
    const apple = estimateUaSettlement('apple', Date.UTC(2026, 11, 26), 2500);
    const google = estimateUaSettlement('google', Date.UTC(2026, 11, 31), 1000);
    expect(apple).toEqual({ expectedAtMs: Date.UTC(2027, 1, 9), amountCents: 2500 });
    expect(google).toEqual({ expectedAtMs: Date.UTC(2027, 0, 15), amountCents: 1000 });
    const confirmed = [{ settledAtMs: Date.UTC(2027, 0, 16), amountCents: 1000 }];
    expect(settledUaCash(confirmed, Date.UTC(2027, 0, 15))).toBe(0);
    expect(nextUaBudget(settledUaCash(confirmed, Date.UTC(2027, 0, 16)), 300, 500)).toBe(200);
    expect(nextUaBudget(100, 300, 500)).toBe(0);
  });
});
