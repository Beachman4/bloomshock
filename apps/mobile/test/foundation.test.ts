import { FIRST_FRONT, isFlora, WEATHER, type BoardPiece } from '@bloomshock/engine';
import { describe, expect, it, vi } from 'vitest';
import { newPlant, tutorialRaidView } from '../src/game/ftue';
import { applyLocalAction, createLocalGarden, enterLocalSession, localPrompt, tickLocalGarden, type GardenAction } from '../src/game/local-garden';
import { loadDemo, saveDemo } from '../src/game/persistence';
import { createGardenStore, selectSuncoins } from '../src/game/store';
import { DAY_MS, EPOCH_MS, localEpoch, localForecast } from '../src/game/weather';
import { ApiClient, ApiError, ApiProtocolError, ApiUnavailableError, decodeGuest } from '../src/net/api';
import { ServerClock } from '../src/net/clock';
import { reconnectDelay, sseParser } from '../src/net/sse';
import { createTelemetryQueue } from '../src/net/telemetry';
import { memoryStorage, storageWithFallback } from '../src/platform/storage';

function fixture() {
  let now = 1_800_000_000_000;
  let ids = 0;
  return {
    deps: { now: () => now, random: () => 0.25, id: () => `demo-${++ids}` },
    forward: (ms: number) => { now += ms; },
  };
}

describe('mobile clock and HTTP', () => {
  it('uses an RTT-corrected rolling median and omits malformed readings', () => {
    const clock = new ServerClock(() => 5_000, 3);
    clock.observe('1200', 1_000, 1_200);
    clock.observe('1250', 1_050, 1_250);
    clock.observe('2200', 1_000, 1_200);
    clock.observe(' 99', 1_000, 1_200);
    expect(clock.clock_offset_ms).toBe(100);
    expect(clock.now()).toBe(5_100);
    clock.observe('1450', 1_050, 1_250);
    expect(clock.clock_offset_ms).toBe(300);
  });

  it('retains 4xx status and envelope and separates reachability and protocol failures', async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      error: { code: 'NO_SEED', message: 'Seed is unavailable.' },
    }), { status: 409, headers: { 'X-Server-Time-Ms': '1100' } }))
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const api = new ApiClient(new ServerClock(() => 1_000), 'https://example.test/', request);
    api.setToken('session');
    const rejected = api.request('/v1/test', decodeGuest, { method: 'POST', body: {}, idempotencyKey: 'intent-1' });
    await expect(rejected).rejects.toBeInstanceOf(ApiError);
    await expect(rejected).rejects.toMatchObject({ status: 409, code: 'NO_SEED', message: 'Seed is unavailable.' });
    expect(request.mock.calls[0]?.[0]).toBe('https://example.test/v1/test');
    const headers: unknown = request.mock.calls[0]?.[1]?.headers;
    expect(headers).toBeInstanceOf(Headers);
    if (!(headers instanceof Headers)) throw new Error('Expected headers');
    expect(headers.get('Authorization')).toBe('Bearer session');
    expect(headers.get('Idempotency-Key')).toBe('intent-1');
    expect(api.clock.clock_offset_ms).toBe(100);
    await expect(api.request('/v1/test', decodeGuest)).rejects.toBeInstanceOf(ApiUnavailableError);
    await expect(api.request('/v1/test', decodeGuest)).rejects.toBeInstanceOf(ApiProtocolError);
  });

  it('keeps 4xx and lost connectivity distinct in the store', async () => {
    const { deps } = fixture();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('{}', { status: 403 }))
      .mockRejectedValueOnce(new TypeError('Network request failed'));
    const store = createGardenStore({ deps, storage: memoryStorage(), api: new ApiClient(new ServerClock(deps.now), undefined, fetcher) });
    await store.getState().sync();
    expect(store.getState().connection).toBe('error');
    await store.getState().sync();
    expect(store.getState().connection).toBe('offline');
  });

  it('reconciles only the tutorial choice and replaces the active view with server state', async () => {
    const { deps } = fixture();
    const storage = memoryStorage();
    const local = createLocalGarden(deps);
    saveDemo(storage, { ...local, suncoins: 9_999, unlockedBeds: 4, gardenStartedAtMs: deps.now(),
      ftue: { ...local.ftue, step: 'complete', choice: 'hold', inviterCode: 'invite' } });
    const claims: unknown[] = [];
    let claimed = false;
    const fetcher = async (url: string, init: RequestInit): Promise<Response> => {
      const path = new URL(url).pathname;
      if (path === '/v1/auth/guest') return Response.json({ accountId: 'online', token: 'token' });
      if (path === '/v1/me') return Response.json({
        id: 'online', createdAtMs: deps.now(), ftueClaimed: claimed, inviteCode: 'own-invite',
        quietHours: { startMinute: 1380, durationMinutes: 510, utcOffsetMinutes: -360, editedAtMs: null },
        balances: { suncoins: 600, purchasedDewdrops: 0, promoDewdrops: 0, legacy: 0, essence: 0, dust: 0, hatchTickets: 0 },
      });
      if (path === '/v1/ftue/claim') {
        claims.push(JSON.parse(typeof init.body === 'string' ? init.body : 'null'));
        claimed = true;
        return Response.json({ trophyId: 'trophy', appraisal: 1_627_972, unlockedBeds: [3, 4], harvestSuncoins: 500,
          raidSuncoins: 100, welcomeMythicSeeds: 1, acceleratedSproutSeeds: 1, acceleratedGrowthMs: 180_000 });
      }
      if (path === '/v1/sync/delta') return Response.json({
        cursor: 0, hasMore: false, events: [], nextPrompt: null, weatherEpochId: null,
        garden: { rows: 2, columns: 2, beds: [], plants: [], lanternBedId: null }, suncoins: 600,
      });
      return Response.json({ error: { code: 'NOT_FOUND', message: 'Endpoint unavailable.' } }, { status: 404 });
    };
    const store = createGardenStore({ deps, storage, api: new ApiClient(new ServerClock(deps.now), undefined, fetcher) });
    await store.getState().sync();
    await store.getState().sync();
    expect(claims).toEqual([{ choice: 'hold', inviterCode: 'invite' }]);
    expect(store.getState().mode).toBe('server');
    expect(selectSuncoins(store.getState())).toBe(600);
    expect(store.getState().demo.suncoins).toBe(9_999);
  });
});

describe('offline garden', () => {
  it.each(['hold', 'harvest'] as const)('finishes FTUE offline with one entitlement on %s', choice => {
    const { deps, forward } = fixture();
    let garden = createLocalGarden(deps);
    const dispatch = (action: GardenAction) => {
      garden = applyLocalAction(tickLocalGarden(garden, deps.now(), deps.now()), action, deps);
    };
    dispatch({ type: 'ftue', action: { kind: 'plant' } });
    dispatch({ type: 'ftue', action: { kind: 'first_storm' } });
    dispatch({ type: 'ftue', action: { kind: 'lightning' } });
    expect(garden.offline.board.pieces.filter(isFlora)[1]?.plant.strikes).toEqual(['rain', 'lightning']);
    dispatch({ type: 'ftue', action: { kind: 'blood_moon' } });
    dispatch({ type: 'ftue', action: { kind: 'siren_choice', choice } });
    if (choice === 'hold') {
      dispatch({ type: 'ftue', action: { kind: 'aurora' } });
      dispatch({ type: 'ftue', action: { kind: 'harvest' } });
    } else {
      forward(8_000);
      garden = tickLocalGarden(garden, deps.now(), null);
    }
    expect(garden.trophies).toMatchObject([{ appraisal: 1_627_972, heirloom: true }]);
    dispatch({ type: 'ftue', action: { kind: 'north_wing' } });
    dispatch({ type: 'ftue', action: { kind: 'start_raid' } });
    expect(tutorialRaidView(garden)?.vines).toHaveLength(6);
    expect(tutorialRaidView(garden)?.vines[0]).not.toHaveProperty('kind');
    dispatch({ type: 'ftue', action: { kind: 'leave_raid' } });
    forward(4_000);
    dispatch({ type: 'ftue', action: { kind: 'claim_consignment' } });
    expect(garden.suncoins).toBe(600);
    expect(garden.seeds).toHaveLength(2);
    for (const seed of garden.seeds) dispatch({
      type: 'plant', seedId: seed.id, bed: seed.growthOverrideMs === undefined ? 3 : 4,
    });
    dispatch({ type: 'ftue', action: { kind: 'complete' } });
    expect(garden.ftue.step).toBe('complete');
    const sprout = garden.offline.board.pieces.filter(isFlora).find(piece => piece.cells[0] === 3);
    expect(sprout?.plant.readyAtMs).toBe(deps.now() + 180_000);
    forward(180_000);
    dispatch({ type: 'harvest', plantId: sprout!.plant.id });
    expect(garden.suncoins).toBeGreaterThan(600);
    expect(garden.offline.board.columns).toBe(2);
    // First Front keeps the opening 2×2. The session beds wait for it to end.
    garden = enterLocalSession(garden);
    expect(garden).toMatchObject({ pendingSessionExpansion: true, offline: { board: { columns: 2 } } });
    expect(garden.seeds.filter(seed => seed.provenance === 'first_front')).toHaveLength(FIRST_FRONT.seeds.length);
    garden = { ...garden, firstFront: { ...garden.firstFront!, completedAtMs: deps.now() } };
    garden = tickLocalGarden(garden, deps.now(), deps.now());
    expect(garden.offline.board.columns).toBe(4);
    expect(garden.seeds).toEqual([]);
    expect(garden.demoTickets).toBe(1);
    forward(8 * DAY_MS);
    garden = tickLocalGarden(garden, deps.now(), null);
    if (garden.offline.queue.length) expect(garden.offline.board.rows).toBe(3);
    while (localPrompt(garden)) garden = applyLocalAction(garden, { type: 'resolvePrompt', choice: 'harvest' }, deps);
    garden = tickLocalGarden(garden, deps.now(), null);
    expect(garden.offline.board.rows).toBe(4);
    expect(garden.unlockedBeds).toBe(16);
  });

  it('clamps offline at two strikes, queues eligible weather, and resolves Harvest without a roll', () => {
    const { deps } = fixture();
    const initial = createLocalGarden(deps);
    const at = deps.now();
    const piece: BoardPiece = { kind: 'flora', cells: [0], plant: newPlant('specimen', 'common', 25, 2_000) };
    const garden = tickLocalGarden({
      ...initial, unlockedBeds: 6, gardenStartedAtMs: at,
      ftue: { ...initial.ftue, step: 'complete' },
      offline: { board: { rows: 3, columns: 4, pieces: [piece] }, queue: [] },
    }, at + 48 * EPOCH_MS, null);
    const plant = garden.offline.board.pieces.filter(isFlora)[0]?.plant;
    expect(plant?.strikes).toHaveLength(WEATHER.offlineStackCap);
    expect(plant?.checksUsed).toBe(2);
    const prompt = localPrompt(garden);
    expect(prompt?.plan.depth).toBe(3);
    expect(garden.offline.queue.length).toBeGreaterThan(0);
    const harvested = applyLocalAction(garden, { type: 'resolvePrompt', choice: 'harvest' }, deps);
    expect(harvested.offline.queue).toEqual([]);
    expect(harvested.offline.board.pieces).toEqual([]);
    expect(harvested.suncoins).toBeGreaterThan(0);
  });

  it('keeps queued cells stable through session expansion and blocks bottled weather until a decision', () => {
    const { deps } = fixture();
    const initial = createLocalGarden(deps);
    const piece: BoardPiece = { kind: 'flora', cells: [2], plant: newPlant('queued', 'common', 25, 2_000) };
    const at = deps.now() + 48 * EPOCH_MS;
    const queued = tickLocalGarden({ ...initial, unlockedBeds: 4, gardenStartedAtMs: deps.now(),
      ftue: { ...initial.ftue, step: 'complete' }, offline: { board: { rows: 2, columns: 2, pieces: [piece] }, queue: [] } }, at, null);
    expect(localPrompt(queued)).toBeTruthy();
    const session = enterLocalSession({ ...queued, bottle: { jar: { weather: 'frost', expiresAtMs: at + EPOCH_MS } } });
    expect(session.offline.board.columns).toBe(2);
    expect(session.offline.board.pieces[0]).toMatchObject({ cells: [2] });
    expect(() => applyLocalAction(session, { type: 'unleashBottle', wind: 'N' }, deps)).toThrow(/strike is waiting/i);
    const harvested = applyLocalAction(session, { type: 'resolvePrompt', choice: 'harvest' }, deps);
    expect(tickLocalGarden(harvested, at, at).offline.board.columns).toBe(4);
  });

  it('uses forecast widths, hides the band outcomes, and keeps per-install weather deterministic', () => {
    const { deps } = fixture();
    const forecast = localForecast('demo', deps.now(), -360);
    expect(forecast.exact).toHaveLength(WEATHER.exactEpochs);
    expect(forecast.bands).toHaveLength(WEATHER.bandEpochs);
    expect(forecast.primeWindows).toHaveLength(WEATHER.primeWindows);
    const [next] = forecast.exact;
    expect(next && localEpoch('demo', next.epochId).storm).toEqual({ weather: next?.weather, wind: next?.wind });
    expect(forecast.bands[0]).not.toHaveProperty('weather');
  });
});

describe('mobile adapters', () => {
  it('falls back both when MMKV cannot open and when an established store fails', () => {
    const storage = storageWithFallback(() => { throw new Error('JSI unavailable'); });
    const { deps } = fixture();
    const garden = createLocalGarden(deps);
    saveDemo(storage, garden);
    expect(loadDemo(storage)).toEqual(garden);
    storage.set('garden.demo', '{not JSON');
    expect(loadDemo(storage)).toBeUndefined();
    const native = memoryStorage();
    const failingSet = vi.fn(native.set).mockImplementationOnce(() => { throw new Error('Disk full'); });
    const fallback = storageWithFallback(() => ({ ...native, set: failingSet }));
    fallback.set('key', 'value');
    expect(fallback.getString('key')).toBe('value');
    fallback.delete('key');
    expect(fallback.getString('key')).toBeUndefined();
  });

  it('preserves SSE IDs and multiline data across split CRLF boundaries', () => {
    const events = vi.fn();
    const ids = vi.fn();
    const parse = sseParser('', events, ids);
    parse(': heartbeat\r\nid: 27\r');
    parse('\nevent: garden.changed\r\ndata: first\r\ndata: second\r\n\r');
    expect(events).not.toHaveBeenCalled();
    parse('\n');
    expect(events).toHaveBeenCalledWith({ id: '27', event: 'garden.changed', data: 'first\nsecond' });
    expect(ids).toHaveBeenCalledWith('27');
    expect(reconnectDelay(0, () => 0.5)).toBe(100);
    expect(reconnectDelay(100, () => 0.5)).toBe(7_500);
  });

  it('drops malformed and demo telemetry and keeps queued events on transport failure', async () => {
    const queue = createTelemetryQueue(memoryStorage());
    const event = {
      event: 'tutorial_completed', account_id: 'account', cohort_id: 'cohort', ts_ms: 42,
      config_version: 'test', tx_id: 'event', balance_delta: [],
    };
    expect(queue.enqueue(event, 'demo')).toBe(false);
    expect(queue.enqueue({ ...event, email: 'unwanted' }, 'server')).toBe(false);
    expect(queue.enqueue(event, 'server')).toBe(true);
    await expect(queue.flush(async () => { throw new Error('offline'); })).rejects.toThrow('offline');
    expect(queue.snapshot()).toEqual([event]);
    await queue.flush(async batch => { expect(batch).toEqual([event]); });
    expect(queue.snapshot()).toEqual([]);
  });
});
