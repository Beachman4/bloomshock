import { describe, expect, it, vi } from 'vitest';
import {
  createMobilePostHogClient,
  POSTHOG_ANON_ID_KEY,
  POSTHOG_IDENTIFIED_ID_KEY,
  POSTHOG_QUEUE_KEY,
  type MobilePostHogEvent,
} from '../src/net/posthog';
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
});
