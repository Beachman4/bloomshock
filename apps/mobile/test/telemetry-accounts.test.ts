import { describe, expect, it } from 'vitest';
import { ApiClient } from '../src/net/api';
import { ServerClock } from '../src/net/clock';
import { createTelemetryDelivery, createTelemetryQueue } from '../src/net/telemetry';
import { memoryStorage } from '../src/platform/storage';

const event = (account: string, step: number) => ({
  event: 'tutorial_step', account_id: account, cohort_id: 'test', config_version: 'test',
  ts_ms: 42, tx_id: account + ':' + step, balance_delta: [], properties: { step },
});
type Event = ReturnType<typeof event>;
const accepted = (events: Event[]) => Response.json({ accepted: events.length, rejected: 0 });
const batch = (init: RequestInit): Event[] => JSON.parse(String(init.body)).events;

describe('account-scoped telemetry delivery', () => {
  it('reaches the active account beyond the first batch and keeps the rest across restart', async () => {
    const storage = memoryStorage();
    const queue = createTelemetryQueue(storage);
    let account = 'active';
    const delivered: Event[][] = [];
    const api = new ApiClient(new ServerClock(() => 42), 'https://example.test', async (_url, init) => {
      const events = batch(init);
      delivered.push(events);
      return accepted(events);
    });
    const inactive = Array.from({ length: 101 }, (_, index) => event('other', index));
    for (const value of [...inactive, event('active', 1)]) queue.enqueue(value, 'server');
    await createTelemetryDelivery(queue, api, () => account, () => 42).flush(true);
    expect(delivered).toEqual([[event('active', 1)]]);
    const restarted = createTelemetryQueue(storage);
    expect(restarted.snapshot()).toEqual(inactive);
    account = 'other';
    await createTelemetryDelivery(restarted, api, () => account, () => 42).flush(true);
    expect(delivered.slice(1).flat()).toEqual(inactive);
    expect(restarted.snapshot()).toEqual([]);
  });

  it('reclaims the oldest dormant events until accounts have a fair share', () => {
    const storage = memoryStorage();
    const queue = createTelemetryQueue(storage, 6);
    for (let step = 1; step <= 6; step++) queue.enqueue(event('dormant', step), 'server');
    for (let step = 1; step <= 4; step++) expect(queue.enqueue(event('active', step), 'server')).toBe(true);
    expect(createTelemetryQueue(storage, 6).snapshot()).toEqual([
      event('dormant', 4), event('dormant', 5), event('dormant', 6),
      event('active', 2), event('active', 3), event('active', 4),
    ]);
  });

  it('takes space from the largest inactive account for a newcomer', () => {
    const queue = createTelemetryQueue(memoryStorage(), 3);
    for (const value of [event('a', 1), event('b', 1), event('b', 2)]) queue.enqueue(value, 'server');
    expect(queue.enqueue(event('c', 1), 'server')).toBe(true);
    expect(queue.snapshot()).toEqual([event('a', 1), event('b', 2), event('c', 1)]);
  });

  it('keeps in-flight events and only acknowledges the delivered account', async () => {
    const queue = createTelemetryQueue(memoryStorage(), 3);
    for (let step = 1; step <= 3; step++) queue.enqueue(event('dormant', step), 'server');
    const delivery = queue.flush(async () => {}, 2, 'dormant');
    expect(queue.enqueue(event('active', 1), 'server')).toBe(true);
    expect(queue.snapshot()).toEqual([event('dormant', 1), event('dormant', 2), event('active', 1)]);
    expect(queue.enqueue(event('new', 1), 'server')).toBe(true);
    expect(queue.enqueue(event('new', 2), 'server')).toBe(true);
    await delivery;
    expect(queue.snapshot()).toEqual([event('new', 2)]);
  });

  it('refuses an enqueue when every slot is in flight', async () => {
    const queue = createTelemetryQueue(memoryStorage(), 1);
    queue.enqueue(event('dormant', 1), 'server');
    const delivery = queue.flush(async () => {}, 1, 'dormant');
    expect(queue.enqueue(event('active', 1), 'server')).toBe(false);
    expect(queue.snapshot()).toEqual([event('dormant', 1)]);
    await delivery;
    expect(queue.enqueue(event('active', 1), 'server')).toBe(true);
  });

  it('keeps a bounded window of recent once keys across restarts', () => {
    const storage = memoryStorage();
    const queue = createTelemetryQueue(storage, 3);
    for (let step = 0; step <= 1000; step++) queue.enqueue(event('a', step), 'server', String(step));
    expect(JSON.parse(storage.getString('telemetry.v1')!).onceKeys).toHaveLength(1000);
    const restarted = createTelemetryQueue(storage, 3);
    expect(restarted.enqueue(event('a', 1001), 'server', '1000')).toBe(true);
    expect(restarted.snapshot()).toEqual([event('a', 998), event('a', 999), event('a', 1000)]);
    expect(restarted.enqueue(event('a', 1001), 'server', '0')).toBe(true);
    expect(restarted.snapshot().at(-1)).toEqual(event('a', 1001));
  });

  it.each([400, 413, 422])('isolates HTTP %i rejections and retains unsent events when the account switches', async status => {
    const queue = createTelemetryQueue(memoryStorage());
    const token = { a: 'token-a', b: 'token-b' };
    const requests: Array<[string | null, Event[]]> = [];
    const api = new ApiClient(new ServerClock(() => 42), 'https://example.test', async (url, init) => {
      if (String(url).endsWith('/v1/auth/guest')) {
        const account: keyof typeof token = JSON.parse(String(init.body)).deviceKey;
        return Response.json({ accountId: account, token: token[account] });
      }
      const events = batch(init);
      requests.push([new Headers(init.headers).get('Authorization'), events]);
      if (events.some(value => value.tx_id === 'a:1')) {
        if (events.length === 1) await api.guest('b');
        return Response.json({}, { status });
      }
      return accepted(events);
    });
    await api.guest('a');
    for (const value of [event('a', 1), event('b', 1), event('a', 2)]) queue.enqueue(value, 'server');
    const delivery = createTelemetryDelivery(queue, api, () => api.authenticatedAccountId, () => 42);
    await delivery.flush(true);
    expect(queue.snapshot()).toEqual([event('b', 1), event('a', 2)]);
    await delivery.flush(true);
    expect(queue.snapshot()).toEqual([event('a', 2)]);
    await api.guest('a');
    await delivery.flush(true);
    expect(queue.snapshot()).toEqual([]);
    expect(requests).toEqual([
      ['Bearer token-a', [event('a', 1), event('a', 2)]],
      ['Bearer token-a', [event('a', 1)]],
      ['Bearer token-b', [event('b', 1)]],
      ['Bearer token-a', [event('a', 2)]],
    ]);
  });
});
