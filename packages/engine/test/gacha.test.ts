import { describe, expect, it } from 'vitest';
import {
  craftMythic, expandHatchRoster, expectedMythicPulls, hatchBannerLocked, hatchDisclosure, hatchDrawBenchmarks,
  hatchRoster, mythicProbability, pityOdds, resolveHatch, SplitMix64, starsForCopies,
} from '../src/index.js';
import type { HatchPosting, HatchRequest, HatchState } from '../src/index.js';

const request: HatchRequest = {
  accountId: 'a', idempotencyKey: 'batch', probTableVersion: 'gacha_v1', rosterVersion: 'launch', target: 'pet_m_16', count: 1,
};
const initial: HatchState = {
  accountId: 'a', rosterVersion: 'launch', c: 0, copies: {},
  balances: { tickets: 1, promo: 0, purchased: 0, dust: 0, essence: 0 },
};

function completeLaunch(): Record<string, number> {
  return Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`pet_m_${String(i + 1).padStart(2, '0')}`, 16]));
}

function expectBalanced(postings: readonly HatchPosting[]): void {
  const totals = new Map<string, number>();
  for (const p of postings) {
    const key = p.currency + ('subledger' in p ? p.subledger : '');
    totals.set(key, (totals.get(key) ?? 0) + p.delta);
  }
  expect([...totals.values()].every(delta => delta === 0)).toBe(true);
}

describe('GDD §7.4 Hatchery', () => {
  it('calculates exact pity and conditional ordinary odds', () => {
    expect([1, 60, 61, 79, 80].map(mythicProbability)).toEqual([.01, .01, .03, .39, 1]);
    expect(pityOdds(60)).toMatchObject({ c: 60, n: 61, pullsToGuarantee: 20 });
    expect(pityOdds(60).rarityOdds.common).toBeCloseTo(.97 * 55 / 99, 12);
    expect(pityOdds(60).rarityOdds.rare).toBeCloseTo(.97 * 32 / 99, 12);
    expect(pityOdds(60).rarityOdds.epic).toBeCloseTo(.97 * 12 / 99, 12);
    expect(pityOdds(79).rarityOdds).toEqual({ mythic: 1, common: 0, rare: 0, epic: 0 });
    expect(() => pityOdds(80)).toThrow();
  });

  it('reproduces the analytic expectation and spend benchmarks', () => {
    expect(expectedMythicPulls()).toBeCloseTo(49.711124, 6);
    expect(hatchDrawBenchmarks()).toEqual({
      launchExpected: 9789, launchHardPity: 15753, year1Expected: 19578, year1HardPity: 31506, year1WithCatalog: 25377,
    });
  });

  it('reproduces the pity expectation in seeded simulation', () => {
    const random = new SplitMix64(20261216n);
    const trials = 50_000;
    let total = 0;
    let max = 0;
    for (let i = 0; i < trials; i++) {
      let n = 1;
      while (random.nextDouble() >= mythicProbability(n)) n++;
      max = Math.max(max, n);
      total += n;
    }
    expect(max).toBe(80);
    // The support [1, 80] bounds the standard error by 39.5/sqrt(50000).
    expect(Math.abs(total / trials - 49.711124)).toBeLessThan(.8);
  }, 30_000);

  it('discloses all item odds, targeting, price, and overflow/carryover rules', () => {
    const result = hatchDisclosure(initial, 'pet_m_16', '$0.77');
    expect(result.itemOdds).toHaveLength(52);
    expect(result.itemOdds.reduce((sum, item) => sum + item.probability, 0)).toBeCloseTo(1, 12);
    for (const [id, probability] of [['pet_c_01', .55 / 12], ['pet_r_01', .32 / 12], ['pet_e_01', .12 / 12], ['pet_m_01', 0], ['pet_m_16', .01]] as const) {
      expect(result.itemOdds.find(item => item.petId === id)?.probability).toBeCloseTo(probability, 12);
    }
    expect(result).toMatchObject({
      localizedPrice: '$0.77', target: 'pet_m_16', pullsToGuarantee: 80, probTableVersion: 'gacha_v1', pityCarriesOver: true,
      dust: { common: 5, rare: 15, epic: 40 }, essence: { overflow: 100, targetCraft: 400 },
      retarget: 'lowest_incomplete_pet_id', refund: 'original_funding',
    });
  });

  it.each([[.1, 'pet_c_12', 5], [.7, 'pet_r_12', 15], [.95, 'pet_e_12', 40]] as const)(
    'maps ordinary roll %f to uniform item selection and Dust-only overflow', (roll, petId, dust) => {
      const values = [roll, .999];
      const outcome = resolveHatch({ ...initial, copies: { [petId]: 16 } }, request, [], () => values.shift()!);
      expect(outcome.receipt.pulls[0]).toMatchObject({ petId, stars: 5 });
      expect(outcome.state).toMatchObject({ c: 1, copies: { [petId]: 16 }, balances: { tickets: 0, dust, essence: 0 } });
      expectBalanced(outcome.receipt.postings);
    },
  );

  it('completes the target, retargets by id, locks immediately, and refunds unused original funding', () => {
    const state = {
      ...initial, c: 79, copies: { ...completeLaunch(), pet_m_16: 15, pet_m_01: 15 },
      balances: { ...initial.balances, promo: 130, purchased: 170 },
    };
    const draws = [.999, .001];
    const result = resolveHatch(state, { ...request, count: 4 }, [], () => {
      if (!draws.length) throw new Error('Unused pull drew randomness');
      return draws.shift()!;
    });
    expect(result.receipt.pulls).toEqual([
      { petId: 'pet_m_16', rarity: 'mythic', stars: 5, funding: { tickets: 1, promo: 0, purchased: 0 }, refunded: false },
      { petId: 'pet_m_01', rarity: 'mythic', stars: 5, funding: { tickets: 0, promo: 100, purchased: 0 }, refunded: false },
      { funding: { tickets: 0, promo: 30, purchased: 70 }, refunded: true },
      { funding: { tickets: 0, promo: 0, purchased: 100 }, refunded: true },
    ]);
    expect(result.state.balances).toMatchObject({ tickets: 0, promo: 30, purchased: 170 });
    expect(result.state.c).toBe(0);
    expect(hatchBannerLocked(result.state)).toBe(true);
    expect(result.receipt.postings).toContainEqual({ account: 'account:a', currency: 'dewdrops', subledger: 'promo', delta: 30 });
    expect(result.receipt.postings).toContainEqual({ account: 'account:a', currency: 'dewdrops', subledger: 'purchased', delta: 100 });
    expectBalanced(result.receipt.postings);
    const retry = resolveHatch(result.state, { ...request, count: 4 }, [result.receipt], () => { throw new Error('retry drew'); });
    expect(retry).toEqual({ state: result.state, receipt: result.receipt, replayed: true });
    expect(() => resolveHatch(result.state, request, [result.receipt], () => 0)).toThrow(/that pull was already used/i);
    expect(state.balances).toMatchObject({ tickets: 1, promo: 130, purchased: 170 });
  });

  it('returns unused tickets and validates full funding and versions before RNG or mutation', () => {
    const state = {
      ...initial, c: 79, copies: { ...completeLaunch(), pet_m_16: 15 },
      balances: { ...initial.balances, tickets: 2 },
    };
    const noDraw = () => { throw new Error('RNG called'); };
    expect(() => resolveHatch(state, { ...request, count: 3 }, [], noDraw)).toThrow(/enough Dewdrops or tickets/);
    expect(() => resolveHatch(state, { ...request, probTableVersion: 'old' }, [], noDraw)).toThrow(/Refresh/);
    expect(() => resolveHatch(state, { ...request, rosterVersion: 'year1' }, [], noDraw)).toThrow(/Refresh/);
    expect(() => resolveHatch(state, { ...request, target: 'pet_m_17' }, [], noDraw)).toThrow(/Pick a Mythic you haven’t finished yet/);
    expect(() => resolveHatch(state, { ...request, target: 'pet_m_01' }, [], noDraw)).toThrow(/Pick a Mythic you haven’t finished yet/);
    expect(() => resolveHatch(state, { ...request, target: 'pet_e_01' }, [], noDraw)).toThrow(/Pick a Mythic you haven’t finished yet/);
    const result = resolveHatch(state, { ...request, count: 2 }, [], () => .999);
    expect(result.state.balances.tickets).toBe(1);
    expect(result.receipt.pulls[1]).toEqual({ funding: { tickets: 1, promo: 0, purchased: 0 }, refunded: true });
  });

  it('spends a mixed Promo/Purchased pull as separate ledger legs', () => {
    const state = { ...initial, balances: { ...initial.balances, tickets: 0, promo: 30, purchased: 90 } };
    const result = resolveHatch(state, request, [], () => 0);
    expect(result.state.balances).toMatchObject({ promo: 0, purchased: 20 });
    expect(result.receipt.pulls[0]).toMatchObject({ funding: { tickets: 0, promo: 30, purchased: 70 } });
    expect(result.receipt.postings).toContainEqual({ account: 'account:a', currency: 'dewdrops', subledger: 'purchased', delta: -70 });
    expectBalanced(result.receipt.postings);
  });

  it('reopens on expansion without resetting pity or inventory', () => {
    const completed = { ...initial, c: 37, copies: completeLaunch() };
    expect(hatchBannerLocked(completed)).toBe(true);
    const expanded = expandHatchRoster(completed, 'year1');
    expect(hatchBannerLocked(expanded)).toBe(false);
    expect(expanded).toMatchObject({ c: 37, copies: completed.copies });
    expect(['launch', 'season2', 'season3', 'season4', 'year1'].map(version =>
      hatchRoster(version as Parameters<typeof hatchRoster>[0]).length)).toEqual([52, 56, 60, 64, 68]);
    expect(hatchDisclosure(expanded, 'pet_m_32', '$0.77').pullsToGuarantee).toBe(43);
  });

  it('uses cumulative fusion thresholds and keeps Essence separate from Dust', () => {
    expect([0, 1, 2, 3, 4, 7, 8, 15, 16, 99].map(starsForCopies)).toEqual([0, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    const dusty = { ...initial, c: 50, balances: { ...initial.balances, dust: 9999 } };
    expect(() => craftMythic(dusty, 'pet_m_01')).toThrow(/400 Mythic Essence/);
    const funded = { ...dusty, balances: { ...dusty.balances, essence: 400 }, copies: { pet_m_01: 16 } };
    const crafted = craftMythic(funded, 'pet_m_02');
    expect(crafted.state).toMatchObject({ c: 50, copies: { pet_m_02: 1 }, balances: { essence: 0, dust: 9999 } });
    expectBalanced(crafted.postings);
    const overflow = craftMythic(funded, 'pet_m_01');
    expect(overflow.state.balances.essence).toBe(100);
    expectBalanced(overflow.postings);
    expect(() => craftMythic(funded, 'pet_e_01')).toThrow(/Mythic/);
  });
});
