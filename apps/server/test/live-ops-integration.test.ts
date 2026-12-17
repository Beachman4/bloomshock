import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { appendEvent, appendJob } from '../src/events.js';
import type { PushMessage } from '../src/push.js';
import { redisAdapters, redisAlertWorker } from '../src/redis.js';
import { redisPushSegmentIndex } from '../src/redis-push-segments.js';
import { createEventFeed } from '../src/services/events.js';
import { dispatchPush } from '../src/services/push.js';
import { PostgresStore } from '../src/store/index.js';
import type { Json, Store } from '../src/store/index.js';
import { migrate } from '../src/store/migrate.js';
import { dispatchJobOutbox } from '../src/worker.js';
import { createHarness, TestClock } from './support.js';

const connectionString = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;

describe.skipIf(!connectionString || !redisUrl)('real Postgres and Redis live operations', () => {
  const schema = 'bloomshock_liveops_' + randomUUID().replaceAll('-', '');
  let admin: pg.Pool;
  let pool: pg.Pool;
  let store: PostgresStore;
  let messaging: ReturnType<typeof redisAdapters>;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000 });
    await admin.query('CREATE SCHEMA "' + schema + '"');
    pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema, connectionTimeoutMillis: 5_000 });
    store = new PostgresStore(pool);
    await migrate(pool);
    messaging = redisAdapters(redisUrl!, () => {});
    if (messaging.connection.status !== 'ready') await new Promise<void>((resolve, reject) => {
      messaging.connection.once('ready', resolve);
      messaging.connection.once('error', reject);
    });
  }, 20_000);

  afterAll(async () => {
    try {
      await messaging?.queue.close?.();
      await messaging?.notifier.close?.();
      await pool?.end();
      await admin?.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
    } finally {
      await admin?.end();
    }
  });

  it('consumes moderation and purchase alerts once and logs structured error fields', async () => {
    const h = await createHarness({ overrides: { store, queue: messaging.queue, ids: { next: randomUUID } } });
    const logs: { data: object; message: string }[] = [];
    const worker = redisAlertWorker(redisUrl!, { error(data, message) { logs.push({ data, message }); } }, () => {});
    try {
      const alerts = await h.store.transaction(async tx => Promise.all([
        appendJob(tx, h.deps, { topic: 'moderation.sla.warning', payload: { reportId: 'late' } }),
        appendJob(tx, h.deps, { topic: 'revenuecat.unfulfilled', payload: { eventId: 'unmapped' } }),
      ]));
      await dispatchJobOutbox(h.deps);
      for (const alert of alerts) await messaging.queue.enqueue(alert!.topic, alert!.payload, alert!.id);
      await expect.poll(() => logs).toHaveLength(2);
      expect(logs).toEqual(expect.arrayContaining(alerts.map(alert => ({ message: 'Operator alert',
        data: { topic: alert!.topic, outboxId: alert!.id, payload: alert!.payload } }))));
    } finally {
      await worker.close();
      await h.close();
    }
  }, 15_000);

  it('resumes Redis bitmap pages after a PostgreSQL push writeback fails', async () => {
    const clock = new TestClock(21_000 * 86_400_000 + 12 * 3_600_000);
    const h = await createHarness({ clock, overrides: {
      store, ids: { next: randomUUID }, pushSegments: redisPushSegmentIndex(messaging.connection, store, schema + ':'),
    } });
    try {
      const tokens = Array.from({ length: 130 }, () => randomUUID());
      await store.transaction(async tx => {
        for (const id of tokens) {
          await tx.insert('accounts', { id, invite_code: id, created_at: clock.now() });
          await tx.insert('push_devices', { id, account_id: id, token: id, platform: 'android', registered_at: clock.now() });
        }
      });
      await h.deps.pushSegments.refresh(clock.now());
      const job = await store.transaction(tx => appendJob(tx, h.deps, { topic: 'push.weather_storms', payload: {} }));
      let writes = 0;
      const interrupted: Store = {
        kind: 'postgres', read: store.read.bind(store), health: store.health.bind(store),
        transaction(fn) { return ++writes === 2 ? Promise.reject(new Error('writeback interrupted')) : store.transaction(fn); },
      };
      const sent: string[] = [];
      const transport = { async sendEachForMulticast(message: PushMessage) {
        sent.push(...message.tokens);
        return { responses: message.tokens.map(() => ({ success: true as const })) };
      } };
      const input = { channel: 'weather_storms' as const };
      await expect(dispatchPush({ ...h.deps, store: interrupted }, transport, job!.id, input)).rejects.toThrow('writeback interrupted');
      expect(sent).toHaveLength(64);
      await dispatchPush(h.deps, transport, job!.id, input);
      expect(sent).toHaveLength(tokens.length);
      expect(new Set(sent)).toEqual(new Set(tokens));
    } finally { await h.close(); }
  }, 20_000);

  it('hands paused catch-up to the replica reader without gaps, duplicates or account leakage', async () => {
    const h = await createHarness({ overrides: {
      store, config: loadConfig({ NODE_ENV: 'test', REDIS_URL: redisUrl! }), ids: { next: randomUUID },
    } });
    let reads = 0;
    const measured: Store = {
      kind: 'postgres', transaction: store.transaction.bind(store), health: store.health.bind(store),
      read(fn) { reads++; return store.read(fn); },
    };
    const feed = createEventFeed({ ...h.deps, store: measured });
    let resume!: () => void;
    const paused = new Promise<void>(resolve => { resume = resolve; });
    try {
      const alice = await h.guest(), bob = await h.guest();
      const events = await store.transaction(async tx => [
        await appendEvent(tx, h.clock, { topic: 'baseline', payload: {} }),
        await appendEvent(tx, h.clock, { accountId: alice.accountId, topic: 'catch-up', payload: {} }),
        await appendEvent(tx, h.clock, { accountId: bob.accountId, topic: 'bob-only', payload: {} }),
        await appendEvent(tx, h.clock, { topic: 'old-public', payload: {} }),
      ]);
      const seen: string[] = [];
      feed.add(alice.accountId, events[0]!.id, {
        async send(event) {
          seen.push(event.topic);
          if (event.topic === 'catch-up') await paused;
          return true;
        },
        heartbeat: () => true, close() {},
      });
      await expect.poll(() => seen).toEqual(['catch-up']);
      const bobEvents: { topic: string; payload: Json }[] = [];
      feed.add(bob.accountId, events[3]!.id, {
        send(event) { bobEvents.push(event); return true; },
        heartbeat: () => true, close() {},
      });
      const live = await store.transaction(async tx => [
        await appendEvent(tx, h.clock, { topic: 'live-public', payload: {} }),
        await appendEvent(tx, h.clock, { accountId: alice.accountId, topic: 'live-alice', payload: {} }),
        await appendEvent(tx, h.clock, { accountId: bob.accountId, topic: 'live-bob', payload: {} }),
      ]);
      await messaging.notifier.publish(null, live[2]!.id);
      await expect.poll(() => bobEvents.map(event => event.topic), { timeout: 5_000 }).toEqual(['live-public', 'live-bob']);
      resume();
      await expect.poll(() => seen).toEqual(['catch-up', 'old-public', 'live-public', 'live-alice']);
      const final = await store.transaction(tx => appendEvent(tx, h.clock, { topic: 'after-handover', payload: {} }));
      await messaging.notifier.publish(null, final.id);
      await expect.poll(() => seen, { timeout: 5_000 }).toEqual([
        'catch-up', 'old-public', 'live-public', 'live-alice', 'after-handover',
      ]);
      const completedReads = reads;
      await expect.poll(() => reads - completedReads, { timeout: 3_000 }).toBe(1);
    } finally {
      resume();
      feed.close();
      await h.close();
    }
  }, 20_000);
});
