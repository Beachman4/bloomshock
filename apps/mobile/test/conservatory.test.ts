import { describe, expect, it } from 'vitest';
import { WEIGHT_TIERS } from '@bloomshock/engine';
import { createLocalGarden } from '../src/game/local-garden';
import { createGardenStore, selectGarden } from '../src/game/store';
import { decodeSync } from '../src/game/server-sync';
import { ApiClient } from '../src/net/api';
import { ServerClock } from '../src/net/clock';
import { memoryStorage } from '../src/platform/storage';
import { inspectValues, occupiedBeds, openBedsLabel, rangeLabel, specimenOccupants, sunGlyph } from '../src/conservatory/view';
import { visibleGridLabel } from '../src/renderer/scene';

describe('Conservatory disclosed state', () => {
  it('counts living Titan footprints and support beds once, across unlocked beds only', () => {
    const beds = [0, 1, 2, 4, 5, 6].map(cell => ({ cell, bedId: String(cell) }));
    const titan = { bedId: '0', cells: [0, 1, 4, 5], state: 'COMMITTED' } as const;
    const support = { bedId: '2', cells: [], state: 'GROWING' } as const;
    const harvested = { bedId: '6', cells: [6], state: 'HARVEST' } as const;
    expect([...occupiedBeds(beds, [titan, support, harvested])]).toEqual([0, 1, 4, 5, 2]);
    expect(occupiedBeds(beds.slice(0, 3), [titan, support]).size).toBe(3);
    expect(openBedsLabel(beds.length - occupiedBeds(beds, [titan, support, harvested]).size)).toBe('1 bed open');
    expect(openBedsLabel(0)).toBe('All beds planted');
    expect(openBedsLabel(2)).toBe('2 beds open');
  });

  it('matches the rendered grid and only counts visible, unlocked empty beds', () => {
    const beds = [0, 1, 2, 4, 5, 8, 9, 10].map(cell => ({ cell, bedId: String(cell) }));
    const titan = { bedId: '0', cells: [0, 1, 4, 5], state: 'GROWING' } as const;
    const reed = { bedId: '8', cells: [], state: 'GROWING' } as const;
    expect(visibleGridLabel('4x4', beds.map(bed => bed.cell), occupiedBeds(beds, [titan, reed])))
      .toEqual({ grid: '3 × 4', openBeds: 3 });
  });

  it('keeps actual server seed inventory and locates supports without flora cells', () => {
    const snapshot = decodeSync({
      cursor: 0, hasMore: false, events: [], suncoins: 1000,
      inventory: { seeds: [{ seedId: 'seed-1', speciesId: 'sp_rare_01', rarity: 'rare', kind: 'flora' }] },
      garden: {
        rows: 2, columns: 2, beds: [{ bedId: 'bed-a', number: 1, cell: 0, overnightRiskHold: false }],
        plants: [{ plantId: 'reed-a', speciesId: 'copper_reed', rarity: 'common', kind: 'copper_reed', state: 'GROWING',
          bedId: 'bed-a', plantedAtMs: 10, readyAtMs: 10, redirect: 'E', strikes: [], checksUsed: 0, goodReactions: 0,
          glassShell: false, overnightRiskHold: false, cells: [] }],
      },
    });
    expect(snapshot.seeds).toEqual([{ id: 'seed-1', speciesId: 'sp_rare_01', rarity: 'rare', kind: 'flora' }]);
    expect(specimenOccupants(snapshot.garden.plants, snapshot.garden.beds, snapshot.events)[0])
      .toMatchObject({ id: 'reed-a', cellId: 0, kind: 'copper_reed' });
  });

  it('shows exact demo values and keeps the text selector on the Suncoin glyph', () => {
    const now = Date.UTC(2026, 11, 16);
    let id = 0;
    const deps = { now: () => now, random: () => 0.1, id: () => String(++id) };
    const garden = createLocalGarden(deps);
    const store = createGardenStore({ deps, storage: memoryStorage(), api: new ApiClient(new ServerClock(() => now)) });
    store.setState({ demo: garden });
    const state = store.getState();
    const specimen = selectGarden(state)!.plants[0]!;
    const demo = inspectValues(state, specimen, null);
    expect(demo.exact).toBe(true);
    expect(demo.weights[0]).toBe(demo.weights[1]);
    const unknown = inspectValues({ ...state, mode: 'server' }, specimen, null);
    expect(unknown.weights).toEqual([WEIGHT_TIERS[0]!.lowerKg * 1000, WEIGHT_TIERS.at(-1)!.upperKg * 1000]);
    expect(unknown.estimateBeforeDeductions).toBe(true);
    const authoritative = inspectValues({ ...state, mode: 'server' }, { ...specimen,
      releasedTransfers: 37, escrowClaim: 8, harvestSuncoins: 214, harvestAppraisal: 660, weightGrams: 1279 }, null);
    expect(authoritative).toMatchObject({ estimateBeforeDeductions: false, weights: [1279, 1279], nowSuncoins: [214],
      nowAppraisal: [660], repayment: 37 });
    expect(rangeLabel([12, 45], ' ' + sunGlyph)).toBe('12–45 \u2600\uFE0E');
  });
});
