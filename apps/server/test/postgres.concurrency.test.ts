import { randomUUID } from 'node:crypto';
import { utcDay } from '@bloomshock/engine';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appendEvent } from '../src/events.js';
import { resolveDueWeather } from '../src/services/plants.js';
import { weatherEpochId, weatherEpochMs } from '../src/services/weather.js';
import { applyPostings, suncoinGrant } from '../src/services/wallet.js';
import { PostgresStore } from '../src/store/index.js';
import type { ClientSource } from '../src/store/index.js';
import { migrate } from '../src/store/migrate.js';
import { createHarness, TestClock } from './support.js';
import type { EventOutboxRow } from '../src/store/index.js';
import { earnedTrophy } from './auction-fixture.js';
import { addFruit, enableRaidAccount, idKey, raidClock, seedSeason, testDay } from './raid-fixture.js';

const connectionString = process.env.TEST_DATABASE_URL;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe.skipIf(!connectionString)('Postgres multi-connection locking', () => {
  const schema = 'bloomshock_test_' + randomUUID().replaceAll('-', '');
  const clock = new TestClock();
  let admin: pg.Pool;
  let pool: pg.Pool;
  let store: PostgresStore;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString });
    await admin.query('CREATE SCHEMA "' + schema + '"');
    pool = new pg.Pool({ connectionString, max: 8, options: '-c search_path=' + schema });
    const source: ClientSource = pool;
    store = new PostgresStore(source);
    await migrate(source);
    await seedSeason({ store, clock: raidClock() });
    await store.transaction(async tx => {
      for (const id of ['a', 'b']) {
        await tx.insert('accounts', { id, invite_code: id, created_at: clock.now() });
        await tx.insert('wallets', { account_id: id });
      }
      await applyPostings(tx, { txId: 'fund', nowMs: clock.now(), reason: 'test' }, [
        ...suncoinGrant('a', 'issuance:test', 100),
        ...suncoinGrant('b', 'issuance:test', 100),
      ]);
    });
  }, 20_000);

  afterAll(async () => {
    try {
      await pool?.end();
      await admin?.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE');
    } finally {
      await admin?.end();
    }
  });

  it('takes a real row lock and makes a waiting writer see the committed state', async () => {
    const held = deferred<void>();
    const finish = deferred<void>();
    const owner = store.transaction(async tx => {
      await tx.get('accounts', 'a', { forUpdate: true });
      held.resolve();
      await finish.promise;
      await tx.update('accounts', 'a', { harvests: 1 });
    });
    let waiter: Promise<number> | undefined;
    try {
      await Promise.race([held.promise, owner]);
      await expect(pool.query("SELECT id FROM accounts WHERE id = 'a' FOR UPDATE NOWAIT"))
        .rejects.toMatchObject({ code: '55P03' });
      waiter = store.transaction(async tx => {
        const row = await tx.get('accounts', 'a', { forUpdate: true });
        return (await tx.update('accounts', 'a', { harvests: row!.harvests + 1 })).harvests;
      });
    } finally {
      finish.resolve();
      await owner;
    }
    expect(await waiter).toBe(2);
  });

  it('locks opposite-direction wallet transfers in the same order and preserves all balances', async () => {
    const post = (id: string, from: string, to: string, amount: number) =>
      store.transaction(tx => applyPostings(tx, { txId: id, nowMs: clock.now(), reason: 'test transfer' }, [
        { account: 'wallet:' + from, currency: 'suncoins', delta: -amount },
        { account: 'account:' + to, currency: 'suncoins', delta: amount },
      ]));
    await Promise.all(Array.from({ length: 20 }, (_, index) =>
      index % 2 === 0 ? post('ab-' + index, 'a', 'b', 3) : post('ba-' + index, 'b', 'a', 2)));
    expect((await store.read(reader => reader.find('wallets'))).map(row => row.suncoins)).toEqual([90, 110]);
    const postings = (await store.read(reader => reader.find('audit_ledger', { currency: 'suncoins' })))
      .filter(row => row.tx_id === 'fund' || /^(ab|ba)-/.test(row.tx_id));
    expect(postings).toHaveLength(44);
    expect(postings.reduce((sum, row) => sum + row.delta, 0)).toBe(0);
  });

  it('assigns cursor IDs in commit order across different clients', async () => {
    const appended = deferred<number>();
    const commit = deferred<void>();
    const producer = store.transaction(async tx => {
      const row = await appendEvent(tx, clock, { topic: 'first', payload: {} });
      appended.resolve(row.id);
      await commit.promise;
      return row;
    });
    let next: Promise<EventOutboxRow> | undefined;
    try {
      await Promise.race([appended.promise, producer]);
      expect(await store.read(reader => reader.find('event_outbox'))).toEqual([]);
      await expect(pool.query('SELECT * FROM event_sequence FOR UPDATE NOWAIT')).rejects.toMatchObject({ code: '55P03' });
      next = store.transaction(tx => appendEvent(tx, clock, { topic: 'second', payload: {} }));
    } finally {
      commit.resolve();
      await producer;
    }
    const firstId = await appended.promise;
    await next;
    expect((await store.read(reader => reader.find('event_outbox', {}, { gt: { id: firstId } }))).map(row => row.topic))
      .toEqual(['second']);
  });

  it('materializes a blocked later weather epoch before taking the event sequence lock', async () => {
    const h = await createHarness({ clock: raidClock(), overrides: { store, ids: { next: randomUUID } } });
    const producer = await pool.connect();
    let replay: Promise<unknown> | undefined;
    try {
      const owner = await h.guest();
      await enableRaidAccount(store, owner, h.clock.now());
      await addFruit(h.deps, owner, { strikes: [], checks_used: 0 });
      const first = weatherEpochId(h.clock.now()) + 1;
      h.clock.advance(2 * weatherEpochMs);
      await store.transaction(tx => tx.insert('weather_epochs', {
        id: first, starts_at: first * weatherEpochMs, epoch_seed: 'f'.repeat(64), weather: 'rain', wind: 'N',
      }));
      const later = first + 1;
      const backend = (await producer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await producer.query('BEGIN');
      await producer.query("INSERT INTO weather_epochs (id, starts_at, epoch_seed, weather, wind) VALUES ($1,$2,$3,'clear','N')",
        [later, later * weatherEpochMs, 'f'.repeat(64)]);
      replay = store.transaction(tx => resolveDueWeather(tx, h.deps, owner.accountId));
      await vi.waitFor(async () => {
        const blocked = await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [backend]);
        expect(blocked.rowCount).toBe(1);
      });
      await expect(producer.query('SELECT * FROM event_sequence FOR UPDATE NOWAIT')).resolves.toMatchObject({ rowCount: 1 });
      await producer.query("INSERT INTO event_outbox (topic, payload, created_at) VALUES ('weather.test', '{}', $1)", [h.clock.now()]);
      await producer.query('COMMIT');
      await replay;
      expect(await store.read(tx => tx.get('sync_cursors', owner.accountId))).toMatchObject({ last_epoch_id: later });
    } finally {
      await producer.query('ROLLBACK');
      producer.release();
      await replay;
      await h.close();
    }
  }, 20_000);

  it('serializes harvest and raid commit on the same plant at T0', async () => {
    const h = await createHarness({ clock: raidClock(), overrides: { store, ids: { next: randomUUID } } });
    try {
      const attacker = await h.guest();
      const defender = await h.guest();
      await enableRaidAccount(store, attacker, h.clock.now());
      await enableRaidAccount(store, defender, h.clock.now());
      const plant = await addFruit(h.deps, defender);
      const locked = await h.authed(attacker, { method: 'POST', url: '/v1/raid/lock', headers: idKey('lock'),
        payload: { plantId: plant.id } });
      expect(locked.statusCode, locked.body).toBe(200);
      const { id, commitAtMs } = locked.json<{ id: string; commitAtMs: number }>();
      h.clock.set(commitAtMs);
      const [harvest, commit] = await Promise.all([
        h.authed(defender, { method: 'POST', url: '/v1/garden/harvest', headers: idKey('harvest'), payload: { plantId: plant.id } }),
        h.authed(attacker, { method: 'POST', url: '/v1/raid/commit', payload: { raidId: id } }),
      ]);
      expect(harvest.statusCode, harvest.body).toBe(409);
      expect(commit.statusCode, commit.body).toBe(200);
      expect(await store.read(tx => tx.get('plants', plant.id))).toMatchObject({ state: 'COMMITTED', harvest_disabled: true });
      expect(await store.read(tx => tx.find('audit_ledger', { account_id: defender.accountId, reason: 'plant.harvest' }))).toEqual([]);
    } finally { await h.close(); }
  }, 20_000);

  it('rechecks and refunds the previous leader when concurrent proxy bids lock the listing', async () => {
    const h = await createHarness({ clock: raidClock(), overrides: { store, ids: { next: randomUUID } } });
    try {
      const seller = await h.guest();
      const first = await h.guest();
      const second = await h.guest();
      for (const account of [seller, first, second]) {
        await enableRaidAccount(store, account, h.clock.now());
        await h.grant(account, 1_000);
      }
      const trophy = await earnedTrophy(h.deps, seller);
      const listed = await h.authed(seller, { method: 'POST', url: '/v1/auction/list', headers: idKey('list'),
        payload: { trophyId: trophy.id, reserve: 100, durationMs: testDay } });
      expect(listed.statusCode, listed.body).toBe(200);
      const { id: auctionId } = listed.json<{ id: string }>();
      const bids = await Promise.all([first, second].map((actor, index) => h.authed(actor, {
        method: 'POST', url: '/v1/auction/bid', headers: idKey('bid'), payload: { auctionId, maxBid: index ? 200 : 150 },
      })));
      for (const bid of bids) expect(bid.statusCode, bid.body).toBe(200);
      const listing = await store.read(tx => tx.get('auctions', auctionId));
      expect(listing).toMatchObject({ price: 158 });
      expect(await store.read(tx => tx.get('auction_bids', listing!.leader_bid_id!))).toMatchObject({ bidder_id: second.accountId, max_bid: 200 });
      expect(await store.read(tx => tx.get('wallets', first.accountId))).toMatchObject({ suncoins: 1_000 });
      expect(await store.read(tx => tx.get('wallets', second.accountId))).toMatchObject({ suncoins: 800 });
      expect(await store.read(tx => tx.find('auction_escrow', { auction_id: auctionId, released_at: null }))).toHaveLength(1);
    } finally { await h.close(); }
  }, 20_000);
  it('serializes competing install claims and simultaneous draws from one First Front hand', async () => {
    const h = await createHarness({ clock: raidClock(), overrides: { store, ids: { next: randomUUID } } });
    try {
      const who = await h.guest();
      const account_id = who.accountId;
      const post = (path: string, payload: object) => h.authed(who, {
        method: 'POST', url: '/v1/' + path, payload, headers: idKey(randomUUID()),
      });
      const claims = await Promise.all(['red', 'blue', 'green'].map(cohortId => post('attribution/install', { cohortId })));
      expect(claims.filter(claim => claim.json().attributed)).toHaveLength(1);
      expect(new Set(claims.map(claim => claim.json().cohortId)).size).toBe(1);
      expect(await store.read(tx => tx.find('telemetry_events', { account_id, event: 'install_attributed' }))).toHaveLength(1);
      const tutorial = await post('ftue/claim', {});
      expect(tutorial.statusCode, tutorial.body).toBe(200);
      const [seed] = await store.read(tx => tx.find('seed_inventory', { account_id, provenance: 'first_front' }));
      const planted = await post('garden/plant', { bedId: account_id + ':bed:01', seedId: seed!.id });
      expect(planted.statusCode, planted.body).toBe(200);
      h.clock.advance(60_000);
      const draws = await Promise.all([0, 1, 2].map(jarIndex =>
        post('garden/first-front/fire', { jarIndex, handRevision: 0, wind: 'N' })));
      expect(draws.map(draw => draw.statusCode).sort()).toEqual([200, 409, 409]);
      expect(await store.read(tx => tx.get('first_front', account_id))).toMatchObject({ hand_revision: 1, draw_index: 4 });
      expect(await store.read(tx => tx.find('event_outbox', { account_id, topic: 'garden.storm' }))).toHaveLength(1);
    } finally { await h.close(); }
  }, 20_000);

  it('serializes the final Championship slot across real PostgreSQL connections', async () => {
    const h = await createHarness({ clock: raidClock(), overrides: { store, ids: { next: randomUUID } } });
    try {
      const player = await h.guest();
      await store.transaction(tx => tx.update('accounts', player.accountId, {
        handle: 'PgCupGrower', created_at: h.clock.now() - 4 * testDay,
      }));
      const day = utcDay(h.clock.now());
      const submit = (attemptNumber: number, key: string) => h.authed(player, {
        method: 'POST', url: '/v1/championship/attempt', headers: { 'idempotency-key': key },
        payload: { day, attemptNumber, placements: [{ pieceId: 'flora-1', cell: 0 }] },
      });
      for (let number = 1; number <= 11; number++) {
        const response = await submit(number, 'sequential-' + number);
        expect(response.statusCode, response.body).toBe(200);
      }
      const responses = await Promise.all(Array.from({ length: 16 }, (_, i) => submit(12, 'race-' + i)));
      expect(responses.filter(response => response.statusCode === 200)).toHaveLength(1);
      for (const response of responses.filter(response => response.statusCode !== 200)) {
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toMatchObject({ error: { code: 'ATTEMPT_LIMIT' } });
      }
      const rows = await store.read(tx => tx.find('championship_attempts', { account_id: player.accountId, day },
        { orderBy: [['attempt_number', 'asc']] }));
      expect(rows.map(row => row.attempt_number)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    } finally { await h.close(); }
  });

});
