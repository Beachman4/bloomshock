import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { appendEvent } from '../src/events.js';
import { createEventFeed, pruneEvents } from '../src/services/events.js';
import { createHarness } from './support.js';

function sseRecords(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder();
  let buffer = '';
  return async () => {
    for (;;) {
      const boundary = buffer.indexOf('\n\n');
      if (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (frame.startsWith(':')) continue;
        const [id, event, data] = frame.split('\n');
        return { id: Number(id!.slice(4)), event: event!.slice(7), data: JSON.parse(data!.slice(6)) };
      }
      const chunk = await reader.read();
      if (chunk.done) throw new Error('SSE connection closed');
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };
}

describe.each(['memory', 'pglite'] as const)('event stream (%s)', store => {
  it('resumes across replicas without repeating an event or exposing another account', async () => {
    const h = await createHarness({ store });
    const second = buildApp(h.deps);
    const firstAbort = new AbortController();
    const secondAbort = new AbortController();
    try {
      const alice = await h.guest();
      const bob = await h.guest();
      const initial = await h.store.transaction(async tx => ({
        public: await appendEvent(tx, h.clock, { topic: 'weather.epoch', payload: { weather: 'rain' } }),
        bob: await appendEvent(tx, h.clock, { accountId: bob.accountId, topic: 'raid.inbound', payload: { internal: 'bob' } }),
        alice: await appendEvent(tx, h.clock, { accountId: alice.accountId, topic: 'raid.inbound', payload: { raidId: 'alice-first' } }),
      }));
      const a = await h.app.listen({ host: '127.0.0.1', port: 0 });
      const b = await second.listen({ host: '127.0.0.1', port: 0 });
      const authorization = 'Bearer ' + alice.token;
      const first = await fetch(a + '/v1/events/stream', {
        headers: { authorization, connection: 'close', 'Last-Event-ID': '0' },
        signal: AbortSignal.any([firstAbort.signal, AbortSignal.timeout(8_000)]),
      });
      expect(first.status).toBe(200);
      expect(first.headers.get('x-server-time-ms')).toBe(String(h.clock.now()));
      const firstReader = first.body!.getReader();
      const readFirst = sseRecords(firstReader);
      expect(await readFirst()).toEqual({ id: initial.public.id, event: 'weather.epoch', data: { weather: 'rain' } });
      expect(await readFirst()).toEqual({ id: initial.alice.id, event: 'raid.inbound', data: { raidId: 'alice-first' } });
      await firstReader.cancel();
      const resumed = await fetch(b + '/v1/events/stream', {
        headers: { authorization, connection: 'close', 'Last-Event-ID': String(initial.alice.id) },
        signal: AbortSignal.any([secondAbort.signal, AbortSignal.timeout(8_000)]),
      });
      expect(resumed.status).toBe(200);
      const readResumed = sseRecords(resumed.body!.getReader());
      const largePayload = { shopEpochId: 123, detail: 'a'.repeat(65_536) };
      const extra = await h.store.transaction(async tx => {
        await appendEvent(tx, h.clock, { accountId: bob.accountId, topic: 'raid.settled', payload: {} });
        const first = await appendEvent(tx, h.clock, { accountId: alice.accountId, topic: 'raid.settled', payload: { raidId: 'alice-first' } });
        const next = await appendEvent(tx, h.clock, { topic: 'shop.epoch', payload: largePayload });
        return [first, next];
      });
      expect(await readResumed()).toEqual({ id: extra[0]!.id, event: 'raid.settled', data: { raidId: 'alice-first' } });
      expect(await readResumed()).toEqual({ id: extra[1]!.id, event: 'shop.epoch', data: largePayload });
      await second.close();
    } finally {
      firstAbort.abort();
      secondAbort.abort();
      await second.close();
      await h.close();
    }
  }, 30_000);
});

it('uses the same private and public cursor semantics over WebSocket', async () => {
  const h = await createHarness();
  try {
    const alice = await h.guest();
    const bob = await h.guest();
    const { cursor, visible } = await h.store.transaction(async tx => {
      const cursor = await appendEvent(tx, h.clock, { topic: 'shop.epoch', payload: {} });
      await appendEvent(tx, h.clock, { accountId: bob.accountId, topic: 'raid.inbound', payload: {} });
      const visible = await appendEvent(tx, h.clock, { accountId: alice.accountId, topic: 'raid.inbound', payload: { raidId: 'alice' } });
      return { cursor, visible };
    });
    const messages: unknown[] = [];
    const socket = await h.app.injectWS('/ws?cursor=' + cursor.id, { headers: { authorization: 'Bearer ' + alice.token } }, {
      onInit(ws) { ws.on('message', (data: unknown) => messages.push(JSON.parse(String(data)))); },
    });
    try {
      await expect.poll(() => messages.slice(1)).toEqual([
        { id: visible.id, topic: visible.topic, payload: visible.payload, createdAtMs: h.clock.now() },
      ]);
    } finally { socket.terminate(); }
  } finally { await h.close(); }
}, 20_000);

it('starts a fresh stream at the tail and resumes a stale cursor with an explicit resync', async () => {
  const h = await createHarness();
  const feed = createEventFeed(h.deps);
  try {
    const alice = await h.guest();
    const historic = await h.store.transaction(tx => appendEvent(tx, h.clock, { topic: 'historic', payload: {} }));
    const fresh: object[] = [];
    const close = feed.add(alice.accountId, undefined, {
      send(event) { fresh.push(event); return true; }, heartbeat: () => true, close() {},
    });
    await expect.poll(() => fresh).toEqual([{
      id: historic.id, topic: 'cursor', payload: { cursor: historic.id }, createdAtMs: h.clock.now(),
    }]);
    close();
    h.clock.advance(8 * 86_400_000);
    await pruneEvents(h.deps);
    const current = await h.store.transaction(tx => appendEvent(tx, h.clock, { topic: 'current', payload: {} }));
    const resumed: object[] = [];
    feed.add(alice.accountId, 0, {
      send(event) { resumed.push(event); return true; }, heartbeat: () => true, close() {},
    });
    await expect.poll(() => resumed).toEqual([{
      id: current.id, topic: 'resync', payload: { cursor: current.id }, createdAtMs: h.clock.now(),
    }]);
    expect(await h.store.read(tx => tx.get('event_outbox', historic.id))).toBeUndefined();
  } finally {
    feed.close();
    await h.close();
  }
}, 30_000);
