import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiProtocolError, ApiUnavailableError, type HttpFetch } from '../src/net/api';
import { RAID } from '@bloomshock/engine';
import { ServerClock } from '../src/net/clock';
import { IntentJournal } from '../src/net/intents';
import { createTelemetryDelivery, createTelemetryQueue } from '../src/net/telemetry';
import { memoryStorage } from '../src/platform/storage';
import { AD_REQUEST_TIMEOUT_MS, createRewardedAds, type RewardedAdAdapter } from '../src/ads/rewarded';
import { decodeMe, decodeSync, sendGardenAction } from '../src/game/server-sync';
import { createGardenStore, selectBottledStorm } from '../src/game/store';
import { decodeCommerceProfile, seasonPassOfferEligible } from '../src/shop/commerce';
import { selectOwnedTrophies } from '../src/social/trophies';
import { cutServerRaid, decodeRaid, decodeRaidCut } from '../src/raid/service';

const at = 1_800_000_000_000;
const guest = { accountId: 'account', token: 'token' };
const makeApi = (fetcher: HttpFetch) => new ApiClient(new ServerClock(() => at), 'https://api.test', fetcher);
const pathOf = (url: string) => new URL(url).pathname;
const errorResponse = (status: number, code: string) => Response.json({ error: { code, message: code } }, { status });
const garden = { rows: 2, columns: 2, beds: [
  { bedId: 'source', cell: 0, number: 1, overnightRiskHold: false },
  { bedId: 'overlap', cell: 1, number: 2, overnightRiskHold: false },
  { bedId: 'target', cell: 2, number: 3, overnightRiskHold: false },
], plants: [{ plantId: 'plant', bedId: 'source', speciesId: 'sp_rare_01', rarity: 'rare', kind: 'titan', state: 'GROWING',
  plantedAtMs: at, readyAtMs: at + 1, strikes: [], checksUsed: 0, goodReactions: 0, glassShell: false,
  cells: [0, 1], overnightRiskHold: false }] };
const delta = { cursor: 0, hasMore: false, suncoins: 0, events: [], garden };
const profile = { id: guest.accountId, createdAtMs: at, ftueClaimed: true, inviteCode: 'invite', guildId: null,
  greenhousePassUntilMs: null, seasonPassId: null,
  quietHours: { startMinute: 1380, durationMinutes: 510, utcOffsetMinutes: 0, editedAtMs: null },
  balances: { suncoins: 0, purchasedDewdrops: 0, promoDewdrops: 0, legacy: 0, essence: 0, dust: 0, hatchTickets: 0 } };
const trophy = { trophyId: 'preserved', speciesId: 'sp_rare_01', rarity: 'rare', kind: 'flora', appraisal: 500,
  weightGrams: 2000, strikes: ['rain', 'lightning'], reactions: ['conducted'], goodReactions: 1,
  provenance: 'auction_purchase', frame: null, tradeable: false, createdAtMs: at };

describe('launch sync fields and online move', () => {
  it('deletes the authenticated account, clears its credential and stays signed out across restart', async () => {
    const calls = vi.fn<HttpFetch>(async (url, init) => {
      const path = pathOf(url);
      if (path === '/v1/auth/guest') return Response.json(guest);
      if (path === '/v1/me') return Response.json(profile);
      if (path === '/v1/sync/delta') return Response.json(delta);
      if (path === '/v1/accounts/me') {
        expect(init.method).toBe('DELETE');
        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer token');
        expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
        expect(JSON.parse(String(init.body))).toEqual({ confirm: true });
        return Response.json({ deleted: true, accountId: guest.accountId });
      }
      return errorResponse(404, 'NOT_FOUND');
    });
    const api = makeApi(calls);
    const storage = memoryStorage();
    let id = 0;
    const deps = { now: () => at, random: () => 0.25, id: () => 'local-' + ++id };
    const stopEvents = vi.fn();
    const clearGuestKey = vi.fn(async () => storage.delete('auth.device.v1'));
    const options = { api, storage, deps, clearGuestKey, openEvents: () => stopEvents };
    const store = createGardenStore(options);
    store.getState().setForeground(true);
    await store.getState().sync();
    expect(store.getState().server?.accountId).toBe(guest.accountId);
    const previousUser = store.getState().demo.userId;

    await store.getState().deleteAccount();
    expect(api.authenticated).toBe(false);
    expect(api.authenticatedAccountId).toBeUndefined();
    expect(clearGuestKey).toHaveBeenCalledOnce();
    expect(stopEvents).toHaveBeenCalledOnce();
    expect(store.getState()).toMatchObject({ mode: 'demo', server: null, demo: { ftue: { step: 'plant' } } });
    expect(store.getState().demo.userId).not.toBe(previousUser);

    calls.mockClear();
    await store.getState().sync();
    await createGardenStore({ ...options, api: makeApi(calls) }).getState().sync();
    expect(calls).not.toHaveBeenCalled();
  });

  it('keeps the session after deletion fails and rejects unauthenticated deletion locally', async () => {
    const fetcher = vi.fn<HttpFetch>(async url => pathOf(url) === '/v1/auth/guest' ? Response.json(guest)
      : errorResponse(503, 'DELETION_UNAVAILABLE'));
    const api = makeApi(fetcher);
    await expect(api.deleteAccount()).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(fetcher).not.toHaveBeenCalled();
    await api.guest('device');
    await expect(api.deleteAccount()).rejects.toMatchObject({ code: 'DELETION_UNAVAILABLE' });
    expect(api.authenticatedAccountId).toBe(guest.accountId);
  });

  it('always sends guest UTC offset without involving push, even for direct guest calls', async () => {
    const api = makeApi(async (url, init) => {
      expect(pathOf(url)).toBe('/v1/auth/guest');
      expect(JSON.parse(String(init.body))).toEqual({ deviceKey: 'device', utcOffsetMinutes: -new Date(at).getTimezoneOffset() || 0 });
      return Response.json(guest);
    });
    await api.guest('device');
    expect(api.authenticatedAccountId).toBe('account');
  });

  it('reconciles a durable move from any occupied Titan cell and refreshes the board', async () => {
    const storage = memoryStorage();
    const requests: { key: string | null; body: unknown }[] = [];
    let moved = false;
    let syncCalls = 0;
    const api = makeApi(async (url, init) => {
      const path = pathOf(url);
      if (path === '/v1/auth/guest') return Response.json(guest);
      if (path === '/v1/me') return Response.json(profile);
      if (path === '/v1/sync/delta') {
        syncCalls++;
        return Response.json(moved ? { ...delta, garden: { ...garden, plants: [{ ...garden.plants[0], bedId: 'target', cells: [2] }] } } : delta);
      }
      if (path === '/v1/garden/move') {
        requests.push({ key: new Headers(init.headers).get('Idempotency-Key'), body: JSON.parse(String(init.body)) });
        if (!moved) { moved = true; throw new Error('lost response'); }
        return Response.json({ plantId: 'plant', bedId: 'target', cells: [2] });
      }
      return errorResponse(404, 'OLD_SERVER');
    });
    const store = createGardenStore({ storage, api, deps: { now: () => at, id: () => 'id', random: () => 0.5 } });
    await store.getState().sync();
    await expect(store.getState().dispatch({ type: 'move', fromBed: 2, toBed: 3 }, 'move-key')).rejects.toThrow(ApiUnavailableError);
    expect(new IntentJournal(storage, () => 'id').list('account')).toHaveLength(1);
    await store.getState().sync();
    expect(requests).toEqual(Array(2).fill({ key: 'move-key', body: { plantId: 'plant', targetBedId: 'target' } }));
    expect(store.getState().server?.snapshot.garden.plants[0]?.bedId).toBe('target');
    expect(syncCalls).toBe(2);
    expect(new IntentJournal(storage, () => 'id').list('account')).toEqual([]);
    expect(() => sendGardenAction(api, decodeSync(delta), { type: 'move', fromBed: 1, toBed: 9 }, 'key')).toThrow('bed is locked');
  });

  it('keeps an offline move local', async () => {
    const fetch = vi.fn<HttpFetch>();
    const store = createGardenStore({ storage: memoryStorage(), api: makeApi(fetch),
      deps: { now: () => at, id: () => 'id', random: () => 0.5 } });
    const demo = store.getState().demo;
    store.setState({ demo: { ...demo, ftue: { ...demo.ftue, step: 'complete' } } });
    expect(demo.offline.board.pieces[0]).toMatchObject({ cells: [1] });
    await store.getState().dispatch({ type: 'move', fromBed: 2, toBed: 1 });
    expect(store.getState().demo.offline.board.pieces[0]).toMatchObject({ cells: [0] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('decodes server snapshots and exposes active bottles and Dome trophies for both modes', async () => {
    const bottledStorm = { weather: 'rain', expiresAtMs: at + 10 };
    const api = makeApi(async url => {
      switch (pathOf(url)) {
        case '/v1/auth/guest': return Response.json(guest);
        case '/v1/me': return Response.json(profile);
        case '/v1/sync/delta': return Response.json({ ...delta, bottledStorm, ownedTrophies: [trophy] });
        default: return errorResponse(404, 'OLD_SERVER');
      }
    });
    const store = createGardenStore({ storage: memoryStorage(), api, deps: { now: () => at, id: () => 'id', random: () => 0.5 } });
    const demo = store.getState().demo;
    const jar = { weather: 'frost' as const, expiresAtMs: at + 10 };
    store.setState({ demo: { ...demo, bottle: { jar }, trophies: [{ id: 'local', speciesId: 'sp_rare_01', appraisal: 5, heirloom: true }] } });
    expect(selectBottledStorm(store.getState())).toEqual(jar);
    expect(selectOwnedTrophies(store.getState())).toMatchObject([{ id: 'local', mark: 'heirloom' }]);
    await store.getState().sync();
    expect(selectBottledStorm(store.getState())).toEqual(bottledStorm);
    expect(selectOwnedTrophies(store.getState())).toMatchObject([{ id: 'preserved', mark: 'purchased' }]);
    store.setState({ nowMs: at + 10 });
    expect(selectBottledStorm(store.getState())).toBeNull();
    expect(decodeSync(delta)).toMatchObject({ bottledStorm: null, ownedTrophies: [], pendingAdCompensations: [] });
    expect(() => decodeSync({ ...delta, bottledStorm: { ...bottledStorm, weather: 'clear' } })).toThrow(ApiProtocolError);
    expect(() => decodeSync({ ...delta, ownedTrophies: [{ ...trophy, weightGrams: 'heavy' }] })).toThrow(ApiProtocolError);
    expect(() => decodeSync({ ...delta, pendingAdCompensations: [{ type: 'incorrect' }] })).toThrow(ApiProtocolError);
  });

  it('uses the current season window, free tier and authoritative offer flag', () => {
    const fields = { seasonEndMs: at + 100, freeTrackTier: 5, offerEligibility: { seasonPass: true } };
    expect(decodeMe({ ...profile, ...fields })).toMatchObject(fields);
    expect(seasonPassOfferEligible(decodeCommerceProfile({ ...profile, ...fields }), at)).toBe(true);
    expect(seasonPassOfferEligible(decodeCommerceProfile({ ...profile, ...fields }), at + 100)).toBe(false);
    expect(seasonPassOfferEligible(decodeCommerceProfile({ ...profile, ...fields, freeTrackTier: 0 }), at)).toBe(false);
    expect(seasonPassOfferEligible(decodeCommerceProfile({ ...profile, ...fields, offerEligibility: { seasonPass: false } }), at)).toBe(false);
    expect(decodeCommerceProfile({ ...profile, ...fields, seasonPassId: 'previous-season' }).seasonPassId).toBeNull();
    expect(decodeMe(profile)).toMatchObject({ seasonEndMs: null, freeTrackTier: null, offerEligibility: null });
    expect(() => decodeMe({ ...profile, offerEligibility: { seasonPass: 'yes' } })).toThrow(ApiProtocolError);
  });
});

describe('rewarded ads', () => {
  const attempt = { attempt_id: 'attempt', ssv_custom_data: '{ "attempt_id": "attempt", "user_id": "account" }', expires_at: at + 60_000 };

  it('does not start an attempt until ad consent allows requests', async () => {
    const fetcher = vi.fn<HttpFetch>(async () => Response.json(attempt));
    const present = vi.fn<RewardedAdAdapter['present']>(async () => undefined);
    const prepare = vi.fn<NonNullable<RewardedAdAdapter['prepare']>>()
      .mockRejectedValueOnce(new Error('Privacy choices required')).mockResolvedValueOnce(undefined);
    const ads = createRewardedAds(makeApi(fetcher), memoryStorage(), () => 'key',
      { testUnits: () => true, unavailableReason: () => undefined, prepare, present }, () => 'account', vi.fn());
    await ads.show('harvest_bonus');
    expect(fetcher).not.toHaveBeenCalled();
    expect(present).not.toHaveBeenCalled();
    expect(ads.snapshot()).toMatchObject({ status: 'error', error: 'Privacy choices required' });
    await ads.show('harvest_bonus');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(present).toHaveBeenCalledOnce();
  });

  it('releases the presentation lock and ignores stale callbacks when the adapter never closes', async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn<HttpFetch>(async () => Response.json(attempt));
      const present = vi.fn<RewardedAdAdapter['present']>()
        .mockImplementationOnce(async (_placement, _options, callbacks) => {
          callbacks.shown();
          await new Promise<void>(() => undefined);
        }).mockResolvedValueOnce(undefined);
      const ads = createRewardedAds(makeApi(fetcher), memoryStorage(), () => 'key',
        { testUnits: () => true, unavailableReason: () => undefined, present }, () => 'account', vi.fn());
      const first = ads.show('harvest_bonus');
      await vi.advanceTimersByTimeAsync(0);
      expect(ads.snapshot()).toMatchObject({ status: 'showing', presenting: true });
      await vi.advanceTimersByTimeAsync(AD_REQUEST_TIMEOUT_MS);
      await first;
      expect(ads.snapshot()).toMatchObject({ status: 'error', presenting: false });
      const [, , stale, signal] = present.mock.calls[0]!;
      expect(signal.aborted).toBe(true);
      await ads.show('harvest_bonus');
      stale.shown();
      stale.earned();
      expect(ads.snapshot()).toMatchObject({ status: 'dismissed', presenting: false });
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('uses exact SSV data, ignores double taps, and never completes a dismissal', async () => {
    const post = vi.fn<HttpFetch>(async () => Response.json(attempt));
    const api = makeApi(post);
    const present = vi.fn<RewardedAdAdapter['present']>(async (_placement, _options, callbacks) => callbacks.shown());
    const ads = createRewardedAds(api, memoryStorage(), () => 'key',
      { testUnits: () => true, unavailableReason: () => undefined, present }, () => 'account', vi.fn());
    await Promise.all([ads.show('harvest_bonus', 'omit-me'), ads.show('harvest_bonus')]);
    expect(post).toHaveBeenCalledTimes(1);
    const [url, init] = post.mock.calls[0]!;
    expect(pathOf(url)).toBe('/v1/ads/start');
    expect(JSON.parse(String(init.body))).toEqual({ placement: 'harvest_bonus' });
    expect(new Headers(init.headers).get('Idempotency-Key')).toBe('key');
    expect(present.mock.calls[0]?.slice(0, 2)).toEqual(['harvest_bonus', { userId: 'account', customData: attempt.ssv_custom_data }]);
    expect(ads.snapshot().status).toBe('dismissed');
  });

  it.each(['earned', 'dismissed', 'failed'] as const)('signals reward audio only after an earned ad closes (%s)', async outcome => {
    let opened!: () => void;
    let finish!: () => void;
    const showing = new Promise<void>(resolve => { opened = resolve; });
    const present: RewardedAdAdapter['present'] = async (_placement, _options, callbacks) => {
      callbacks.shown();
      if (outcome !== 'dismissed') { callbacks.earned(); callbacks.earned(); }
      opened();
      await new Promise<void>(resolve => { finish = resolve; });
      if (outcome === 'failed') throw new Error('SDK error');
    };
    const onClosed = vi.fn();
    const api = makeApi(async url => Response.json(pathOf(url) === '/v1/ads/start' ? attempt :
      { attempt_id: attempt.attempt_id, status: 'client_completed' }));
    const ads = createRewardedAds(api, memoryStorage(), () => 'key',
      { testUnits: () => true, unavailableReason: () => undefined, present }, () => 'account', vi.fn(),
      () => onClosed(ads.snapshot().presenting));
    const completion = ads.show('harvest_bonus');
    await showing;
    expect(onClosed).not.toHaveBeenCalled();
    finish();
    await completion;
    if (outcome === 'earned') expect(onClosed).toHaveBeenCalledExactlyOnceWith(false);
    else expect(onClosed).not.toHaveBeenCalled();
  });

  it('persists an earned reward across a restart and retries the exact attempt when signed in', async () => {
    const storage = memoryStorage();
    const present: RewardedAdAdapter['present'] = async (_placement, _options, callbacks) => { callbacks.earned(); callbacks.earned(); };
    const adapter = { testUnits: () => true, unavailableReason: () => undefined, present };
    let online = false;
    const refresh = vi.fn();
    const complete = vi.fn();
    const api = makeApi(async (url, init) => {
      if (pathOf(url) === '/v1/ads/start') {
        expect(JSON.parse(String(init.body))).toEqual({ placement: 'incubator_boost', plantId: 'plant' });
        return Response.json(attempt);
      }
      if (!online) throw new Error('offline');
      complete(JSON.parse(String(init.body)));
      return Response.json({ attempt_id: 'attempt', status: 'client_completed' });
    });
    const ads = createRewardedAds(api, storage, () => 'key', adapter, () => 'account', refresh);
    await ads.show('incubator_boost', 'plant');
    expect(ads.snapshot().status).toBe('pending');
    expect(refresh).not.toHaveBeenCalled();
    online = true;
    const restarted = createRewardedAds(api, storage, () => 'key', adapter, () => 'account', refresh);
    await restarted.flushCompletions();
    await restarted.flushCompletions();
    expect(complete).toHaveBeenCalledExactlyOnceWith({ attempt_id: 'attempt' });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('handles offline, lost start responses, cap and no fill without submitting a completion', async () => {
    let account: string | undefined;
    let calls = 0;
    const keys: (string | null)[] = [];
    const api = makeApi(async (_url, init) => {
      keys.push(new Headers(init.headers).get('Idempotency-Key'));
      switch (++calls) {
        case 1: throw new Error('lost start response');
        case 2: return Response.json(attempt);
        default: return errorResponse(429, 'AD_REWARD_CAP_REACHED');
      }
    });
    const present = vi.fn(async () => { throw new Error('No rewarded ad is available right now.'); });
    let id = 0;
    const ads = createRewardedAds(api, memoryStorage(), () => String(++id),
      { testUnits: () => true, unavailableReason: () => undefined, present }, () => account, vi.fn());
    await ads.show('harvest_bonus');
    expect(calls).toBe(0);
    account = 'account';
    await ads.show('harvest_bonus');
    expect(ads.snapshot().error).toContain('Connect');
    await ads.show('harvest_bonus');
    expect(ads.snapshot().error).toContain('No rewarded ad');
    await ads.show('harvest_bonus');
    expect(ads.snapshot().error).toBe('AD_REWARD_CAP_REACHED');
    expect(keys).toEqual(['1', '1', '2']);
    expect(present).toHaveBeenCalledOnce();
  });

  it('only acknowledges displayed compensation, in chunks, without replaying the toast after failed ack', async () => {
    const storage = memoryStorage();
    const adapter = { testUnits: () => true, unavailableReason: () => undefined, present: vi.fn() };
    const calls: string[][] = [];
    const ids = Array.from({ length: 105 }, (_, index) => 'attempt-' + index);
    const api = makeApi(async (url, init) => {
      expect(pathOf(url)).toBe('/v1/ads/compensations/ack');
      const { attemptIds } = JSON.parse(String(init.body));
      calls.push(attemptIds);
      if (calls.length === 1) return errorResponse(503, 'UNAVAILABLE');
      return Response.json({ acknowledged: attemptIds });
    });
    const ads = createRewardedAds(api, storage, () => 'key', adapter, () => 'account', vi.fn());
    expect(ads.unseen('account', ids)).toEqual(ids);
    await ads.flushAcknowledgements();
    expect(calls).toHaveLength(0);
    await expect(ads.markShown('account', ids)).rejects.toThrow('UNAVAILABLE');
    const restarted = createRewardedAds(api, storage, () => 'key', adapter, () => 'account', vi.fn());
    expect(restarted.unseen('account', ids)).toEqual([]);
    await restarted.flushAcknowledgements();
    expect(calls.map(batch => batch.length)).toEqual([100, 100, 5]);
    expect(restarted.unseen('account', ids)).toEqual([]);
  });
});

describe('telemetry delivery', () => {
  const event = (step: number) => ({ event: 'tutorial_step', account_id: 'account', cohort_id: 'test', ts_ms: at,
    config_version: 'test', tx_id: String(step), balance_delta: [], properties: { step } });

  it('forces authenticated lifecycle flushes, respects limits and consumes rejected events', async () => {
    const queue = createTelemetryQueue(memoryStorage());
    const counts: number[] = [];
    let account: string | undefined;
    const api = makeApi(async (url, init) => {
      expect(pathOf(url)).toBe('/v1/telemetry');
      const { events } = JSON.parse(String(init.body));
      counts.push(events.length);
      return Response.json({ accepted: events.length - 1, rejected: 1 });
    });
    const delivery = createTelemetryDelivery(queue, api, () => account, () => at);
    for (let index = 0; index < 101; index++) expect(queue.enqueue(event(index), 'server')).toBe(true);
    await delivery.flush(true);
    expect(counts).toEqual([]);
    account = 'account';
    await delivery.flush();
    expect(counts).toEqual([100, 1]);
    queue.enqueue(event(0), 'server');
    await delivery.flush(true);
    expect(counts).toEqual([100, 1, 1]);
    expect(queue.snapshot()).toEqual([]);
  });

  it('flushes small batches on time, backs off after transport failure and isolates poison events', async () => {
    const queue = createTelemetryQueue(memoryStorage());
    queue.enqueue(event(1), 'server');
    queue.enqueue(event(2), 'server');
    let now = at;
    let calls = 0;
    const api = makeApi(async (_url, init) => {
      const { events } = JSON.parse(String(init.body));
      if (++calls === 1) throw new Error('offline');
      if (events.some((entry: ReturnType<typeof event>) => entry.properties.step === 1)) return errorResponse(413, 'BODY_LIMIT');
      return Response.json({ accepted: events.length, rejected: 0 });
    });
    const delivery = createTelemetryDelivery(queue, api, () => 'account', () => now);
    await delivery.flush();
    expect(calls).toBe(0);
    now += 15_000;
    await delivery.flush();
    await delivery.flush(true);
    expect(calls).toBe(1);
    expect(queue.snapshot()).toHaveLength(2);
    now += 1_000;
    await delivery.flush();
    expect(calls).toBe(4);
    expect(queue.snapshot()).toEqual([]);
  });
});

describe('online raid reveals', () => {
  const vines = Array.from({ length: 6 }, () => ({ tell: 'real' }));
  it('keeps previous outcomes and refreshes the settled haul after a trap', async () => {
    const raw = { id: 'raid', status: 'COMMITTED', raidReserve: 400, game: { startAt: at, vines, cuts: [] } };
    const api = makeApi(async (url, init) => {
      if (pathOf(url) === '/v1/raid/cut') {
        const { slot } = JSON.parse(String(init.body));
        return Response.json(slot === 1 ? { ...raw.game, cuts: [1], outcome: 'real' }
          : { ...raw.game, cuts: [1, 2], outcome: 'trap', status: 'RESOLVED' });
      }
      return Response.json({ inbound: [], npcRaids: [], revenge: [], charges: 0, shields: 0,
        outbound: [{ id: 'raid', status: 'RESOLVED', raidReserve: 400, immediate: 0, cutOutcomes: ['real', 'trap'],
          replay: { seconds: RAID.replaySeconds, cuts: [1, 2], trapped: true } }] });
    });
    const first = await cutServerRaid(api, decodeRaid(raw), 1);
    expect(first).toMatchObject({ raidReserve: 400, lastCut: { slot: 1, revealed: 'real' }, reveals: { 1: 'real' } });
    const finished = await cutServerRaid(api, first!, 2);
    expect(finished).toMatchObject({ status: 'RESOLVED', immediate: 0, raidReserve: 400,
      lastCut: { slot: 2, revealed: 'trap' }, reveals: { 1: 'real', 2: 'trap' } });
    expect(decodeRaidCut(raw.game)?.outcome).toBeNull();
    expect(decodeRaid({ id: 'old', status: 'COMMITTED' }).raidReserve).toBeNull();
    expect(() => decodeRaidCut({ ...raw.game, outcome: 'unknown' })).toThrow(ApiProtocolError);
    expect(() => decodeRaid({ ...raw, raidReserve: -1 })).toThrow(ApiProtocolError);
  });
});
