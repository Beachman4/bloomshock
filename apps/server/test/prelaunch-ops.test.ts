import { randomUUID } from 'node:crypto';
import { AUCTION, HATCH_PROB_TABLE_VERSION, legacyFromBalance } from '@bloomshock/engine';
import { Redis } from 'ioredis';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig, seasonDurationMs } from '../src/config.js';
import { RedisRateLimiter } from '../src/rate-limit.js';
import { collectDiscovery, recipeIds } from '../src/services/discoveries.js';
import { bootstrapSeasonOne, requireSeason, rollDueSeasons } from '../src/services/seasons.js';
import { createHarness, productionEnv } from './support.js';
import type { Store } from '../src/store/index.js';
import { PostgresStore } from '../src/store/index.js';
import { migrate } from '../src/store/migrate.js';
import { periodicJobs } from '../src/worker.js';

it.each(['memory', 'pglite'] as const)('anonymizes the account and revokes sessions, push and public access (%s)', async store => {
  const h = await createHarness({ store });
  try {
    const deviceKey = 'delete-account-device-key-fixture-001';
    const guest = await h.guest(deviceKey);
    const other = await h.guest();
    const accountId = guest.accountId;
    const deleteMe = (payload?: object) => h.authed(guest, { method: 'DELETE', url: '/v1/accounts/me', ...(payload ? { payload } : {}) });
    expect((await h.app.inject({ method: 'DELETE', url: '/v1/accounts/me' })).statusCode).toBe(401);
    expect((await deleteMe({ confirm: false })).statusCode).toBe(400);
    expect((await deleteMe({ confirm: 'true' })).statusCode).toBe(400);
    const now = h.clock.now();
    const original = (await h.store.read(tx => tx.get('accounts', accountId)))!;
    await h.store.transaction(async tx => {
      await tx.insert('guilds', { id: 'spring-guild', created_at: now });
      await tx.update('accounts', accountId, { handle: 'SpringFern', guild_id: 'spring-guild' });
      await tx.update('accounts', other.accountId, { guild_id: 'spring-guild' });
      await tx.insert('guild_members', { guild_id: 'spring-guild', account_id: accountId, joined_at: now, role: 'owner' });
      await tx.insert('guild_members', { guild_id: 'spring-guild', account_id: other.accountId, joined_at: now, role: 'member' });
      await tx.insert('push_devices', { id: 'device', account_id: accountId,
        platform: 'android', token: 'original-token', registered_at: now });
      await tx.insert('share_replays', { code: 'spring-share', account_id: accountId,
        kind: 'harvest', event_log: {}, created_at: now });
    });
    expect((await h.app.inject('/v1/public/replay/spring-share')).statusCode).toBe(200);
    for (const url of ['/v1/accounts/me', '/v1/account/delete']) {
      for (const payload of [undefined, {}, { confirm: 'true' }, { confirm: false }]) {
        const response = await h.authed(guest, { method: url.endsWith('/me') ? 'DELETE' : 'POST', url,
          ...(payload === undefined ? {} : { payload }) });
        expect(response.json()).toMatchObject({ error: { code: 'DELETION_NOT_CONFIRMED' } });
        expect(response.statusCode).toBe(400);
      }
    }
    const responses = await Promise.all([deleteMe({ confirm: true }), deleteMe({ confirm: true })]);
    expect(responses.map(response => response.statusCode).sort()).toEqual([200, 401]);
    expect(responses.find(response => response.statusCode === 200)?.json()).toEqual({
      deleted: true, accountId, deletedAtMs: now, purgeByMs: now + 30 * 86_400_000,
    });
    expect(await h.store.read(tx => tx.get('accounts', accountId))).toMatchObject({
      deleted_at: now, handle: null, device_key_hash: null, privacy_enabled: true, invite_code: expect.any(String),
    });
    expect((await h.store.read(tx => tx.get('accounts', accountId)))?.invite_code).not.toBe(original.invite_code);
    expect(await h.store.read(tx => tx.get('push_devices', 'device'))).toMatchObject({ revoked_at: now, token: expect.stringMatching(/^deleted:/) });
    expect(await h.store.read(tx => tx.find('guild_members', { guild_id: 'spring-guild', left_at: null })))
      .toMatchObject([{ account_id: other.accountId, role: 'owner' }]);
    expect((await h.app.inject('/v1/public/replay/spring-share')).statusCode).toBe(404);
    expect((await h.authed(guest, { method: 'GET', url: '/v1/me' })).statusCode).toBe(401);
    expect((await h.guest(deviceKey)).accountId).not.toBe(accountId);
  } finally { await h.close(); }
}, 30_000);

it('validates and durably records anonymous web deletion requests before accepting them', async () => {
  const h = await createHarness({ store: 'pglite' });
  try {
    const request = (payload: object, remoteAddress = '198.51.100.4') => h.app.inject({
      method: 'POST', url: '/v1/public/account-deletion-request', payload, remoteAddress,
    });
    for (const payload of [{ email: 'x@y', handle: 'x' }, { email: 'x@-example.test', accountId: 'x' },
      { email: 'x@example.test' }, { email: 'x@example.test', accountId: ' ', handle: '\t' }]) {
      expect((await request(payload, '203.0.113.4')).statusCode).toBe(400);
    }
    expect(await h.store.read(tx => tx.find('account_deletion_requests'))).toEqual([]);
    const first = await request({ email: ' Alice+store@example.test ', handle: ' Forest ', reason: ' Requested removal ' });
    expect(first.statusCode, first.body).toBe(202);
    expect(first.json()).toEqual({ requestId: expect.any(String), status: 'received', receivedAtMs: h.clock.now(), retentionWindowDays: 30 });
    expect(await h.store.read(tx => tx.get('account_deletion_requests', first.json().requestId))).toEqual({
      id: first.json().requestId, email: 'Alice+store@example.test', account_id: null, handle: 'Forest',
      reason: 'Requested removal', received_at: h.clock.now(), status: 'received', resolution: null,
      resolved_at: null, verified_at: null, overdue_alerted_at: null,
    });
    const unknown = await request({ email: 'user@example.test', accountId: 'unknown-id' });
    expect(unknown.statusCode).toBe(202);
    expect(unknown.json().requestId).not.toBe(first.json().requestId);
  } finally { await h.close(); }
}, 30_000);

it.each(['memory', 'pglite'] as const)('purges expired accounts and verified web requests on day 31 (%s)', async store => {
  const operatorSecret = 'deletion-operator-separate-secret';
  const config = loadConfig({ NODE_ENV: 'test', MODERATION_OPERATOR_SECRET: operatorSecret });
  const h = await createHarness({ store, overrides: { config } });
  try {
    const who = await h.guest();
    const account_id = who.accountId;
    const now = h.clock.now();
    const day = 86_400_000;
    await h.authed(who, { method: 'POST', url: '/v1/ftue/claim', payload: {} });
    await h.store.transaction(async tx => {
      const account = (await tx.get('accounts', account_id))!;
      const [plant] = await tx.find('plants', { account_id });
      collectDiscovery(tx, account, { ...plant!, strikes: ['rain', 'lightning'] }, now, 'accepted');
      await tx.insert('push_devices', { id: 'purge-device', account_id, token: 'purge-token', platform: 'android', registered_at: now });
      await tx.insert('share_replays', { code: 'purge-share', account_id, kind: 'shatter', event_log: { private: true }, created_at: now });
      await tx.insert('challenge_records', { code: 'purge-dare', account_id, created_at: now, appraisal: 100,
        preview: { kind: 'hold', artId: 'brinewick', bankSuncoins: 20, shatterPercent: 25, weather: 'rain' },
        committed_result: { outcome: 'shattered', netSuncoins: 5 } });
      await tx.insert('dare_tallies', { code: 'purge-dare', held_count: 1 });
      await tx.insert('dare_choices', { code: 'purge-dare', recipient_hash: 'recipient', choice: 'hold', created_at: now });
    });
    const submit = (email: string, accountId: string) => h.app.inject({ method: 'POST', url: '/v1/public/account-deletion-request',
      payload: { email, accountId, reason: 'test request' } });
    const { requestId } = (await submit('grower@example.test', account_id)).json();
    const other = (await submit('another@example.test', 'missing-account')).json().requestId;
    const queue = '/v1/moderation/account-deletion-requests';
    const headers = { 'x-moderation-authorization': operatorSecret };
    expect((await h.app.inject(queue)).statusCode).toBe(401);
    expect((await h.app.inject({ url: queue, headers })).json().requests).toHaveLength(2);
    expect((await h.app.inject({ method: 'POST', url: `${queue}/${requestId}/resolve`, headers,
      payload: { accountId: account_id } })).json()).toEqual({ status: 'verified' });
    expect((await h.authed(who, { method: 'GET', url: '/v1/me' })).statusCode).toBe(401);

    const job = periodicJobs.find(({ name }) => name === 'account-deletion-purge')!;
    h.clock.advance(29 * day);
    await job.run(h.deps);
    expect(await h.store.read(tx => tx.get('push_devices', 'purge-device'))).toBeDefined();
    h.clock.advance(2 * day);
    await job.run(h.deps);
    await job.run(h.deps);
    expect(await h.store.read(tx => tx.get('accounts', account_id))).toMatchObject({ purged_at: now + 31 * day,
      device_key_hash: null, handle: null, cohort_id: 'deleted', purge_overdue_alerted_at: now + 31 * day });
    expect(await h.store.read(tx => tx.get('account_deletion_requests', requestId))).toMatchObject({
      status: 'completed', resolution: 'purged', resolved_at: now + 31 * day, account_id: null, email: null, handle: null, reason: null,
    });
    expect(await h.store.read(tx => tx.get('account_deletion_requests', other))).toMatchObject({ status: 'received',
      overdue_alerted_at: now + 31 * day });
    expect(await h.store.read(tx => tx.find('job_outbox', { topic: 'account-deletion.purge-overdue' }))).toHaveLength(1);
    expect(await h.store.read(tx => tx.find('job_outbox', { topic: 'account-deletion.verification-overdue' }))).toHaveLength(1);
    expect(await h.store.read(tx => tx.get('push_devices', 'purge-device'))).toBeUndefined();
    expect(await h.store.read(tx => tx.get('share_replays', 'purge-share'))).toBeUndefined();
    expect(await h.store.read(tx => tx.get('challenge_records', 'purge-dare'))).toBeUndefined();
    expect(await h.store.read(tx => tx.find('telemetry_events', { account_id }))).toEqual([]);
    expect(await h.store.read(tx => tx.find('seed_inventory', { account_id }))).toEqual([]);
    expect(await h.store.read(tx => tx.find('plants', { account_id }))).toEqual([]);
    expect(await h.store.read(tx => tx.get('recipe_counters', recipeIds[0]!))).toMatchObject({ last_serial: 1 });
    expect(await h.store.read(tx => tx.find('recipe_discoveries'))).toEqual([]);
    expect(await h.store.read(tx => tx.find('retired_recipe_serials'))).toEqual([{ recipe_id: recipeIds[0], serial: 1 }]);
    const next = await h.guest();
    await h.store.transaction(async tx => {
      const account = (await tx.get('accounts', next.accountId))!;
      const [plant] = await tx.find('plants', { account_id: next.accountId });
      collectDiscovery(tx, account, { ...plant!, strikes: ['rain', 'lightning'] }, h.clock.now(), 'accepted');
    });
    expect(await h.store.read(tx => tx.find('recipe_discoveries'))).toMatchObject([{ account_id: next.accountId, serial: 2 }]);
  } finally { await h.close(); }
}, 30_000);

it('syncs cosmetics across sessions and respects public profile visibility', async () => {
  const h = await createHarness({ store: 'pglite' });
  try {
    const deviceKey = 'profile-cosmetics-sync-device-fixture';
    const who = await h.guest(deviceKey);
    const post = (url: string, payload: object) => h.authed(who, { method: 'POST', url, payload });
    await post('/v1/profile/handle', { handle: 'PetGardener' });
    const set = (payload: object) => post('/v1/profile/cosmetics', payload);
    const selected = { activeWing: 'astral_vault', perchedPetId: 'pet_fixture' };
    expect((await set(selected)).statusCode).toBe(422);
    await h.store.transaction(tx => tx.insert('pets', { account_id: who.accountId, pet_id: selected.perchedPetId,
      rarity: 'common', copies: 1, acquired_at: h.clock.now() }));
    expect((await set(selected)).json()).toEqual(selected);
    const restored = await h.guest(deviceKey);
    expect((await h.authed(restored, { method: 'GET', url: '/v1/me' })).json()).toMatchObject(selected);
    expect((await h.app.inject('/v1/public/profile/PetGardener')).json()).toMatchObject(selected);
    expect((await h.app.inject('/v1/public/dome/PetGardener')).json()).toMatchObject(selected);
    expect((await set({ perchedPetId: null })).json()).toEqual({ ...selected, perchedPetId: null });
    await post('/v1/moderation/privacy', { enabled: true });
    expect((await h.app.inject('/v1/public/dome/PetGardener')).statusCode).toBe(404);
  } finally { await h.close(); }
}, 30_000);

it('rejects AdMob samples, literal placeholders and malformed ad unit IDs in production', () => {
  const units = JSON.parse(productionEnv.ADMOB_AD_UNIT_MAP);
  for (const invalid of ['ca-app-pub-3940256099942544/5224354917', 'placeholder', 'YOUR_AD_UNIT_ID',
    'ca-app-pub-0000000000000000/1234567890', 'ca-app-pub-9876543210123456~1234567890']) {
    const ADMOB_AD_UNIT_MAP = JSON.stringify({ ...units, harvest_bonus: [units.harvest_bonus, invalid] });
    expect(() => loadConfig({ ...productionEnv, ADMOB_AD_UNIT_MAP })).toThrow('ADMOB_AD_UNIT_MAP');
    expect(loadConfig({ NODE_ENV: 'test', ADMOB_AD_UNIT_MAP }).admobAdUnitMap?.get('harvest_bonus')).toHaveLength(2);
  }
  expect(loadConfig(productionEnv).admobAdUnitMap?.get('harvest_bonus')).toEqual(['1111222233']);
});

it('limits guest issuance and public deletion independently per IP with clean rollover in memory', async () => {
  const config = loadConfig({ NODE_ENV: 'test', GUEST_ISSUANCE_REQUESTS_PER_MINUTE: '2',
    ACCOUNT_DELETION_REQUESTS_PER_MINUTE: '1', REQUESTS_PER_MINUTE: '30' });
  const h = await createHarness({ overrides: { config } });
  try {
    const guest = (remoteAddress: string) => h.app.inject({ method: 'POST', url: '/v1/auth/guest', payload: {}, remoteAddress,
      headers: { 'x-forwarded-for': randomUUID() } });
    const request = (remoteAddress: string) => h.app.inject({ method: 'POST', url: '/v1/public/account-deletion-request',
      payload: { email: 'user@example.test', handle: 'a' }, remoteAddress });
    const ip = '198.51.100.2';
    expect((await guest(ip)).statusCode).toBe(200);
    expect((await guest(ip)).statusCode).toBe(200);
    expect((await guest(ip)).statusCode).toBe(429);
    expect((await guest('198.51.100.9')).statusCode).toBe(200);
    expect((await request(ip)).statusCode).toBe(202);
    expect((await request(ip)).statusCode).toBe(429);
    expect((await h.app.inject({ url: '/v1/moderation/contact', remoteAddress: ip })).statusCode).toBe(200);
    h.clock.advance(60_000);
    expect((await guest(ip)).statusCode).toBe(200);
    expect((await request(ip)).statusCode).toBe(202);
  } finally { await h.close(); }
});

it('fails configured API rate limits closed when the shared limiter is unavailable', async () => {
  const h = await createHarness({ overrides: { limiter: { allow: vi.fn().mockRejectedValue(new Error('offline')) } } });
  try {
    expect((await h.app.inject('/health')).statusCode).toBe(200);
    const guest = await h.app.inject({ method: 'POST', url: '/v1/auth/guest' });
    expect(guest.statusCode).toBe(503);
    expect(guest.json()).toMatchObject({ error: { code: 'RATE_LIMIT_UNAVAILABLE' } });
    expect(await h.store.read(tx => tx.find('accounts'))).toEqual([]);
  } finally { await h.close(); }
});

const redisUrl = process.env.TEST_REDIS_URL;
it.skipIf(!redisUrl)('shares Redis-backed API and guest buckets across app replicas and expires them', async () => {
  const config = loadConfig({ NODE_ENV: 'test', REDIS_URL: redisUrl!, GUEST_ISSUANCE_REQUESTS_PER_MINUTE: '2', REQUESTS_PER_MINUTE: '4' });
  const h = await createHarness({ overrides: { config } });
  const replica = buildApp(h.deps);
  const redis = new Redis(redisUrl!);
  const ip = '2001:db8:' + randomUUID().split('-').slice(1, 4).join(':') + '::1';
  const key = 'test-expiry:' + randomUUID();
  try {
    const guest = (app: typeof h.app) => app.inject({ method: 'POST', url: '/v1/auth/guest', remoteAddress: ip });
    const issued = await Promise.all([guest(h.app), guest(replica), guest(replica)]);
    expect(issued.map(result => result.statusCode).sort()).toEqual([200, 200, 429]);
    expect((await h.app.inject({ url: '/v1/moderation/contact', remoteAddress: ip })).statusCode).toBe(200);
    expect((await replica.inject({ url: '/v1/moderation/contact', remoteAddress: ip })).statusCode).toBe(429);
    const limiter = new RedisRateLimiter(redis);
    expect(await limiter.allow(key, 0, 1, 100)).toBe(true);
    expect(await limiter.allow(key, 0, 1, 100)).toBe(false);
    expect(await redis.pttl('bloomshock:rate:' + key)).toBeGreaterThan(0);
    await expect.poll(() => redis.pttl('bloomshock:rate:' + key)).toBe(-2);
    expect(await limiter.allow(key, 0, 1, 100)).toBe(true);
  } finally {
    await replica.close();
    await h.close();
    await redis.del('bloomshock:rate:public-ip:' + ip, 'bloomshock:rate:guest:' + ip, 'bloomshock:rate:' + key);
    redis.disconnect();
  }
});

it('trusts only an allowlisted proxy peer for gacha region headers and applies the configured launch region', async () => {
  const config = loadConfig({ NODE_ENV: 'test', TRUST_PROXY: '1', GACHA_TRUSTED_PROXY_IPS: '192.0.2.17',
    GACHA_COUNTRY_HEADER: 'x-market-country', GACHA_ALLOWED_REGIONS: 'US,CA', GACHA_LAUNCH_REGION: 'ca' });
  expect(() => loadConfig({ GACHA_TRUSTED_PROXY_IPS: '192.0.2.17' })).toThrow('GACHA_TRUSTED_PROXY_IPS');
  expect(() => loadConfig({ GACHA_LAUNCH_REGION: 'Canada' })).toThrow('GACHA_LAUNCH_REGION');
  const h = await createHarness({ overrides: { config } });
  try {
    const guest = await h.guest();
    const disclosures = (remoteAddress: string, value?: string) => h.authed(guest, {
      method: 'GET', url: '/v1/gacha/disclosures', remoteAddress,
      headers: { 'x-forwarded-for': '192.0.2.17', ...(value ? { 'x-market-country': value } : {}) },
    });
    expect((await disclosures('198.51.100.2', 'GB')).statusCode).toBe(200);
    expect((await disclosures('192.0.2.17')).statusCode).toBe(200);
    expect((await disclosures('192.0.2.17', 'us')).statusCode).toBe(200);
    expect((await disclosures('192.0.2.17', 'GB')).statusCode).toBe(403);
    expect((await disclosures('192.0.2.17', 'US, CA')).statusCode).toBe(403);
    const pull = await h.authed(guest, {
      method: 'POST', url: '/v1/gacha/pull', remoteAddress: '192.0.2.17',
      headers: { 'x-market-country': 'GB', 'idempotency-key': 'denied-region' },
      payload: { target: 'pet_m_01', count: 1, probTableVersion: HATCH_PROB_TABLE_VERSION, rosterVersion: 'launch' },
    });
    expect(pull.json()).toMatchObject({ error: { code: 'HATCH_REGION_UNAVAILABLE' } });
    expect(await h.store.read(tx => tx.find('hatch_receipts'))).toEqual([]);
  } finally { await h.close(); }
});

it('denies gacha when a launch allowlist is configured without any trusted region signal', async () => {
  const config = loadConfig({ NODE_ENV: 'test', GACHA_ALLOWED_REGIONS: 'US' });
  const h = await createHarness({ overrides: { config } });
  try {
    const guest = await h.guest();
    const response = await h.authed(guest, {
      method: 'GET', url: '/v1/gacha/disclosures', headers: { 'cf-ipcountry': 'US' },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'HATCH_REGION_UNAVAILABLE' } });
  } finally { await h.close(); }
});

it.each(['memory', 'pglite'] as const)('settles seasonal standings and wallet rewards once across concurrent rollovers (%s)', async store => {
  const h = await createHarness({ store });
  try {
    const start = h.clock.now();
    const season = await bootstrapSeasonOne(h.store, start);
    const a = await h.guest(), b = await h.guest(), c = await h.guest();
    const seasonId = season.id;
    await h.grant(a, 10_000);
    await h.store.transaction(async tx => {
      for (const [account, score] of [[a, 14], [b, 14], [c, 9]] as const) {
        await tx.insert('championship_seasons', { season_id: seasonId, account_id: account.accountId, score });
      }
      await tx.insert('guilds', { id: 'guild', created_at: start });
      await tx.insert('guild_members', { guild_id: 'guild', account_id: a.accountId, role: 'member', joined_at: start });
      await tx.insert('guild_cup_seasons', { season_id: seasonId, guild_id: 'guild', total: 200 });
      await tx.insert('seed_inventory', { id: 'bought', account_id: a.accountId, species_id: 'sp_rare_01', rarity: 'rare',
        kind: 'flora', buy_price: 100, source: 'test', acquired_at: start, purchased_entitlement: true });
      await tx.insert('seed_inventory', { id: 'ordinary', account_id: a.accountId, species_id: 'sp_rare_01', rarity: 'rare',
        kind: 'flora', buy_price: 100, source: 'test', acquired_at: start });
      await tx.update('wallets', a.accountId, { dewdrops_purchased: 99 });
    });
    await rollDueSeasons(h.deps);
    expect(await h.store.read(tx => tx.find('seasons'))).toHaveLength(1);
    h.clock.set(season.resets_at);
    await Promise.all([rollDueSeasons(h.deps), rollDueSeasons(h.deps), rollDueSeasons(h.deps)]);
    expect(await h.store.read(tx => requireSeason(tx, h.clock.now()))).toMatchObject({
      id: 'season-2', rules: 'S2', starts_at: season.resets_at, resets_at: start + 2 * seasonDurationMs,
    });
    expect((await h.store.read(tx => tx.find('seasons'))).map(row => row.settled_at)).toEqual([season.resets_at, null]);
    expect((await h.store.read(tx => tx.find('championship_seasons'))).map(row => row.final_rank)).toEqual([1, 1, 3]);
    expect(await h.store.read(tx => tx.get('guild_cup_seasons', { season_id: seasonId, guild_id: 'guild' })))
      .toMatchObject({ final_rank: 1, final_member_count: AUCTION.guild.minPlayers });
    const dispute = await h.store.read(tx => tx.get('auction_dispute_balances', { season_id: seasonId, account_id: a.accountId }));
    expect(dispute?.original_balance).toBeGreaterThan(10_050);
    expect(await h.store.read(tx => tx.get('wallets', a.accountId))).toMatchObject({
      suncoins: 0, legacy: legacyFromBalance(dispute!.original_balance), dewdrops_purchased: 99,
    });
    expect(await h.store.read(tx => tx.get('seed_inventory', 'bought'))).toMatchObject({ revoked_at: null });
    expect(await h.store.read(tx => tx.get('seed_inventory', 'ordinary'))).toMatchObject({ revoked_at: season.resets_at });
    h.clock.set(start + 3 * seasonDurationMs);
    await rollDueSeasons(h.deps);
    expect(await h.store.read(tx => requireSeason(tx, h.clock.now()))).toMatchObject({ id: 'season-4', rules: 'S1' });
    expect(await h.store.read(tx => tx.get('wallets', a.accountId))).toMatchObject({ legacy: dispute!.credited_legacy });
  } finally { await h.close(); }
}, 30_000);

it('rolls back season rewards and the successor when settlement fails, then retries cleanly', async () => {
  const h = await createHarness();
  try {
    const season = await bootstrapSeasonOne(h.store, h.clock.now());
    const who = await h.guest();
    await h.grant(who, 8_000);
    const wallet = () => h.store.read(tx => tx.get('wallets', who.accountId));
    const before = await wallet();
    const failure = new Error('simulated write failure');
    const store: Store = {
      kind: h.store.kind, read: h.store.read.bind(h.store), health: h.store.health.bind(h.store),
      transaction: operation => h.store.transaction(async tx => {
        const result = await operation(tx);
        if ((await tx.get('seasons', season.id))?.settled_at !== null) throw failure;
        return result;
      }),
    };
    h.clock.set(season.resets_at);
    await expect(rollDueSeasons({ ...h.deps, store })).rejects.toBe(failure);
    expect(await wallet()).toEqual(before);
    expect(await h.store.read(tx => tx.find('seasons'))).toEqual([season]);
    expect(await h.store.read(tx => tx.find('auction_dispute_balances'))).toEqual([]);
    await rollDueSeasons(h.deps);
    expect(await wallet()).toMatchObject({ suncoins: 0, legacy: expect.any(Number) });
    expect(await h.store.read(tx => tx.find('seasons'))).toHaveLength(2);
  } finally { await h.close(); }
});

const postgresUrl = process.env.TEST_DATABASE_URL;
it.skipIf(!postgresUrl)('rolls over once when separate PostgreSQL connections compete for the same season', async () => {
  const admin = new pg.Pool({ connectionString: postgresUrl! });
  const schema = 'bloomshock_rollover_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({ connectionString: postgresUrl!, options: '-c search_path=' + schema });
  try {
    await admin.query('CREATE SCHEMA "' + schema + '"');
    await migrate(pool);
    const store = new PostgresStore(pool);
    const h = await createHarness({ overrides: { store } });
    try {
      const season = await bootstrapSeasonOne(store, h.clock.now());
      const who = await h.guest();
      await h.grant(who, 12_000);
      h.clock.set(season.resets_at);
      await Promise.all(Array.from({ length: 4 }, () => rollDueSeasons(h.deps)));
      expect(await store.read(tx => tx.find('seasons'))).toHaveLength(2);
      expect(await store.read(tx => tx.find('auction_dispute_balances'))).toHaveLength(1);
      const credits = await store.read(tx => tx.find('audit_ledger', { account_id: who.accountId, currency: 'legacy' }));
      expect(credits).toHaveLength(1);
      expect(await store.read(tx => tx.get('wallets', who.accountId))).toMatchObject({ suncoins: 0, legacy: credits[0]!.delta });
    } finally { await h.close(); }
  } finally {
    await pool.end();
    try { await admin.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE'); }
    finally { await admin.end(); }
  }
}, 30_000);
