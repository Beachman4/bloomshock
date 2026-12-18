import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { buildApp } from './app.js';
import { openAsnResolver } from './asn.js';
import { loadConfig } from './config.js';
import { createFcmTransport, pushSigningKey } from './push.js';
import { memoryPushSegmentIndex } from './push-segments.js';
import { redisAdapters, redisAlertWorker, redisPushWorker } from './redis.js';
import { redisPushSegmentIndex } from './redis-push-segments.js';
import type { AppDeps } from './runtime.js';
import { MemoryStore, PostgresStore } from './store/index.js';
import { migrate } from './store/migrate.js';
import { dispatchPush, pushInput } from './services/push.js';
import { createOAuthVerifier } from './services/oauth-verify.js';
import { createPostHogClient } from './services/posthog.js';
import { createR2ReplayStore } from './services/replay-r2.js';
import { createReplayRenderer } from './services/replay-renderer.js';
import { bootstrapSeasonOne, rollDueSeasons } from './services/seasons.js';
import { periodicJobs, startWorker } from './worker.js';

const config = loadConfig();
const clock = { now: () => Date.now() };
if (config.pushSigningKey) pushSigningKey(config.pushSigningKey);
const pushTransport = config.fcmServiceAccountJson ? createFcmTransport(config.fcmServiceAccountJson, clock) : undefined;
const startupWarnings: string[] = [];
const asnResolver = await openAsnResolver(config.asnDbPath, message => startupWarnings.push(message));
const pool = config.databaseUrl ? new pg.Pool({ connectionString: config.databaseUrl, max: config.pgPoolMax,
  connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000, idle_in_transaction_session_timeout: 30_000,
  statement_timeout: 30_000,
}) : undefined;
const posthog = createPostHogClient(config, clock);
const store = pool ? new PostgresStore(pool, 3, posthog) : new MemoryStore(posthog);
let lastRedisWarning = -Infinity;
function logRedisError(error: Error) {
  const now = clock.now();
  if (now - lastRedisWarning < 60_000) return;
  lastRedisWarning = now;
  app.log.warn({ errorName: error.name }, 'Redis connection error');
}
const messaging = config.redisUrl ? redisAdapters(config.redisUrl, logRedisError) : undefined;
const replayObjectStore = config.replayR2 ? createR2ReplayStore(config.replayR2) : undefined;
const deps: AppDeps = {
  config, clock, store, asnResolver, posthog,
  oauthVerifier: createOAuthVerifier(config, clock),
  replayRenderer: createReplayRenderer(config, replayObjectStore),
  ...(replayObjectStore ? { replayObjectStore } : {}),
  ids: { next: randomUUID },
  random: () => randomBytes(6).readUIntBE(0, 6) / 2 ** 48,
  queue: messaging?.queue ?? { async enqueue() { throw new Error('REDIS_URL is required for job dispatch'); } },
  notifier: messaging?.notifier ?? { async publish() {} },
  pushSegments: messaging && pool ? redisPushSegmentIndex(messaging.connection, store) : memoryPushSegmentIndex(store),
};
const app = buildApp(deps);
pool?.on('error', error => app.log.error({ errorName: error.name, code: 'code' in error ? error.code : undefined },
  'Idle PostgreSQL connection failed'));
for (const warning of startupWarnings) app.log.warn(warning);

let pushWorker: ReturnType<typeof redisPushWorker> | undefined;
let alertWorker: ReturnType<typeof redisAlertWorker> | undefined;
let worker: ReturnType<typeof startWorker> | undefined;

let closing: Promise<void> | undefined;
function close(): Promise<void> {
  closing ??= (async () => {
    try {
      await Promise.all([app.close(), worker?.close(), pushWorker?.close(), alertWorker?.close()]);
    } finally {
      try {
        await deps.queue.close?.();
      } finally {
        await Promise.all([deps.notifier.close?.(), pool?.end(), posthog.close()]);
      }
    }
  })();
  return closing;
}

function signal(): void {
  void close().catch(() => { process.exitCode = 1; });
}
process.once('SIGINT', signal);
process.once('SIGTERM', signal);

try {
  if (pool) {
    const applied = await migrate(pool);
    app.log.info({ applied }, 'Database migrations are current');
  }
  if (!closing) {
    const season = await bootstrapSeasonOne(store, clock.now(), config.seasonOneStartMs);
    if (config.seasonOneStartMs !== undefined && config.seasonOneStartMs !== season.starts_at) {
      app.log.warn({ startsAtMs: season.starts_at }, 'Season 1 already exists with its original start time');
    }
    await rollDueSeasons(deps);
    if (!closing) {
      await app.listen({ host: config.host, port: config.port });
      if (!closing) {
        worker = startWorker(deps, (name, error) => {
          app.log.error({ name, errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Periodic job failed');
        }, periodicJobs);
        void deps.pushSegments.refresh(clock.now()).catch(error => {
          app.log.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Push segment rebuild is pending');
        });
        if (config.redisUrl) alertWorker = redisAlertWorker(config.redisUrl, app.log, logRedisError);
        if (config.redisUrl && pushTransport) {
          pushWorker = redisPushWorker(config.redisUrl, async (topic, payload, outboxId) => {
            const input = pushInput(topic, payload);
            if (input) await dispatchPush(deps, pushTransport, outboxId, input);
          }, logRedisError, error => app.log.error({ errorName: error.name }, 'Push job failed'));
        }
      }
    }
  }
} catch (error) {
  app.log.error({ error }, 'Failed to start server');
  await close();
  process.exitCode = 1;
}
