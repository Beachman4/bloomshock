import { UA } from './constants.js';
import { assertMoney, EngineError } from './errors.js';

function rate(value: number): void {
  if (!(value >= 0 && value <= 1)) throw new EngineError('INVALID_RATE', 'Expected a rate in [0, 1].');
}

function netContribution(grossIap: number, netAds: number, installs: number, refundRate: number): number {
  return grossIap * UA.netReceiptRate * (1 - refundRate) + netAds - UA.variableCostCentsPerInstall * installs;
}

/** Net contribution in cents. A modeled receipt can include fractional cents. */
export function netRevenue(grossIapCents: number, netAdRevenueCents: number, installs: number, refundRate: number): number {
  [grossIapCents, netAdRevenueCents, installs].forEach(assertMoney);
  rate(refundRate);
  return netContribution(grossIapCents, netAdRevenueCents, installs, refundRate);
}

/** Modeled gross cents per payer, or null if no IAP can contribute. */
export function targetGrossArppu(cpiCents: number, netAdArpuCents: number, payerConversion: number, refundRate: number): number | null {
  assertMoney(cpiCents);
  if (!Number.isFinite(netAdArpuCents) || netAdArpuCents < 0) {
    throw new EngineError('INVALID_AD_ARPU', 'Expected a non-negative finite ad ARPU.');
  }
  rate(payerConversion);
  rate(refundRate);
  const denominator = payerConversion * UA.netReceiptRate * (1 - refundRate);
  return denominator === 0 ? null : (UA.gate.ordinaryRoas * cpiCents + UA.variableCostCentsPerInstall - netAdArpuCents) / denominator;
}

export function nextUaBudget(settledCashCents: number, liabilitiesCents: number, operatingReserveCents: number): number {
  [settledCashCents, liabilitiesCents, operatingReserveCents].forEach(assertMoney);
  return Math.max(0, settledCashCents - liabilitiesCents - operatingReserveCents);
}

export type UaScenario = keyof typeof UA.scenarios;
export function uaProjections(scenario: UaScenario) {
  const { cpiCents, installs, projections } = UA.scenarios[scenario];
  // The budget/CPI quotient gives the unrounded install estimate behind the published ROAS cells.
  const modeledInstalls = UA.seedBudgetCents / cpiCents;
  return projections.map(([conversion, grossArppu, netAdArpu], i) => ({
    day: UA.days[i]!,
    displayedInstalls: installs,
    modeledInstalls,
    netRoas: netContribution(modeledInstalls * conversion * grossArppu * 100, modeledInstalls * netAdArpu * 100,
      modeledInstalls, UA.refundRate) / UA.seedBudgetCents,
  }));
}

export interface UaPayer {
  readonly payerId: string;
  readonly grossIapCents: number;
  readonly refundedIapCents: number;
  /** Attributable net ad revenue already included in the cohort's net ad revenue. */
  readonly netAdRevenueCents?: number;
}

export interface UaCohort {
  /** Caller assigns distinct IDs to independently acquired, disjoint groups. */
  readonly cohortId: string;
  readonly installs: number;
  readonly acquisitionSpendCents: number;
  readonly netAdRevenueCents: number;
  readonly retainedD1: number;
  readonly retainedD7: number;
  readonly payers: readonly UaPayer[];
}

export type UaCohortFailure = 'installs' | 'ordinary_roas' | 'top_payer_excluded_roas' | 'd1_retention' | 'd7_retention' | 'd7_conversion';

export function evaluateUaScaleGate(cohorts: readonly UaCohort[]) {
  const cohortIds = new Set<string>();
  const gate = UA.gate;
  const results = cohorts.map(cohort => {
    const { cohortId, installs, acquisitionSpendCents, netAdRevenueCents, retainedD1, retainedD7, payers } = cohort;
    [installs, acquisitionSpendCents, netAdRevenueCents, retainedD1, retainedD7].forEach(assertMoney);
    if (!cohortId.trim() || cohortIds.has(cohortId) || acquisitionSpendCents === 0 || retainedD1 > installs ||
        retainedD7 > installs || payers.length > installs) {
      throw new EngineError('INVALID_COHORT', 'Expected a distinct cohort, positive spend, and valid counts.');
    }
    cohortIds.add(cohortId);
    const payerIds = new Set<string>();
    let totalNetBasis = 0n;
    let payerNetAds = 0n;
    let top: UaPayer | undefined;
    for (const payer of payers) {
      assertMoney(payer.grossIapCents);
      assertMoney(payer.refundedIapCents);
      assertMoney(payer.netAdRevenueCents ?? 0);
      if (!payer.payerId.trim() || payerIds.has(payer.payerId) || payer.grossIapCents === 0 || payer.refundedIapCents > payer.grossIapCents) {
        throw new EngineError('INVALID_PAYER', 'Expected unique payers with positive gross and valid refunds.');
      }
      payerIds.add(payer.payerId);
      totalNetBasis += BigInt(payer.grossIapCents - payer.refundedIapCents);
      payerNetAds += BigInt(payer.netAdRevenueCents ?? 0);
      if (!top || payer.grossIapCents > top.grossIapCents ||
          (payer.grossIapCents === top.grossIapCents && payer.refundedIapCents < top.refundedIapCents) ||
          (payer.grossIapCents === top.grossIapCents && payer.refundedIapCents === top.refundedIapCents && payer.payerId < top.payerId)) {
        top = payer;
      }
    }
    if (payerNetAds > BigInt(netAdRevenueCents)) {
      throw new EngineError('INVALID_COHORT_AD_REVENUE', 'Payer-attributed ads exceed total cohort ad revenue.');
    }
    const topBasis = top ? BigInt(top.grossIapCents - top.refundedIapCents) : 0n;
    // Contributions in hundredths of a cent keep threshold comparisons exact.
    const receiptPercent = BigInt(Math.round(UA.netReceiptRate * 100));
    const net = totalNetBasis * receiptPercent + (BigInt(netAdRevenueCents) - BigInt(UA.variableCostCentsPerInstall) * BigInt(installs)) * 100n;
    const excluded = net - topBasis * receiptPercent - BigInt(top?.netAdRevenueCents ?? 0) * 100n;
    const spend = BigInt(acquisitionSpendCents);
    const failures: UaCohortFailure[] = [];
    if (installs < gate.minInstalls) failures.push('installs');
    if (net < spend * BigInt(Math.round(gate.ordinaryRoas * 100))) failures.push('ordinary_roas');
    if (excluded < spend * BigInt(Math.round(gate.topPayerExcludedRoas * 100))) failures.push('top_payer_excluded_roas');
    if (installs === 0 || retainedD1 / installs < gate.day1Retention) failures.push('d1_retention');
    if (installs === 0 || retainedD7 / installs < gate.day7Retention) failures.push('d7_retention');
    if (installs === 0 || payers.length / installs < gate.day7Conversion) failures.push('d7_conversion');
    return {
      cohortId, failures, ordinaryRoas: Number(net) / acquisitionSpendCents / 100,
      topPayerExcludedRoas: Number(excluded) / acquisitionSpendCents / 100, excludedPayerId: top?.payerId ?? null,
    };
  });
  const qualifyingCohorts = results.filter(result => result.failures.length === 0).length;
  return {
    passed: qualifyingCohorts >= gate.minCohorts, qualifyingCohorts, cohorts: results,
    failures: qualifyingCohorts < gate.minCohorts ? ['independent_qualifying_cohorts'] as const : [],
  };
}

export type UaStore = 'apple' | 'google';
export interface DatedUaSettlement {
  readonly settledAtMs: number;
  readonly amountCents: number;
}

/** UTC estimate; Apple takes the caller-supplied fiscal month end. */
export function estimateUaSettlement(store: UaStore, periodEndMs: number, amountCents: number) {
  assertMoney(periodEndMs);
  assertMoney(amountCents);
  const periodEnd = new Date(periodEndMs);
  if (!Number.isFinite(periodEnd.getTime())) throw new EngineError('INVALID_SETTLEMENT_DATE', 'Expected a valid UTC date.');
  const settledAtMs = store === 'apple'
    ? periodEndMs + UA.settlement.appleDaysAfterFiscalMonthApprox * 86_400_000
    : Date.UTC(periodEnd.getUTCFullYear(), periodEnd.getUTCMonth() + 1, UA.settlement.googleFollowingMonthDayApprox);
  if (!Number.isFinite(new Date(settledAtMs).getTime())) throw new EngineError('INVALID_SETTLEMENT_DATE', 'Invalid settlement date.');
  return { expectedAtMs: settledAtMs, amountCents };
}

/** Pass confirmed cash entries only. Estimated payout dates do not confirm a receipt. */
export function settledUaCash(settlements: readonly DatedUaSettlement[], asOfMs: number): number {
  assertMoney(asOfMs);
  let cash = 0;
  for (const { settledAtMs, amountCents } of settlements) {
    assertMoney(settledAtMs);
    assertMoney(amountCents);
    if (settledAtMs <= asOfMs) cash += amountCents;
  }
  assertMoney(cash);
  return cash;
}
