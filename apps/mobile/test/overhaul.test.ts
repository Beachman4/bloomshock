import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/game/native-store', () => ({ api: {}, gardenStore: {}, useGarden: () => ({}) }));
vi.mock('../src/platform/native-storage', async () => ({ storage: (await import('../src/platform/storage')).memoryStorage() }));

import { richOddsPops } from '../src/conservatory/jar-odds';
import { computeBotanistRank, randomBotanicalHandle } from '../src/game/meta-client';
import { petPerk } from '../src/hatchery/hatchery';
import { isSold, storefront } from '../src/shop/catalog';

describe('Bloomshock 42-item overhaul unit invariants', () => {
  it('enables Season Pass bs_season_1499 in storefront', () => {
    expect(isSold('bs_season_1499')).toBe(true);
    expect(storefront.some(entry => entry.id === 'bs_season_1499')).toBe(true);
  });

  it('computes monotonically increasing Botanist Rank from activity', () => {
    const start = computeBotanistRank({ harvests: 0, contracts: 0, activeDays: 1 });
    const mid = computeBotanistRank({ harvests: 10, contracts: 3, activeDays: 4, discoveries: 2 });
    const high = computeBotanistRank({ harvests: 100, contracts: 30, activeDays: 20, discoveries: 15 });
    expect(start.rank).toBe(1);
    expect(mid.rank).toBeGreaterThan(start.rank);
    expect(high.rank).toBeGreaterThan(mid.rank);
    expect(high.progress).toBeGreaterThanOrEqual(0);
    expect(high.progress).toBeLessThanOrEqual(1);
  });

  it('generates valid randomized botanical handles matching server rules', () => {
    for (let i = 0; i < 20; i++) {
      expect(randomBotanicalHandle()).toMatch(/^[A-Za-z0-9_]{3,20}$/);
    }
  });

  it('attaches Personal Conservatory perks explicitly marked disabled in Ranked modes', () => {
    const mythic = petPerk('pet_m_01');
    const common = petPerk('pet_c_02');
    expect(mythic.short).toContain('+8%');
    expect(mythic.detail).toContain('Disabled in Ranked Modes');
    expect(common.short).toContain('-3%');
  });

  it('formats live jar reaction and #0001 recipe discovery preview badges', () => {
    const pops = richOddsPops([
      { cell: 0, shatterPercent: 0, shellPercent: 0, reactionId: 'conducted', reactionClass: 'good', possibleRecipe: false },
      { cell: 1, shatterPercent: 45, shellPercent: 0, reactionId: 'fracture', reactionClass: 'bad', possibleRecipe: false },
      { cell: 2, shatterPercent: 0, shellPercent: 0, reactionId: 'eclipse', reactionClass: 'good', possibleRecipe: true },
    ]);
    expect(pops[0]?.text).toContain('CONDUCTED');
    expect(pops[1]?.text).toContain('45%');
    expect(pops[2]?.text).toContain('#0001');
  });
});
