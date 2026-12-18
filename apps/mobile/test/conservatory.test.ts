import { describe, expect, it } from 'vitest';
import { WEIGHT_TIERS } from '@bloomshock/engine';
import { createLocalGarden } from '../src/game/local-garden';
import { createGardenStore, selectGarden, selectSeeds } from '../src/game/store';
import { decodeSync } from '../src/game/server-sync';
import { ApiClient, type HttpFetch } from '../src/net/api';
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

describe('Optimistic server planting and moving', () => {
  const at = Date.UTC(2026, 11, 18, 8, 0, 0);
  const guest = { accountId: 'acct-1', token: 'tok-1' };
  const profile = {
    id: 'acct-1', createdAtMs: at - 10_000, ftueClaimed: true, inviteCode: 'INV1',
    quietHours: { startMinute: 0, durationMinutes: 0, utcOffsetMinutes: 0, editedAtMs: null },
    balances: { suncoins: 500, purchasedDewdrops: 0, promoDewdrops: 0, legacy: 0, essence: 0, dust: 0, hatchTickets: 0 },
  };
  const baseBeds = [
    { bedId: 'bed-1', number: 1, cell: 0, overnightRiskHold: false },
    { bedId: 'bed-2', number: 2, cell: 1, overnightRiskHold: false },
    { bedId: 'bed-3', number: 3, cell: 2, overnightRiskHold: false },
  ];
  const baseSeeds = [
    { seedId: 'seed-a', speciesId: 'sp_common_01', rarity: 'common', kind: 'flora', growthOverrideMs: 60_000 },
    { seedId: 'seed-b', speciesId: 'sp_rare_01', rarity: 'rare', kind: 'flora', growthOverrideMs: 120_000 },
  ];
  const delta = {
    cursor: 1, hasMore: false, events: [], suncoins: 500,
    inventory: { seeds: baseSeeds },
    garden: { rows: 2, columns: 2, beds: baseBeds, plants: [] },
  };

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  }

  it('places optimistically before POST resolves, settles with one request, and pipelines rapid plants', async () => {
    const calls: string[] = [];
    const gateA = deferred<Response>();
    const gateB = deferred<Response>();
    let plantCount = 0;
    const fetcher: HttpFetch = async (url, init) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === '/v1/auth/guest') return Response.json(guest);
      if (path === '/v1/me') return Response.json(profile);
      if (path === '/v1/sync/delta') return Response.json(delta);
      if (path === '/v1/garden/plant') {
        const body = JSON.parse(String(init.body)) as { seedId: string; bedId: string };
        plantCount++;
        if (body.seedId === 'seed-a') return gateA.promise;
        return gateB.promise;
      }
      return Response.json({ error: { code: 'NOT_FOUND', message: 'nope' } }, { status: 404 });
    };
    let ids = 0;
    const deps = { now: () => at, random: () => 0.5, id: () => `key-${++ids}` };
    const api = new ApiClient(new ServerClock(deps.now), 'http://bloomshock.test', fetcher);
    const store = createGardenStore({ deps, storage: memoryStorage(), api });
    await store.getState().sync();
    calls.length = 0;

    // Plant two seeds back-to-back before the first network request finishes.
    const first = store.getState().dispatch({ type: 'plant', seedId: 'seed-a', bed: 1 }, 'k1');
    expect(selectGarden(store.getState())?.plants).toHaveLength(1);
    expect(selectGarden(store.getState())?.plants[0]).toMatchObject({ plantId: 'optimistic:k1', bedId: 'bed-1', cells: [0] });
    expect(selectSeeds(store.getState())?.map(s => s.id)).toEqual(['seed-b']);

    const second = store.getState().dispatch({ type: 'plant', seedId: 'seed-b', bed: 2 }, 'k2');
    expect(selectGarden(store.getState())?.plants).toHaveLength(2);
    expect(selectGarden(store.getState())?.plants[1]).toMatchObject({ plantId: 'optimistic:k2', bedId: 'bed-2', cells: [1] });
    expect(selectSeeds(store.getState())).toEqual([]);

    gateA.resolve(Response.json({
      plantId: 'server-plant-1', bedId: 'bed-1', speciesId: 'sp_common_01', rarity: 'common', kind: 'flora',
      state: 'GROWING', plantedAtMs: at, readyAtMs: at + 60_000, redirect: null, strikes: [], checksUsed: 0,
      goodReactions: 0, glassShell: false, weightRange: null, overnightRiskHold: false,
    }));
    await first;
    gateB.resolve(Response.json({
      plantId: 'server-plant-2', bedId: 'bed-2', speciesId: 'sp_rare_01', rarity: 'rare', kind: 'flora',
      state: 'GROWING', plantedAtMs: at, readyAtMs: at + 120_000, redirect: null, strikes: [], checksUsed: 0,
      goodReactions: 0, glassShell: false, weightRange: null, overnightRiskHold: false,
    }));
    await second;

    expect(plantCount).toBe(2);
    // Planting does not block on /v1/me, /v1/sync/delta, or /v1/shop/current.
    expect(calls).toEqual(['/v1/garden/plant', '/v1/garden/plant']);
    expect(selectGarden(store.getState())?.plants.map(p => [p.plantId, p.bedId, p.cells])).toEqual([
      ['server-plant-1', 'bed-1', [0]],
      ['server-plant-2', 'bed-2', [1]],
    ]);
    expect(store.getState().pending).toBe(false);
  });

  it('rolls back an optimistic plant if the server rejects it and preserves plants across an overlapping stale sync', async () => {
    const staleSyncGate = deferred<Response>();
    let deltaCalls = 0;
    let rejectNextPlant = true;
    const fetcher: HttpFetch = async (url, init) => {
      const path = new URL(url).pathname;
      if (path === '/v1/auth/guest') return Response.json(guest);
      if (path === '/v1/me') return Response.json(profile);
      if (path === '/v1/sync/delta') {
        deltaCalls++;
        if (deltaCalls === 1) return Response.json(delta);
        return staleSyncGate.promise;
      }
      if (path === '/v1/garden/plant') {
        if (rejectNextPlant) {
          rejectNextPlant = false;
          return Response.json({ error: { code: 'BED_UNAVAILABLE', message: 'Bed unavailable.' } }, { status: 409 });
        }
        const body = JSON.parse(String(init.body)) as { bedId: string };
        return Response.json({
          plantId: 'server-plant-9', bedId: body.bedId, speciesId: 'sp_common_01', rarity: 'common', kind: 'flora',
          state: 'GROWING', plantedAtMs: at, readyAtMs: at + 60_000, redirect: null, strikes: [], checksUsed: 0,
          goodReactions: 0, glassShell: false, weightRange: null, overnightRiskHold: false,
        });
      }
      return Response.json({ error: { code: 'NOT_FOUND', message: 'nope' } }, { status: 404 });
    };
    const deps = { now: () => at, random: () => 0.5, id: () => 'key-1' };
    const api = new ApiClient(new ServerClock(deps.now), 'http://bloomshock.test', fetcher);
    const store = createGardenStore({ deps, storage: memoryStorage(), api });
    await store.getState().sync();

    // 1. Server rejection rolls back the optimistic plant and restores the seed.
    const failed = store.getState().dispatch({ type: 'plant', seedId: 'seed-a', bed: 1 }, 'fail-key');
    expect(selectGarden(store.getState())?.plants).toHaveLength(1);
    await expect(failed).rejects.toThrow('Bed unavailable.');
    expect(selectGarden(store.getState())?.plants).toEqual([]);
    expect(selectSeeds(store.getState())?.map(s => s.id)).toEqual(['seed-a', 'seed-b']);

    // 2. An overlapping sync started before planting must not wipe the confirmed plant when it resolves later.
    const overlappingSync = store.getState().sync();
    await store.getState().dispatch({ type: 'plant', seedId: 'seed-a', bed: 1 }, 'ok-key');
    expect(selectGarden(store.getState())?.plants.map(p => p.plantId)).toEqual(['server-plant-9']);
    staleSyncGate.resolve(Response.json(delta));
    await overlappingSync;
    expect(selectGarden(store.getState())?.plants.map(p => p.plantId)).toEqual(['server-plant-9']);
    expect(selectSeeds(store.getState())?.map(s => s.id)).toEqual(['seed-b']);
  });
});
