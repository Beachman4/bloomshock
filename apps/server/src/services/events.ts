import { Redis } from 'ioredis';
import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';
import type { EventOutboxRow, Reader } from '../store/index.js';
import { renewPresence } from './presence.js';
import { lockAccounts } from './wallet.js';

export const eventPageSize = 100;
const pollMs = 1_000;
const heartbeatMs = 20_000;
const replicaLimit = 1_000;
const accountLimit = 4;
const redisChannel = 'bloomshock:events';

export function eventCursor(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new HttpError(400, 'INVALID_CURSOR', 'Supply a non-negative event ID.');
  }
  return Number(value);
}

function eventView(row: EventOutboxRow) {
  return { id: row.id, topic: row.topic, payload: row.payload, createdAtMs: row.created_at };
}

export async function readEvents(tx: Reader, accountId: string, after: number, through?: number) {
  const options = { gt: { id: after }, ...(through === undefined ? {} : { lte: { id: through } }), limit: eventPageSize };
  const [global, privateEvents] = await Promise.all([
    tx.find('event_outbox', { account_id: null }, options),
    tx.find('event_outbox', { account_id: accountId }, options),
  ]);
  // The allocator holds its sequence row until commit, so IDs follow commit order.
  return [...global, ...privateEvents].sort((a, b) => a.id - b.id).slice(0, eventPageSize).map(eventView);
}

const retentionKey = 'events';
const retentionMs = 7 * 86_400_000;
const pendingLimit = eventPageSize * 4;

async function prunedThrough(tx: Reader) {
  return (await tx.get('event_retention', retentionKey))?.pruned_through ?? 0;
}

async function eventBounds(tx: Reader) {
  const pruned = await prunedThrough(tx);
  const [last] = await tx.find('event_outbox', {}, { orderBy: [['id', 'desc']], limit: 1 });
  return { pruned, tail: last?.id ?? pruned };
}

export async function pruneEvents(deps: AppDeps): Promise<void> {
  const cutoff = deps.clock.now() - retentionMs;
  if (cutoff < 0) return;
  for (let page = 0; page < 20; page++) {
    const deleted = await deps.store.transaction(async tx => {
      await tx.insertIfAbsent('event_retention', { id: retentionKey });
      await tx.get('event_retention', retentionKey, { forUpdate: true });
      const oldest = await tx.find('event_outbox', {}, { limit: eventPageSize });
      let through: number | undefined;
      let count = 0;
      // Prune a contiguous prefix even when delayed events carry an earlier creation time.
      for (const row of oldest) {
        if (row.created_at > cutoff) break;
        await tx.delete('event_outbox', row.id);
        through = row.id;
        count++;
      }
      if (through !== undefined) await tx.update('event_retention', retentionKey, { pruned_through: through });
      return count;
    });
    if (deleted < eventPageSize) return;
  }
}

type FeedEvent = ReturnType<typeof eventView>;

interface Connection {
  send(event: FeedEvent): boolean | Promise<boolean>;
  heartbeat(now: number): boolean;
  close(): void;
}

interface Subscriber {
  readonly heartbeat: () => void;
  readonly enqueue: (event: FeedEvent) => void;
  readonly close: () => void;
}

export function createEventFeed(deps: AppDeps) {
  const accounts = new Map<string, Set<Subscriber>>();
  const renewingAccounts = new Set<string>();
  let connections = 0;
  let subscriber: Redis | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let generation = 0;
  let sharedCursor: Promise<number> | undefined;
  let reading = false;
  let wakePending = false;

  function initialize() {
    const started = generation;
    return sharedCursor ??= deps.store.read(eventBounds).then(({ tail }) => tail).catch(error => {
      if (generation === started) sharedCursor = undefined;
      throw error;
    });
  }

  function fanOut(event: FeedEvent, accountId: string | null) {
    const audience = accountId === null ? accounts.values() : [accounts.get(accountId)];
    for (const feeds of audience) for (const feed of feeds ?? []) feed.enqueue(event);
  }

  function renewAccountPresence(accountId: string) {
    if (renewingAccounts.has(accountId) || !accounts.has(accountId)) return;
    renewingAccounts.add(accountId);
    const closeAccount = () => { for (const feed of accounts.get(accountId) ?? []) feed.close(); };
    void deps.store.transaction(async tx => {
      const account = (await lockAccounts(tx, [accountId])).get(accountId)!;
      if (account.ejected_at !== null || account.deleted_at !== null) return false;
      await renewPresence(tx, accountId, deps.clock.now());
      return true;
    }).then(active => { if (!active) closeAccount(); }, closeAccount).finally(() => { renewingAccounts.delete(accountId); });
  }

  const control = (topic: 'cursor' | 'resync', cursor: number): FeedEvent =>
    ({ id: cursor, topic, payload: { cursor }, createdAtMs: deps.clock.now() });

  function wake() {
    if (stopped || connections === 0) return;
    if (reading) {
      wakePending = true;
      return;
    }
    reading = true;
    const started = generation;
    void (async () => {
      const after = await initialize();
      if (generation !== started) return;
      const page = await deps.store.read(async tx => {
        const pruned = await prunedThrough(tx);
        if (after < pruned) return { resync: (await eventBounds(tx)).tail };
        return { rows: await tx.find('event_outbox', {}, { gt: { id: after }, limit: eventPageSize }) };
      });
      if (generation !== started) return;
      if (page.resync !== undefined) {
        sharedCursor = Promise.resolve(page.resync);
        fanOut(control('resync', page.resync), null);
      } else if (page.rows?.length) {
        sharedCursor = Promise.resolve(page.rows.at(-1)!.id);
        wakePending ||= page.rows.length === eventPageSize;
        for (const row of page.rows) fanOut(eventView(row), row.account_id);
      }
    })().catch(() => { /* The next poll retries from the same cursor. */ }).finally(() => {
      reading = false;
      if (wakePending) {
        wakePending = false;
        wake();
      }
    });
  }

  function startLoops() {
    if (poll) return;
    poll = setInterval(wake, pollMs);
    poll.unref();
    heartbeat = setInterval(() => {
      for (const [accountId, feeds] of accounts) {
        for (const feed of feeds) feed.heartbeat();
        renewAccountPresence(accountId);
      }
    }, heartbeatMs);
    heartbeat.unref();
    if (!deps.config.redisUrl) return;
    subscriber = new Redis(deps.config.redisUrl, { maxRetriesPerRequest: 1 });
    subscriber.on('error', () => { /* SQL polling covers Redis downtime. */ });
    subscriber.on('message', wake);
    void subscriber.subscribe(redisChannel).catch(() => { /* SQL polling remains active. */ });
  }

  function stopLoops() {
    generation++;
    sharedCursor = undefined;
    wakePending = false;
    clearInterval(poll);
    clearInterval(heartbeat);
    poll = undefined;
    heartbeat = undefined;
    subscriber?.disconnect();
    subscriber = undefined;
  }

  return {
    hasCapacity(accountId: string) {
      return !stopped && connections < replicaLimit && (accounts.get(accountId)?.size ?? 0) < accountLimit;
    },
    add(accountId: string, after: number | undefined, connection: Connection): () => void {
      let cursor = after ?? 0;
      let catchingUp = true;
      let draining = false;
      let closed = false;
      const pending: FeedEvent[] = [];
      const feeds = accounts.get(accountId) ?? new Set<Subscriber>();

      async function send(event: FeedEvent) {
        if (closed) return false;
        if (!(await connection.send(event))) {
          feed.close();
          return false;
        }
        cursor = event.id;
        return true;
      }

      async function drain() {
        if (catchingUp || draining || closed) return;
        draining = true;
        try {
          while (pending.length && !closed) {
            const event = pending.shift()!;
            if (event.id > cursor && !(await send(event))) return;
          }
        } catch {
          feed.close();
        } finally {
          draining = false;
        }
      }

      async function catchUp() {
        // Subscribe before reading the boundary. Concurrent live events buffer while
        // catch-up reads through that boundary, then the cursor drops any overlap.
        await initialize();
        if (closed) return;
        const { pruned, tail } = await deps.store.read(eventBounds);
        if (closed) return;
        if (after === undefined) {
          await send(control('cursor', tail));
        } else if (after < pruned || after > tail) {
          await send(control('resync', tail));
        } else {
          while (!closed && cursor < tail) {
            const page = await deps.store.read(async tx => {
              if (cursor < await prunedThrough(tx)) return { resync: (await eventBounds(tx)).tail };
              return { events: await readEvents(tx, accountId, cursor, tail) };
            });
            if (page.resync !== undefined) {
              await send(control('resync', page.resync));
              break;
            }
            for (const event of page.events) if (!(await send(event))) return;
            if (page.events.length < eventPageSize) break;
          }
          cursor = Math.max(cursor, tail);
        }
        catchingUp = false;
        await drain();
      }

      const feed: Subscriber = {
        heartbeat() {
          if (!closed && !connection.heartbeat(deps.clock.now())) feed.close();
        },
        enqueue(event) {
          if (closed) return;
          if (pending.length >= pendingLimit) {
            feed.close();
            return;
          }
          pending.push(event);
          void drain();
        },
        close() {
          if (closed) return;
          closed = true;
          feeds.delete(feed);
          if (!feeds.size) accounts.delete(accountId);
          if (--connections === 0) stopLoops();
          connection.close();
        },
      };
      const first = feeds.size === 0;
      feeds.add(feed);
      accounts.set(accountId, feeds);
      connections++;
      startLoops();
      feed.heartbeat();
      if (first) renewAccountPresence(accountId);
      void catchUp().catch(feed.close);
      wake();
      return feed.close;
    },
    close() {
      stopped = true;
      for (const feeds of accounts.values()) for (const feed of feeds) feed.close();
      stopLoops();
    },
  };
}
