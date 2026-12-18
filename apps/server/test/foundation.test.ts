import { FIRST_FRONT } from '@bloomshock/engine';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { appendEvent, appendJob } from '../src/events.js';
import { withIdempotency } from '../src/idempotency.js';
import { MemoryStore } from '../src/store/index.js';
import { dispatchJobOutbox, notifyEventOutbox } from '../src/worker.js';
import { createHarness } from './support.js';

const meRoute = { method: 'GET', url: '/v1/me' } as const;
const claimRoute = { method: 'POST', url: '/v1/ftue/claim' } as const;
const handleRoute = { method: 'POST', url: '/v1/profile/handle' } as const;

describe.each(['memory', 'pglite'] as const)('%s foundation routes', store => {
  let harness: Awaited<ReturnType<typeof createHarness>>;
  beforeAll(async () => { harness = await createHarness({ store }); }, 20_000);
  afterAll(async () => { await harness?.close(); });

  it('creates only the starting board and restores the same guest across concurrent requests', async () => {
    const [guest, restored] = await Promise.all([harness.guest('starter-device'.padEnd(32, 'x')), harness.guest('starter-device'.padEnd(32, 'x'))]);
    expect(guest.accountId).toBe(restored.accountId);
    const me = await harness.authed(restored, meRoute);
    expect(me.statusCode).toBe(200);
    expect(me.headers['x-server-time-ms']).toBe(String(harness.clock.now()));
    expect(me.json()).toMatchObject({
      handle: null, ftueClaimed: false, unlockedBeds: [1, 2], balances: {
        suncoins: 0, purchasedDewdrops: 0, promoDewdrops: 0, legacy: 0, essence: 0, dust: 0, hatchTickets: 0,
      },
      quietHours: { startMinute: 1_380, durationMinutes: 510 }, raid: { hasVoluntaryHold: false, shields: 0 },
    });
    expect(me.json()).not.toHaveProperty('device_key_hash');
    await harness.store.read(async reader => {
      expect(await reader.find('trophies', { account_id: guest.accountId })).toHaveLength(0);
      expect(await reader.find('seed_inventory', { account_id: guest.accountId })).toHaveLength(0);
      expect(await reader.find('plants', { account_id: guest.accountId })).toEqual([
        expect.objectContaining({ bed_id: guest.accountId + ':bed:02', strikes: ['rain'], checks_used: 1 }),
      ]);
      expect((await reader.get('accounts', guest.accountId))?.device_key_hash).toMatch(/^[0-9a-f]{64}$/);
    });
    expect((await harness.app.inject({ method: 'POST', url: '/v1/auth/guest' })).statusCode).toBe(200);
  });

  it('claims both FTUE paths once, with the exact nontradeable trophy, wallet postings, seeds and beds', async () => {
    const guest = await harness.guest();
    const [harvest, hold] = await Promise.all([
      harness.authed(guest, { ...claimRoute, payload: { choice: 'harvest' } }),
      harness.authed(guest, { ...claimRoute, payload: { choice: 'hold' } }),
    ]);
    expect(harvest.statusCode).toBe(200);
    expect(hold.statusCode).toBe(200);
    expect(hold.json()).toEqual(harvest.json());
    expect(hold.json()).toMatchObject({
      appraisal: 1_627_972, unlockedBeds: [3, 4], harvestSuncoins: 500, raidSuncoins: 100,
      welcomeMythicSeeds: 1, acceleratedSproutSeeds: 1, acceleratedGrowthMs: 180_000,
    });
    expect((await harness.authed(guest, claimRoute)).statusCode).toBe(200);
    expect((await harness.authed(guest, meRoute)).json()).toMatchObject({
      balances: { suncoins: 600, hatchTickets: 1 }, unlockedBeds: [1, 2, 3, 4], ftueClaimed: true, activity: { harvests: 0 },
    });
    await harness.store.read(async reader => {
      const { accountId } = guest;
      expect(await reader.find('trophies', { account_id: accountId })).toEqual([
        expect.objectContaining({ appraisal: 1_627_972, tradeable: false, ladder_eligible: false, provenance: 'heirloom' }),
      ]);
      expect(await reader.find('seed_inventory', { account_id: accountId })).toEqual([
        expect.objectContaining({ rarity: 'mythic', purchased_entitlement: false }),
        expect.objectContaining({ rarity: 'common', growth_override_ms: 180_000 }),
        ...FIRST_FRONT.seeds.map(seed => expect.objectContaining({ ...seed, source: 'first_front' })),
      ]);
      const claim = await reader.get('ftue_entitlements', accountId);
      expect(claim).toBeDefined();
      const ledger = await reader.find('audit_ledger', { tx_id: claim!.tx_id }, { orderBy: [['posting_index', 'asc']] });
      expect(ledger.map(row => row.delta)).toEqual([-500, 500, -100, 100]);
      expect(await reader.find('event_outbox', { account_id: accountId })).toHaveLength(1);
      expect((await reader.find('telemetry_events', { account_id: accountId })).map(row => row.event))
        .toEqual(['tutorial_completed', 'currency_minted']);
    });
  });

  it('permanently binds referrals, restores a reinstall, and rejects self and linked accounts', async () => {
    const inviter = await harness.guest('inviter-stable'.padEnd(32, 'x'));
    const invitee = await harness.guest('invitee-stable'.padEnd(32, 'x'));
    const another = await harness.guest();
    const inviterCode = (await harness.authed(inviter, meRoute)).json<{ inviteCode: string }>().inviteCode;
    const otherCode = (await harness.authed(another, meRoute)).json<{ inviteCode: string }>().inviteCode;

    const self = await harness.authed(inviter, { ...claimRoute, payload: { inviterCode } });
    expect(self.json()).toMatchObject({ error: { code: 'INELIGIBLE_REFERRAL' } });
    expect(self.statusCode).toBe(422);

    await harness.store.transaction(async tx => {
      await tx.update('accounts', inviter.accountId, { link_group_id: 'linked-group' });
      await tx.update('accounts', another.accountId, { link_group_id: 'linked-group' });
    });
    expect((await harness.authed(another, { ...claimRoute, payload: { inviterCode } })).statusCode).toBe(422);
    const claim = await harness.authed(invitee, { ...claimRoute, payload: { inviterCode } });
    expect(claim.statusCode).toBe(200);
    const restored = await harness.guest('invitee-stable'.padEnd(32, 'x'));
    expect(restored.accountId).toBe(invitee.accountId);
    const replay = await harness.authed(restored, { ...claimRoute, payload: { inviterCode } });
    expect(replay.json()).toEqual(claim.json());
    expect((await harness.authed(restored, { ...claimRoute, payload: { inviterCode: otherCode } })).statusCode).toBe(409);
    expect((await harness.authed(restored, meRoute)).json()).toMatchObject({
      rowId: expect.any(String), referralUnlocksDailyStorm: true, balances: { suncoins: 600 },
    });
    await harness.store.read(async reader => {
      expect(await reader.get('referrals', invitee.accountId)).toMatchObject({ inviter_id: inviter.accountId });
      const inviterRow = (await reader.get('accounts', inviter.accountId))?.row_id;
      const inviteeRow = (await reader.get('accounts', invitee.accountId))?.row_id;
      expect(inviterRow).toBeTruthy();
      expect(inviteeRow).toBe(inviterRow);
      expect(await reader.get('rows', inviterRow!)).toMatchObject({ kind: 'starter', capacity: 6 });
    });
  });

  it('defers the handle, filters obfuscation, and enforces case-insensitive uniqueness', async () => {
    const [one, two] = await Promise.all([harness.guest(), harness.guest()]);
    expect((await harness.authed(one, meRoute)).json()).toMatchObject({ handle: null });
    expect((await harness.authed(one, { ...handleRoute, payload: { handle: 'f_u_c_k' } })).statusCode).toBe(422);
    expect((await harness.authed(one, { ...handleRoute, payload: { handle: 'sh1t' } })).statusCode).toBe(422);
    expect((await harness.authed(one, { ...handleRoute, payload: { handle: 'two words' } })).statusCode).toBe(422);
    expect((await harness.authed(one, { ...handleRoute, payload: { handle: 'NightCanopy' } })).json())
      .toEqual({ handle: 'NightCanopy' });
    expect((await harness.authed(two, { ...handleRoute, payload: { handle: 'nightcanopy' } })).statusCode).toBe(409);
  });

  it('refuses a forged or expired token and refuses ejected accounts on both entry paths', async () => {
    const user = await harness.guest('ejected-device'.padEnd(32, 'x'));
    const token = user.token.replace(/\.[^.]+$/, suffix => '.' + (suffix[1] === 'A' ? 'B' : 'A') + suffix.slice(2));
    expect((await harness.authed({ ...user, token }, meRoute)).statusCode).toBe(401);
    expect((await harness.app.inject(meRoute)).statusCode).toBe(401);
    const original = harness.clock.now();
    harness.clock.advance(harness.deps.config.sessionTtlMs);
    expect((await harness.authed(user, meRoute)).statusCode).toBe(401);
    harness.clock.set(original);
    await harness.store.transaction(tx => tx.update('accounts', user.accountId, { ejected_at: original }));
    expect((await harness.authed(user, meRoute)).statusCode).toBe(403);
    expect((await harness.app.inject({ method: 'POST', url: '/v1/auth/guest', payload: { deviceKey: 'ejected-device'.padEnd(32, 'x') } })).statusCode)
      .toBe(403);
  });
});

it('reports health, CORS, rate limits and error envelopes with the injected server time', async () => {
  class BrokenStore extends MemoryStore {
    override async health(): Promise<void> { throw new Error('secret SQL detail'); }
  }
  const harness = await createHarness({ overrides: {
    store: new BrokenStore(),
    config: loadConfig({ NODE_ENV: 'test', CORS_ORIGIN: 'https://allowed.example', BODY_LIMIT_BYTES: '128' }),
    limiter: { allow(_ip, now) { return now !== 22; } },
  } });
  try {
    harness.clock.set(19);
    const health = await harness.app.inject({ url: '/health', headers: { origin: 'https://allowed.example' } });
    expect(health.statusCode).toBe(503);
    expect(health.headers['access-control-allow-origin']).toBe('https://allowed.example');
    expect(health.json()).toEqual({ error: { code: 'STORE_UNAVAILABLE', message: 'The data store is unavailable.' } });
    const missing = await harness.app.inject({ url: '/unknown', headers: { origin: 'https://not-allowed.example' } });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['access-control-allow-origin']).toBeUndefined();
    const oversized = await harness.app.inject({ method: 'POST', url: '/v1/auth/guest', payload: { deviceKey: 'x'.repeat(200) } });
    expect(oversized.statusCode).toBe(413);
    for (const response of [health, missing, oversized]) expect(response.headers['x-server-time-ms']).toBe('19');
    harness.clock.set(22);
    const limited = await harness.app.inject('/v1/moderation/contact');
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['x-server-time-ms']).toBe('22');
  } finally {
    await harness.close();
  }
});

it('adds the clock header to hijacked HTTP replies and WebSocket upgrades', async () => {
  const h = await createHarness();
  const app = buildApp(h.deps);
  app.get('/_clock_sse', (_request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream' });
    reply.raw.end('event: ready\n\n');
  });
  app.register(async scoped => {
    scoped.get('/_clock_ws', { websocket: true }, () => {});
  });
  try {
    await app.ready();
    const sse = await app.inject('/_clock_sse');
    expect(sse.headers['x-server-time-ms']).toBe(String(h.clock.now()));
    const headers: string[] = [];
    app.websocketServer.on('headers', (values: string[]) => headers.push(...values));
    const socket = await app.injectWS('/_clock_ws');
    socket.terminate();
    expect(headers).toContain('X-Server-Time-Ms: ' + h.clock.now());
  } finally {
    await app.close();
    await h.close();
  }
});

it('replays canonical idempotent responses, keeps scopes separate, and rejects changed inputs', async () => {
  const h = await createHarness({ store: 'pglite' });
  try {
    const { accountId } = await h.guest();
    const options = { accountId, scope: 'example', key: 'duplicate', nowMs: h.clock.now() };
    let count = 0;
    const execute = () => Promise.resolve({ status: 201, body: { count: ++count } });
    const first = await h.store.transaction(tx => withIdempotency(tx, { ...options, body: { b: 2, a: 1 } }, execute));
    const repeat = await h.store.transaction(tx => withIdempotency(tx, { ...options, body: { a: 1, b: 2 } }, execute));
    expect(repeat).toEqual(first);
    expect(count).toBe(1);
    await expect(h.store.transaction(tx => withIdempotency(tx, { ...options, body: { a: 5 } }, execute)))
      .rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    expect(count).toBe(1);
    const other = await h.store.transaction(tx => withIdempotency(tx, { ...options, scope: 'other', body: {} }, execute));
    expect(other.body).toEqual({ count: 2 });
  } finally {
    await h.close();
  }
}, 20_000);

it('dispatches committed outboxes, retries queue failures, and skips already published records', async () => {
  let attempts = 0;
  const h = await createHarness({ overrides: {
    queue: { async enqueue() { if (++attempts === 1) throw new Error('queue temporarily unavailable'); } },
  } });
  try {
    const job = await h.store.transaction(async tx => {
      await appendEvent(tx, h.clock, { topic: 'example', payload: {} });
      return appendJob(tx, h.deps, { topic: 'example', payload: {}, dedupeKey: 'once' });
    });
    await expect(dispatchJobOutbox(h.deps)).rejects.toThrow('queue temporarily unavailable');
    expect((await h.store.read(reader => reader.get('job_outbox', job!.id)))?.dispatched_at).toBeNull();
    await dispatchJobOutbox(h.deps);
    expect(attempts).toBe(1);
    h.clock.advance(1_000);
    await dispatchJobOutbox(h.deps);
    await dispatchJobOutbox(h.deps);
    expect(attempts).toBe(2);
    expect((await h.store.read(reader => reader.get('job_outbox', job!.id)))?.dispatched_at).toBe(h.clock.now());
    await notifyEventOutbox(h.deps);
    await notifyEventOutbox(h.deps);
    expect(h.notifications).toEqual([[null, 1]]);
    expect((await h.app.inject('/health')).json()).toEqual({ status: 'ok' });
  } finally {
    await h.close();
  }
});
