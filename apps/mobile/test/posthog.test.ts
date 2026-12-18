import { describe, expect, it, vi } from 'vitest';
import {
  createMobilePostHogClient,
  DEFAULT_REMOTE_FLAGS,
  parseRemoteFlags,
  POSTHOG_ANON_ID_KEY,
  POSTHOG_IDENTIFIED_ID_KEY,
  POSTHOG_QUEUE_KEY,
  type MobilePostHogEvent,
} from '../src/net/posthog';
import { createRewardedAds, type RewardedAdAdapter } from '../src/ads/rewarded';
import { ApiClient, type HttpFetch } from '../src/net/api';
import { ServerClock } from '../src/net/clock';
import { memoryStorage } from '../src/platform/storage';

function okResponse() {
  return new Response(JSON.stringify({ status: 1 }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Mobile PostHog client', () => {
  it('is a no-op with zero storage or network writes when apiKey is unset', async () => {
    const storage = memoryStorage();
    const fetchMock = vi.fn(async () => okResponse());
    const client = createMobilePostHogClient({
      storage,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(client.enabled).toBe(false);
    client.capture('$screen', { $screen_name: '/' });
    client.identify('acc-1');
    client.reset();
    await client.flush(true);
    expect(client.snapshot()).toEqual([]);
    expect(storage.getString(POSTHOG_ANON_ID_KEY)).toBeUndefined();
    expect(storage.getString(POSTHOG_QUEUE_KEY)).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('persists anonymous ID and queue across restarts and enforces queue cap', () => {
    const storage = memoryStorage();
    let idSeq = 0;
    let time = 1_800_000_000_000;
    const fetchMock = vi.fn(async () => okResponse());

    const first = createMobilePostHogClient({
      apiKey: 'phc_mobile_test',
      storage,
      now: () => time,
      nextId: () => `anon-${++idSeq}`,
      fetchImpl: fetchMock as unknown as typeof fetch,
      staticProperties: { platform: 'android', app_version: '0.1.0', build_number: '11', tester_build: false },
      capacity: 4,
      flushAt: 50,
    });

    expect(first.enabled).toBe(true);
    expect(first.distinctId()).toBe('anon-1');
    expect(storage.getString(POSTHOG_ANON_ID_KEY)).toBe('anon-1');

    for (let i = 0; i < 6; i++) {
      time += 100;
      first.capture('app_opened', { seq: i });
    }
    expect(first.snapshot().map(e => e.properties.seq)).toEqual([2, 3, 4, 5]);

    // Recreate client from persisted storage — preserves anon ID and queued events.
    const restarted = createMobilePostHogClient({
      apiKey: 'phc_mobile_test',
      storage,
      now: () => time,
      nextId: () => `anon-${++idSeq}`,
      fetchImpl: fetchMock as unknown as typeof fetch,
      capacity: 4,
      flushAt: 50,
    });
    expect(restarted.distinctId()).toBe('anon-1');
    expect(restarted.snapshot().map(e => e.properties.seq)).toEqual([2, 3, 4, 5]);
    expect(restarted.snapshot()[0]?.properties).toMatchObject({
      $lib: 'bloomshock-mobile',
      platform: 'android',
      app_version: '0.1.0',
      build_number: '11',
      tester_build: false,
    });
  });

  it('stitches pre-auth anonymous events via $identify and resets cleanly on deleteAccount', async () => {
    const storage = memoryStorage();
    let idSeq = 0;
    const now = () => 1_800_000_000_000;
    const sent: { api_key: string; batch: MobilePostHogEvent[] }[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body ?? '{}')));
      return okResponse();
    });

    const client = createMobilePostHogClient({
      apiKey: 'phc_stitch',
      host: 'https://eu.i.posthog.com/',
      storage,
      now,
      nextId: () => `anon-${++idSeq}`,
      fetchImpl: fetchMock as unknown as typeof fetch,
      flushAt: 50,
    });

    client.capture('$screen', { $screen_name: '/ftue' });
    client.identify('account-42', { cohort_id: 'organic' });
    // Repeated identify for same account without props is a no-op
    client.identify('account-42');
    client.capture('app_opened', { cold_start: true, mode: 'server', ftue_complete: true });

    // Switching to another identified account does not reuse anon-1
    client.identify('account-99');
    client.capture('$screen', { $screen_name: '/' });

    await client.flush(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://eu.i.posthog.com/batch/');
    expect(sent[0]!.api_key).toBe('phc_stitch');
    expect(sent[0]!.batch.map(e => [e.event, e.distinct_id])).toEqual([
      ['$screen', 'anon-1'],
      ['$identify', 'account-42'],
      ['app_opened', 'account-42'],
      ['$identify', 'account-99'],
      ['$screen', 'account-99'],
    ]);
    expect(sent[0]!.batch[1]?.properties).toMatchObject({
      $anon_distinct_id: 'anon-1',
      $set: { cohort_id: 'organic' },
    });
    expect(sent[0]!.batch[3]?.properties.$anon_distinct_id).toBeUndefined();
    expect(client.snapshot()).toEqual([]);

    // Reset clears identified account and mints a fresh anonymous ID.
    client.reset();
    expect(storage.getString(POSTHOG_IDENTIFIED_ID_KEY)).toBeUndefined();
    expect(client.distinctId()).toBe('anon-2');
    expect(storage.getString(POSTHOG_ANON_ID_KEY)).toBe('anon-2');

    client.capture('$screen', { $screen_name: '/ftue' });
    expect(client.snapshot()[0]?.distinct_id).toBe('anon-2');
  });

  it('flushes on 15 queued events, after 15s interval, and retains events across transient failures', async () => {
    const storage = memoryStorage();
    let time = 1_800_000_000_000;
    let shouldFail = false;
    const batches: MobilePostHogEvent[][] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (shouldFail) return new Response('down', { status: 503 });
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { batch: MobilePostHogEvent[] };
      batches.push(parsed.batch);
      return okResponse();
    });

    const client = createMobilePostHogClient({
      apiKey: 'phc_flush',
      storage,
      now: () => time,
      nextId: () => 'anon-flush',
      fetchImpl: fetchMock as unknown as typeof fetch,
      flushAt: 15,
      flushIntervalMs: 15_000,
    });

    // Below threshold and before 15s interval — does not flush yet.
    client.capture('ev', { n: 1 });
    await client.flush(false);
    expect(fetchMock).not.toHaveBeenCalled();

    // Advance past 15s — periodic flush sends.
    time += 15_000;
    await client.flush(false);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toHaveLength(1);

    // Trigger auto-flush at 15 queued events.
    for (let i = 0; i < 15; i++) client.capture('burst', { i });
    await vi.waitFor(() => expect(batches).toHaveLength(2));
    expect(batches[1]).toHaveLength(15);

    // Transient 503 keeps events queued until backoff expires or forced flush succeeds.
    shouldFail = true;
    client.capture('retry_me', {});
    await client.flush(true);
    expect(client.snapshot()).toHaveLength(1);

    shouldFail = false;
    await client.flush(false); // still within 1s backoff
    expect(client.snapshot()).toHaveLength(1);

    time += 2_000;
    await client.flush(true);
    expect(client.snapshot()).toEqual([]);
    expect(batches).toHaveLength(3);
    expect(batches[2]?.[0]?.event).toBe('retry_me');
  });

  it('parses PostHog /decide/?v=3 ads_enabled flag fail-closed and notifies subscribers on changes', async () => {
    // Omitted, null, false, or non-true values stay disabled (PostHog omits disabled flags).
    expect(parseRemoteFlags(undefined)).toEqual({ adsEnabled: false });
    expect(parseRemoteFlags(null)).toEqual({ adsEnabled: false });
    expect(parseRemoteFlags({})).toEqual({ adsEnabled: false });
    expect(parseRemoteFlags({ ads_enabled: false })).toEqual({ adsEnabled: false });
    expect(parseRemoteFlags({ ads_enabled: 'false' })).toEqual({ adsEnabled: false });
    expect(parseRemoteFlags({ ads_enabled: 1 })).toEqual({ adsEnabled: false });
    expect(parseRemoteFlags({ ads_enabled: true })).toEqual({ adsEnabled: true });
    expect(parseRemoteFlags({ ads_enabled: 'true' })).toEqual({ adsEnabled: true });

    // Unconfigured PostHog client fails open so local/dev tests keep working without an API key.
    const disabled = createMobilePostHogClient({ storage: memoryStorage() });
    expect(disabled.remoteFlags()).toEqual({ adsEnabled: true });
    await expect(disabled.fetchFlags()).resolves.toEqual({ adsEnabled: true });

    // Configured PostHog client starts fail-closed so disabled ads never flash on cold start.
    let nextDecide: Response = new Response(JSON.stringify({ featureFlags: { ads_enabled: true } }), { status: 200 });
    const decideCalls: { url: string; body: Record<string, unknown> }[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/decide/?v=3')) {
        decideCalls.push({ url: target, body: JSON.parse(String(init?.body ?? '{}')) });
        return nextDecide;
      }
      return okResponse();
    });

    const client = createMobilePostHogClient({
      apiKey: 'phc_flags_test',
      host: 'https://us.i.posthog.com/',
      storage: memoryStorage(),
      nextId: () => 'anon-flags',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(client.remoteFlags()).toEqual(DEFAULT_REMOTE_FLAGS);
    expect(client.remoteFlags().adsEnabled).toBe(false);

    const listener = vi.fn();
    const unsubscribe = client.subscribeFlags(listener);

    await expect(client.fetchFlags()).resolves.toEqual({ adsEnabled: true });
    expect(decideCalls[0]).toEqual({
      url: 'https://us.i.posthog.com/decide/?v=3',
      body: { api_key: 'phc_flags_test', distinct_id: 'anon-flags' },
    });
    expect(listener).toHaveBeenCalledTimes(1);

    // Transient failure preserves current flags without notifying.
    nextDecide = new Response('unavailable', { status: 503 });
    await expect(client.fetchFlags()).resolves.toEqual({ adsEnabled: true });
    expect(listener).toHaveBeenCalledTimes(1);

    // PostHog omitting ads_enabled turns ads off and notifies listeners.
    client.identify('acct-77');
    nextDecide = new Response(JSON.stringify({ featureFlags: {} }), { status: 200 });
    await expect(client.fetchFlags()).resolves.toEqual({ adsEnabled: false });
    expect(decideCalls[2]?.body.distinct_id).toBe('acct-77');
    expect(listener).toHaveBeenCalledTimes(2);

    // Reset reverts flags back to fail-closed default.
    nextDecide = new Response(JSON.stringify({ featureFlags: { ads_enabled: 'true' } }), { status: 200 });
    await client.fetchFlags();
    expect(client.remoteFlags().adsEnabled).toBe(true);
    client.reset();
    expect(client.remoteFlags().adsEnabled).toBe(false);
    unsubscribe();
  });

  it('blocks rewarded ad playback completely when isAdsEnabled returns false', async () => {
    const httpCalls = vi.fn<HttpFetch>(async () => Response.json({}));
    const api = new ApiClient(new ServerClock(() => 1_800_000_000_000), 'https://api.test', httpCalls);
    const prepare = vi.fn(async () => undefined);
    const present = vi.fn(async () => undefined);
    const adapter: RewardedAdAdapter = {
      testUnits: () => false,
      unavailableReason: () => undefined,
      prepare,
      present,
    };
    const ads = createRewardedAds(
      api,
      memoryStorage(),
      () => 'id-1',
      adapter,
      () => 'acct-1',
      () => undefined,
      undefined,
      () => false,
    );

    await ads.show('harvest_bonus');
    expect(ads.snapshot().status).toBe('idle');
    expect(prepare).not.toHaveBeenCalled();
    expect(present).not.toHaveBeenCalled();
    expect(httpCalls).not.toHaveBeenCalled();
  });
});
