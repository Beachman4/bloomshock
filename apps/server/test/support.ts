import { PGlite } from '@electric-sql/pglite';
import { SplitMix64 } from '@bloomshock/engine';
import type { InjectOptions } from 'fastify';
import { afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { memoryPushSegmentIndex } from '../src/push-segments.js';
import type { AppDeps, Clock, Queue, Notifier } from '../src/runtime.js';
import { applyPostings, suncoinGrant } from '../src/services/wallet.js';
import { MemoryStore, PostgresStore, tables } from '../src/store/index.js';
import type { ClientSource, Store } from '../src/store/index.js';
import { migrate } from '../src/store/migrate.js';

export const productionEnv = {
  NODE_ENV: 'production', DATABASE_URL: 'postgresql://localhost/bloomshock',
  JWT_SECRET: 'j'.repeat(32), SERVER_SECRET: 's'.repeat(32), REVENUECAT_WEBHOOK_AUTH: 'revenuecat',
  ADMOB_SSV_VERIFY_SIGNATURE: 'true', PUBLIC_BASE_URL: 'https://bloomshock.test',
  ADMOB_AD_UNIT_MAP: JSON.stringify({
    harvest_bonus: 'ca-app-pub-1111222233334444/1111222233',
    incubator_boost: 'ca-app-pub-1111222233334444/1111222244',
    contract_fragment: 'ca-app-pub-1111222233334444/1111222255',
    post_raid_shield: 'ca-app-pub-1111222233334444/1111222266',
    restock_peek: 'ca-app-pub-1111222233334444/1111222277',
    shatter_seed: 'ca-app-pub-1111222233334444/1111222288',
  }),
} satisfies NodeJS.ProcessEnv;

export class TestClock implements Clock {
  constructor(private time = 1_800_000_000_000) {}
  now = (): number => this.time;
  set(nowMs: number): void { this.time = nowMs; }
  advance(ms: number): void { this.time += ms; }
}

/** PGlite has one connection. Hold an exclusive checkout across each SQL transaction. */
export async function pgliteSource() {
  const database = await PGlite.create();
  let tail = Promise.resolve();
  const source: ClientSource = {
    async connect() {
      const prior = tail;
      let release!: () => void;
      tail = new Promise(resolve => { release = resolve; });
      await prior;
      return {
        query: (sql, params) => database.query<Record<string, unknown>>(sql, params),
        exec: sql => database.exec(sql),
        release,
      };
    },
  };
  return { database, source };
}

let migratedDatabase: ReturnType<typeof pgliteSource> | undefined;
let harnesses = Promise.resolve();
const resetSql = 'TRUNCATE ' + Object.keys(tables).filter(table => table !== 'recipe_counters').map(table => '"' + table + '"').join(', ') +
  ' RESTART IDENTITY; UPDATE event_sequence SET last_id = 0; UPDATE recipe_counters SET last_serial = 0';

afterAll(async () => {
  if (migratedDatabase) await (await migratedDatabase).database.close();
});

async function checkoutMigratedStore() {
  const prior = harnesses;
  let release!: () => void;
  harnesses = new Promise(resolve => { release = resolve; });
  await prior;
  try {
    if (!migratedDatabase) {
      migratedDatabase = (async () => {
        const db = await pgliteSource();
        try { await migrate(db.source); } catch (error) { await db.database.close(); throw error; }
        return db;
      })();
    } else {
      await (await migratedDatabase).database.exec(resetSql);
    }
    return { store: new PostgresStore((await migratedDatabase).source), release };
  } catch (error) {
    release();
    throw error;
  }
}

export interface Guest {
  readonly accountId: string;
  readonly token: string;
}

export async function createHarness(options: {
  store?: 'memory' | 'pglite';
  clock?: TestClock;
  seed?: bigint;
  overrides?: Partial<AppDeps>;
} = {}) {
  const pglite = options.store === 'pglite' ? await checkoutMigratedStore() : undefined;
  const store: Store = pglite?.store ?? new MemoryStore();
  const clock = options.clock ?? new TestClock();
  const jobs: Parameters<Queue['enqueue']>[] = [];
  const notifications: Parameters<Notifier['publish']>[] = [];
  let id = 0;
  const deps: AppDeps = {
    store, clock, ids: { next: () => 'id-' + String(++id).padStart(8, '0') },
    random: new SplitMix64(options.seed ?? 31415n).nextDouble,
    config: loadConfig({ NODE_ENV: 'test' }),
    asnResolver: { async resolve() { return null; } },
    queue: { async enqueue(...params) { jobs.push(params); } },
    notifier: { async publish(...params) { notifications.push(params); } },
    pushSegments: memoryPushSegmentIndex(options.overrides?.store ?? store),
    ...options.overrides,
  };
  const app = await (async () => {
    try {
      const app = buildApp(deps);
      await app.ready();
      return app;
    } catch (error) {
      pglite?.release();
      throw error;
    }
  })();

  async function guest(deviceKey?: string): Promise<Guest> {
    const response = await app.inject({ method: 'POST', url: '/v1/auth/guest', payload: deviceKey === undefined ? {} : { deviceKey } });
    if (response.statusCode !== 200) throw new Error('Guest request failed: ' + response.body);
    return response.json<Guest>();
  }

  function authed(who: Guest, options: InjectOptions) {
    return app.inject({ ...options, headers: { ...options.headers, authorization: 'Bearer ' + who.token } });
  }

  function grant(account: Guest | string, suncoins: number, source = 'issuance:test'): Promise<void> {
    const id = typeof account === 'string' ? account : account.accountId;
    return deps.store.transaction(tx => applyPostings(tx, {
      txId: deps.ids.next(), nowMs: clock.now(), reason: 'test',
    }, suncoinGrant(id, source, suncoins)));
  }

  return {
    app, deps, clock, store: deps.store, guest, authed, grant, jobs, notifications,
    async close() {
      try { await app.close(); } finally { pglite?.release(); }
    },
  };
}
