import { randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { BELL_JAR, dailyStormDecisionScore, resolveStorm } from '@bloomshock/engine';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { collectDiscovery, recipeIds } from '../src/services/discoveries.js';
import { loadConfig } from '../src/config.js';
import { loadBoard, persistStorm } from '../src/services/plants.js';
import { currentShopEpoch, getShop, resolveStockHourV1, shopEpochMs, shopJobs } from '../src/services/shop.js';
import { weatherEpochId, weatherEpochMs } from '../src/services/weather.js';
import { receiveRevenueCat } from '../src/services/webhooks.js';
import { MemoryStore, PostgresStore } from '../src/store/index.js';
import type { Store } from '../src/store/index.js';
import { migrate } from '../src/store/migrate.js';
import { addFruit, testDay } from './raid-fixture.js';
import { createHarness, TestClock } from './support.js';
import type { Guest } from './support.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;

async function raceFinders(store: Store) {
  const counters = await store.read(tx => tx.find('recipe_counters'));
  expect(counters.map(c => c.recipe_id).sort()).toEqual([...recipeIds].sort());
  expect(new Set(recipeIds).size).toBe(40);
  await Promise.all(Array.from({ length: 50 }, (_, i) => store.transaction(async tx => {
    const id = 'finder-' + i;
    const account = await tx.insert('accounts', { id, invite_code: id, created_at: 1 });
    await tx.insert('beds', { id, account_id: id, number: 1 });
    const plant = await tx.insert('plants', { id, account_id: id, bed_id: id, species_id: 'sp_common_05',
      kind: 'flora', rarity: 'common', planted_at: 1, ready_at: 1, weight_grams: 1000, base_value: 100,
      strikes: ['rain', 'lightning'], checks_used: 2 });
    const next = { ...plant, strikes: ['rain', 'lightning', 'blood_moon'] as const };
    // The same two locks are requested in opposite arrival orders, with repeats.
    for (const row of i % 2 ? [plant, next, plant] : [next, plant, next]) collectDiscovery(tx, account, row, 10, 'accepted');
  })));
  const rows = await store.read(tx => tx.find('recipe_discoveries'));
  expect(rows).toHaveLength(100);
  for (const id of new Set(rows.map(row => row.recipe_id))) {
    const winners = rows.filter(row => row.recipe_id === id);
    expect(new Set(winners.map(r => r.account_id)).size).toBe(50);
    expect(winners.map(r => r.serial).sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
  }
}

it('allocates serials 1 through 50 once per account and recipe', () => raceFinders(new MemoryStore()));

const connectionString = process.env.TEST_DATABASE_URL;
it.skipIf(!connectionString)('locks recipes in order across 50 PostgreSQL finders with no deadlock retries', async () => {
  const schema = 'finders_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, max: 50, options: '-c search_path=' + schema });
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    await migrate(pool);
    await raceFinders(new PostgresStore(pool, 0));
  } finally {
    await pool.end();
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); } finally { await admin.end(); }
  }
}, 30_000);

async function strike(h: Harness, guest: Guest, failed: boolean, shell = false) {
  return h.store.transaction(async tx => {
    const account = (await tx.get('accounts', guest.accountId, { forUpdate: true }))!;
    const [plant] = await tx.find('plants', { account_id: guest.accountId });
    await tx.update('plants', plant!.id, { strikes: ['rain', 'lightning'], checks_used: 2, glass_shell: shell });
    const { board, plants } = await loadBoard(tx, account.id);
    const nowMs = h.clock.now();
    const result = resolveStorm(board, { weather: 'frost', wind: 'N' }, { nowMs, decideShatter: () => failed });
    await persistStorm(tx, h.deps, account, plants, result, nowMs);
    return plant!.id;
  });
}

async function ad(h: Harness, who: Guest, placement: string, plantId?: string) {
  const start = await h.authed(who, { method: 'POST', url: '/v1/ads/start', payload: { placement, plantId } });
  expect(start.statusCode, start.body).toBe(200);
  const { attempt_id, ssv_custom_data } = start.json();
  await h.authed(who, { method: 'POST', url: '/v1/ads/client-complete', payload: { attempt_id } });
  const granted = await h.app.inject({ method: 'POST', url: '/v1/webhooks/admob-ssv',
    payload: { custom_data: ssv_custom_data, transaction_id: attempt_id } });
  expect(granted.json().status, granted.body).toBe('granted');
  return granted.json().reward_payload.actual;
}

describe.each(['memory', 'pglite'] as const)('Wave 2A on %s', store => {
  it('isolates a verified tester on the same device and preserves production #0001', async () => {
    const marker = 'internal-tester-build-marker-fixture-01';
    const config = loadConfig({ NODE_ENV: 'test', TESTER_BUILD_TOKEN: marker });
    const h = await createHarness({ store, overrides: { config } });
    try {
      const deviceKey = 'shared-test-and-release-installation-fixture';
      const issue = (token: string) => h.app.inject({ method: 'POST', url: '/v1/auth/guest',
        headers: { 'x-bloomshock-tester-build': token }, payload: { deviceKey } });
      expect((await issue('unverified')).statusCode).toBe(403);
      const tester = (await issue(marker)).json<Guest & { internalTest: boolean }>();
      expect(tester.internalTest).toBe(true);
      const production = await h.guest(deviceKey);
      expect(production.accountId).not.toBe(tester.accountId);
      expect((await issue(marker)).json().accountId).toBe(tester.accountId);
      const id = weatherEpochId(h.clock.now());
      await h.store.transaction(tx => tx.insert('weather_epochs', { id, starts_at: id * weatherEpochMs,
        epoch_seed: 'f'.repeat(64), weather: 'lightning', wind: 'N' }));
      for (const player of [tester, production]) {
        const sync = await h.authed(player, { method: 'GET', url: '/v1/sync/delta' });
        expect(sync.statusCode, sync.body).toBe(200);
        expect(await h.store.read(tx => tx.find('plants', { account_id: player.accountId })))
          .toMatchObject([{ strikes: ['rain', 'lightning'] }]);
      }
      expect(await h.store.read(tx => tx.find('recipe_discoveries'))).toMatchObject([
        { account_id: production.accountId, recipe_id: recipeIds[0], serial: 1 },
      ]);
    } finally { await h.close(); }
  }, 30_000);

  it('keeps #0001 for ordinary play and flushes catch-up discoveries in the same sync', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const first = await addFruit(h.deps, who, { species_id: 'brinewick', rarity: 'common', provenance: 'first_front',
        bound: true, no_fracture_drop: true, strikes: ['rain', 'lightning'], checks_used: 2 });
      await h.store.transaction(async tx => {
        const account = (await tx.get('accounts', who.accountId))!;
        collectDiscovery(tx, account, first, h.clock.now(), 'accepted');
        const [starter] = await tx.find('plants', { account_id: who.accountId, provenance: 'ordinary' });
        const matched = { ...starter!, strikes: first.strikes };
        collectDiscovery(tx, { ...account, internal_test: true }, matched, h.clock.now(), 'accepted');
        collectDiscovery(tx, account, { ...matched, species_id: 'ftue_brinewick' }, h.clock.now(), 'accepted');
        const id = weatherEpochId(h.clock.now());
        await tx.insert('weather_epochs', { id, starts_at: id * weatherEpochMs, epoch_seed: 'f'.repeat(64),
          weather: 'lightning', wind: 'N' });
      });
      const book = () => h.authed(who, { method: 'GET', url: '/v1/almanac' });
      expect((await book()).json()).toMatchObject({ foundingDiscovery: true, discoveries: [], hints: [{ remainingStrikes: 1 }] });
      expect((await book()).body).not.toContain(recipeIds[0]);
      const sync = await h.authed(who, { method: 'GET', url: '/v1/sync/delta' });
      expect(sync.json().events, sync.body).toContainEqual(expect.objectContaining({ topic: 'garden.discovery',
        payload: expect.objectContaining({ label: '#0001' }) }));
      expect((await book()).json().discoveries).toMatchObject([{ serial: 1, family: 'Signature' }]);
    } finally { await h.close(); }
  }, 30_000);

  it('excludes Glasswort, grants one replacement on real loss and reveals the next restock only after verification', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const plantId = await strike(h, who, true, true);
      expect(await h.store.read(tx => tx.find('challenge_records'))).toEqual([]);
      expect(await h.store.read(tx => tx.find('recipe_discoveries'))).toEqual([]);
      const start = () => h.authed(who, { method: 'POST', url: '/v1/ads/start', payload: { placement: 'shatter_seed', plantId } });
      expect((await start()).statusCode).toBe(409);
      await strike(h, who, true);
      expect(await h.store.read(tx => tx.find('recipe_discoveries'))).toHaveLength(1);
      expect(await h.store.read(tx => tx.find('challenge_records'))).toMatchObject([{ committed_result: { outcome: 'shattered' } }]);
      const replacement = await ad(h, who, 'shatter_seed', plantId);
      expect(await h.store.read(tx => tx.get('seed_inventory', replacement.seed_id))).toMatchObject({
        account_id: who.accountId, species_id: 'sp_common_01', bound: true, no_fracture_drop: true });
      expect((await start()).statusCode).toBe(429);
      const { stock } = await ad(h, who, 'restock_peek');
      h.clock.advance(shopEpochMs);
      expect(await getShop(h.deps)).toEqual(stock);
    } finally { await h.close(); }
  });

  it('keeps preview and SVG spoiler-free, commits once, and reports both choices to the sender', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      await strike(h, who, false);
      const [record] = await h.store.read(tx => tx.find('challenge_records'));
      const code = record!.code;
      const url = '/v1/public/dare/' + code;
      const preview = await h.app.inject(url);
      expect(preview.json()).toMatchObject({ plantName: 'Brinewick', shatterPercent: 25, appraisal: expect.any(Number) });
      const svg = await h.app.inject('/v1/public/og/dare/' + code + '.svg');
      expect(svg.headers['content-type']).toContain('image/svg+xml');
      expect(svg.body).toContain('25% shatter risk');
      expect(svg.body).toContain('Value ');
      const png = await h.app.inject('/v1/public/og/dare/' + code + '.png');
      expect(png.headers['content-type']).toBe('image/png');
      const image = png.rawPayload;
      expect(image.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([1200, 630]);
      expect(image.toString('ascii', 37, 41)).toBe('IDAT');
      expect(inflateSync(image.subarray(41, 41 + image.readUInt32BE(33))).length).toBe(630 * (3 * 1200 + 1));
      for (const response of [preview, svg]) {
        expect(response.body).not.toMatch(/outcome|weightGrams|weight_grams|accepted|shattered|netSuncoins/i);
        expect(response.body).not.toContain(who.accountId);
      }
      const post = (choice: string, anonWebId: string) => h.app.inject({ method: 'POST', url, payload: { choice, anonWebId } });
      const played = await Promise.all([post('hold', 'a'), post('hold', 'a'), post('harvest', 'b')]);
      for (const response of played) expect(response.json()).toMatchObject(record!.committed_result);
      expect((await post('harvest', 'a')).statusCode).toBe(409);
      const sender = await h.authed(who, { method: 'GET', url: '/v1/garden/dares' });
      expect(sender.json().dares).toMatchObject([{ code, heldCount: 1, cashedCount: 1, survivedCount: 1 }]);
      expect(await h.store.read(tx => tx.get('challenge_records', code))).toEqual(record);
      await h.store.transaction(tx => tx.update('accounts', who.accountId, { privacy_enabled: true }));
      expect((await h.app.inject(url)).statusCode).toBe(404);
      expect((await h.app.inject('/v1/public/og/dare/' + code + '.png')).statusCode).toBe(404);
    } finally { await h.close(); }
  });

  it.each([false, true])('redeems a transferred selector atomically and reverses its benefits on refund, duplicate=%s', async duplicate => {
    const h = await createHarness({ store });
    try {
      const from = await h.guest(), to = await h.guest();
      const now = h.clock.now();
      const purchase = { id: 'purchase', type: 'NON_RENEWING_PURCHASE', store: 'APP_STORE', environment: 'PRODUCTION',
        app_user_id: from.accountId, product_id: 'bs_starter_099', transaction_id: 'order', purchased_at_ms: now, event_timestamp_ms: now } as const;
      await receiveRevenueCat(h.deps, purchase, {});
      const [token] = await h.store.read(tx => tx.find('item_inventory', { item_id: 'epic_selector' }));
      const redeem = (who: Guest, speciesId = 'sp_epic_12') => h.authed(who, {
        method: 'POST', url: '/v1/commerce/epic-selector/redeem', payload: { inventoryId: token!.id, speciesId } });
      await receiveRevenueCat(h.deps, { id: 'transfer', type: 'TRANSFER', transferred_from: [from.accountId],
        transferred_to: [to.accountId], event_timestamp_ms: now + 1 }, {});
      expect((await redeem(from)).statusCode).toBe(409);
      expect((await redeem(to, 'sp_epic_13')).statusCode).toBe(400);
      if (duplicate) await h.store.transaction(tx => tx.insert('seed_inventory', {
        id: 'dupe', account_id: to.accountId, species_id: 'sp_epic_12', rarity: 'epic', kind: 'flora', acquired_at: now, source: 'live' }));
      const results = await Promise.all([redeem(to), redeem(to)]);
      expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
      const result = results.find(r => r.statusCode === 200)!.json();
      expect(result.duplicateDust).toBe(duplicate ? 100 : 0);
      const wallet = (who: Guest) => h.store.read(tx => tx.get('wallets', who.accountId));
      expect((await wallet(to))!.dust).toBe(result.duplicateDust);
      await receiveRevenueCat(h.deps, { id: 'transferBack', type: 'TRANSFER', transferred_from: [to.accountId],
        transferred_to: [from.accountId], event_timestamp_ms: now + 2 }, {});
      expect((await wallet(from))!.dust).toBe(result.duplicateDust);
      if (!duplicate) expect(await h.store.read(tx => tx.get('seed_inventory', result.seedId))).toMatchObject({
        account_id: from.accountId, purchased_entitlement: true, purchase_id: token!.purchase_id, revoked_at: null });
      await receiveRevenueCat(h.deps, { ...purchase, id: 'refund', type: 'REFUND', event_timestamp_ms: now + 3 }, {});
      expect((await wallet(from))!.dust).toBe(0);
      if (!duplicate) expect((await h.store.read(tx => tx.get('seed_inventory', result.seedId)))!.revoked_at).toBe(now);
      expect((await redeem(from)).statusCode).toBe(409);
    } finally { await h.close(); }
  });
});

it('schedules only explicitly eligible Bell Jar bonus slots across 24 full hours', async () => {
  const h = await createHarness();
  try {
    const first = Math.floor(h.clock.now() / 3_600_000);
    const expected = [];
    const job = shopJobs.find(job => job.name === 'bell-jar')!;
    for (let hour = first; hour < first + 24; hour++) {
      for (const slots of resolveStockHourV1(h.deps.config.serverSecret, hour)) {
        const bonus = slots.at(-1)!;
        h.clock.set(bonus.shop_epoch_id * shopEpochMs + 6_000);
        expect(currentShopEpoch(h.clock.now())).toBe(bonus.shop_epoch_id);
        if (BELL_JAR.eligibleRarities.some(rarity => rarity === bonus.rarity)) expected.push(bonus.shop_epoch_id);
        await job.run(h.deps);
      }
    }
    expect(expected.length).toBeGreaterThan(0);
    expect((await h.store.read(tx => tx.find('bell_jar_sweeps'))).map(row => row.epoch_id)).toEqual(expected);
  } finally { await h.close(); }
});

it('excludes Rare and Epic bonus slots from both catch-up reservations and sweeps', async () => {
  const h = await createHarness();
  try {
    const who = await h.guest();
    let hour = Math.ceil(h.clock.now() / 3_600_000);
    for (const rarity of ['rare', 'epic'] as const) {
      let slots;
      for (let i = 0; i < 100 && !slots; i++) {
        slots = resolveStockHourV1(h.deps.config.serverSecret, hour++)
          .find(rows => rows.at(-1)?.rarity === 'mythic');
      }
      const id = slots!.at(-1)!.shop_epoch_id;
      const starts_at = id * shopEpochMs;
      h.clock.set(starts_at + 6_000);
      await h.store.transaction(async tx => {
        await tx.update('accounts', who.accountId, { created_at: starts_at });
        await tx.insert('shop_epochs', { id, starts_at, expires_at: starts_at + shopEpochMs });
        for (const slot of slots!) await tx.insert('shop_slots', slot === slots!.at(-1) ? { ...slot, rarity } : slot);
      });
      await shopJobs.find(job => job.name === 'bell-jar')!.run(h.deps);
      expect((await h.authed(who, { method: 'GET', url: '/v1/belljar' })).json().reservations).toEqual([]);
      expect(await h.store.read(tx => tx.find('bell_jar_sweeps'))).toEqual([]);
    }
  } finally { await h.close(); }
});

it('blocks a completed Ghost Dare while another ranked run crosses midnight', async () => {
  const midnight = 21_000 * testDay;
  const h = await createHarness({ clock: new TestClock(midnight - 300_000) });
  try {
    const a = await h.guest(), b = await h.guest();
    const post = (who: Guest, path: string, payload = {}) =>
      h.authed(who, { method: 'POST', url: '/v1/daily-storm/' + path, payload });
    for (const who of [a, b]) {
      await h.authed(who, { method: 'POST', url: '/v1/ftue/claim', payload: {} });
      await h.store.transaction(async tx => {
        await tx.update('accounts', who.accountId, { handle: who === a ? 'GhostOne' : 'GhostTwo' });
        await tx.update('first_front', who.accountId, { completed_at: h.clock.now() });
      });
    }
    const { attemptId } = (await post(a, 'reveal')).json();
    await post(a, 'placement', { attemptId, placements: [{ pieceId: 'flora-1', cell: 0 }] });
    h.clock.advance(100_000);
    const { result } = (await post(a, 'submit', { attemptId })).json();
    const url = '/v1/public/daily/' + result.shareCode;
    expect((await h.app.inject(url)).statusCode).toBe(409);
    h.clock.set(midnight - 30_000);
    expect((await post(b, 'reveal')).statusCode).toBe(200);
    h.clock.set(midnight);
    expect((await h.app.inject(url)).json()).toMatchObject({ error: { code: 'ARCHIVE_PENDING' } });
    h.clock.advance(60_000);
    const ghost = (await h.app.inject(url)).json();
    expect(ghost.score).toBe(result.score);
    expect(ghost.score).toBe(dailyStormDecisionScore(ghost.placement, ghost.forecast, ghost.decisions));
    expect(ghost.day).toBe(20_999);
  } finally { await h.close(); }
});
