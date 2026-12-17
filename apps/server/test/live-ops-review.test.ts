import { generateKeyPairSync } from 'node:crypto';
import { utcDay } from '@bloomshock/engine';
import { expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { appendJob } from '../src/events.js';
import type { PushMessage } from '../src/push.js';
import { verifyPushPayload } from '../src/push.js';
import { dispatchPush, pushInput } from '../src/services/push.js';
import { beaconClock } from '../src/services/raid-state.js';
import { bootstrapSeasonOne } from '../src/services/seasons.js';
import { getShop, shopEpochMs, shopJobs } from '../src/services/shop.js';
import { forecastWeather, weatherJobs } from '../src/services/weather.js';
import type { Store } from '../src/store/index.js';
import { createHarness, TestClock } from './support.js';

const authorization = 'Bearer review-webhook';
const operator = 'review-operator';
const config = (env: NodeJS.ProcessEnv = {}) =>
  loadConfig({ NODE_ENV: 'test', REVENUECAT_WEBHOOK_AUTH: authorization, MODERATION_OPERATOR_SECRET: operator, ...env });

it('deduplicates live drop, catch-up and Prime Storm jobs and suppresses a superseded catch-up', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signingKey = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const h = await createHarness({ clock: new TestClock(21_000 * 86_400_000),
    overrides: { config: config({ PUSH_SIGNING_KEY: signingKey }) } });
  try {
    let shop = await getShop(h.deps);
    for (let i = 0; i < 5_000 && !shop.slots.some(slot => slot.rarity === 'prismatic'); i++) {
      h.clock.advance(shopEpochMs);
      shop = await getShop(h.deps);
    }
    expect(shop.slots.some(slot => slot.rarity === 'prismatic')).toBe(true);
    h.clock.set(shop.startsAtMs - 1);
    const guest = await h.guest();
    const account = (await h.store.read(tx => tx.get('accounts', guest.accountId)))!;
    h.clock.set(shop.startsAtMs + 6_000);
    for (let i = 0; i < 2; i++) for (const job of shopJobs) await job.run(h.deps);
    const [drop] = await h.store.read(tx => tx.find('job_outbox', { topic: 'push.prismatic_drops' }));
    const catchUps = await h.store.read(tx => tx.find('job_outbox', { topic: 'push.bell_jar_catchup' }));
    expect(catchUps).toHaveLength(1);
    const [catchUp] = catchUps;
    const prime = (await forecastWeather(h.deps, account)).primeWindows[0]!;
    h.clock.set(prime.startsAtMs);
    const epochJob = weatherJobs.find(job => job.name === 'weather-epoch')!;
    await epochJob.run(h.deps);
    await epochJob.run(h.deps);
    const primeJobs = await h.store.read(tx => tx.find('job_outbox', { topic: 'push.weather_storms' }));
    expect(primeJobs).toHaveLength(1);
    h.clock.set(Math.max(shop.startsAtMs + 6_000, catchUp!.available_at));
    const options = { method: 'POST', url: '/v1/push/devices', payload: { token: 'live-ops', platform: 'android' } } as const;
    expect((await h.authed(guest, options)).statusCode).toBe(200);
    const messages: PushMessage[] = [];
    const transport = { async sendEachForMulticast(message: PushMessage) {
      messages.push(message);
      return { responses: message.tokens.map(() => ({ success: true as const })) };
    } };
    const [reservation] = await h.store.read(tx => tx.find('bell_jar_reservations'));
    await h.store.transaction(tx => tx.update('bell_jar_reservations', reservation!.id, { replaced_at: h.clock.now() }));
    await dispatchPush(h.deps, transport, catchUp!.id, pushInput(catchUp!.topic, catchUp!.payload)!);
    expect(messages).toHaveLength(0);
    h.clock.set(shop.startsAtMs + 6_000);
    // The deterministic test drop can be during Quiet Hours. Install an empty schedule for the live send.
    await h.store.transaction(tx => tx.update('accounts', guest.accountId, { quiet_duration_minutes: 0 }));
    await dispatchPush(h.deps, transport, drop!.id, pushInput(drop!.topic, drop!.payload)!);
    expect(verifyPushPayload(messages[0]!.data.signedMicroPayload!, publicKey)).toEqual(drop!.payload);
    const [storm] = primeJobs;
    h.clock.set(prime.startsAtMs);
    const preferences = (filters: { weather?: string[]; bellJarRarities?: string[] }) =>
      h.authed(guest, { method: 'POST', url: '/v1/push/preferences', payload: { filters } });
    expect((await preferences({ weather: [] })).statusCode).toBe(200);
    await dispatchPush(h.deps, transport, storm!.id, pushInput(storm!.topic, storm!.payload)!);
    expect(messages).toHaveLength(1);
    const [weather] = await h.store.read(tx => tx.find('weather_epochs', { starts_at: prime.startsAtMs }));
    expect((await preferences({ weather: [weather!.weather] })).statusCode).toBe(200);
    await dispatchPush(h.deps, transport, storm!.id, pushInput(storm!.topic, storm!.payload)!);
    expect(messages[1]?.data).toMatchObject({ weather: weather!.weather, priority: 'P2' });
  } finally { await h.close(); }
}, 30_000);

it.each(['memory', 'pglite'] as const)('refund releases a once-only slot but keeps the original store transaction (%s)', async store => {
  const h = await createHarness({ store, overrides: { config: config() } });
  try {
    const guest = await h.guest();
    const send = (id: string, transaction_id: string, type: string) => h.app.inject({
      method: 'POST', url: '/v1/webhooks/revenuecat', headers: { authorization }, payload: { event: { id, type, transaction_id,
        app_user_id: guest.accountId, product_id: 'bs_starter_099', store: 'PLAY_STORE', environment: 'PRODUCTION',
        purchased_at_ms: h.clock.now(), event_timestamp_ms: h.clock.now() } },
    });
    expect((await send('sale-1', 'first', 'NON_RENEWING_PURCHASE')).statusCode).toBe(200);
    expect((await send('refund-1', 'first', 'REFUND')).statusCode).toBe(200);
    expect((await send('sale-2', 'second', 'NON_RENEWING_PURCHASE')).json()).toMatchObject({ duplicate: false });
    expect(await h.store.read(tx => tx.find('purchases', {}, { orderBy: [['store_transaction_id', 'asc']] }))).toMatchObject([
      { store_transaction_id: 'first', status: 'refunded', purchase_scope: null },
      { store_transaction_id: 'second', status: 'verified', purchase_scope: 'starter' },
    ]);
  } finally { await h.close(); }
}, 30_000);

it('grants a Google base plan and queues every unmatched sale and refund reversal', async () => {
  const h = await createHarness({ overrides: { config: config() } });
  try {
    const guest = await h.guest();
    const now = h.clock.now();
    const send = (id: string, patch: object) => h.app.inject({
      method: 'POST', url: '/v1/webhooks/revenuecat', headers: { authorization }, payload: { event: {
        id, type: 'INITIAL_PURCHASE', transaction_id: id, store: 'PLAY_STORE', app_user_id: guest.accountId,
        product_id: 'bs_gh_pass_999:monthly', environment: 'PRODUCTION', purchased_at_ms: now, event_timestamp_ms: now,
        expiration_at_ms: now + 86_400_000, ...patch,
      } },
    });
    for (const [id, patch] of Object.entries({
      plan: {}, sku: { product_id: 'unmapped' }, store: { store: 'UNMAPPED' }, account: { app_user_id: 'deleted' },
      reversal: { type: 'REFUND_REVERSED' },
    })) expect((await send(id, patch)).statusCode).toBe(200);
    expect(await h.store.read(tx => tx.get('accounts', guest.accountId))).toMatchObject({ greenhouse_pass_until: now + 86_400_000 });
    const alerts = await h.store.read(tx => tx.find('job_outbox'));
    expect(alerts.map(row => row.payload)).toEqual([
      expect.objectContaining({ eventId: 'sku' }), expect.objectContaining({ eventId: 'store' }),
      expect.objectContaining({ eventId: 'account' }), expect.objectContaining({ eventId: 'reversal' }),
    ]);
    await send('reversal', { type: 'REFUND_REVERSED' });
    expect(await h.store.read(tx => tx.find('job_outbox'))).toHaveLength(4);
  } finally { await h.close(); }
});

it('authenticates the open moderation list and orders it by due time', async () => {
  const h = await createHarness({ overrides: { config: config() } });
  try {
    const guest = await h.guest();
    await h.store.transaction(async tx => {
      for (const [id, created_at, status] of [['later', 2, 'open'], ['early', 1, 'open'], ['resolved', 0, 'resolved']] as const) {
        await tx.insert('reports', { id, created_at, status, target_account_id: guest.accountId, target_type: 'handle',
          target_id: 'Example', reason: 'reason', due_at: created_at + 86_400_000 });
      }
    });
    const url = '/v1/moderation/reports';
    expect((await h.app.inject(url)).statusCode).toBe(401);
    const result = await h.app.inject({ url, headers: { 'x-moderation-authorization': operator } });
    expect(result.statusCode).toBe(200);
    expect(result.json().reports.map((row: { reportId: string }) => row.reportId)).toEqual(['early', 'later']);
  } finally { await h.close(); }
});

it('rejects short guest keys and restores a guest from a 32-character key', async () => {
  const h = await createHarness();
  try {
    const response = await h.app.inject({ method: 'POST', url: '/v1/auth/guest', payload: { deviceKey: 'x'.repeat(31) } });
    expect(response.statusCode).toBe(400);
    const key = 'x'.repeat(32);
    expect(await h.guest(key)).toEqual(await h.guest(key));
  } finally { await h.close(); }
});

it('uses case-insensitive handle lookup for a pact, a block and an anonymous report', async () => {
  const h = await createHarness({ store: 'pglite' });
  try {
    await bootstrapSeasonOne(h.store, h.clock.now());
    const who = await h.guest(), other = await h.guest();
    for (const [guest, handle] of [[who, 'CaseHunter'], [other, 'CaseTarget']] as const) {
      expect((await h.authed(guest, { method: 'POST', url: '/v1/profile/handle', payload: { handle } })).statusCode).toBe(200);
    }
    const pact = await h.authed(who, { method: 'POST', url: '/v1/raid/pact', headers: { 'idempotency-key': 'review-pact' },
      payload: { action: 'create', handle: 'cASEtARGET' } });
    expect(pact.statusCode, pact.body).toBe(200);
    const block = await h.authed(who, { method: 'POST', url: '/v1/moderation/block', payload: { targetHandle: 'cASEtARGET' } });
    expect(block.statusCode, block.body).toBe(200);
    const report = await h.app.inject({ method: 'POST', url: '/v1/moderation/report',
      payload: { targetType: 'handle', targetId: 'CASETARGET', reason: 'review' } });
    expect(report.statusCode, report.body).toBe(200);
  } finally { await h.close(); }
}, 30_000);

it('exempts health and isolates authenticated webhook, account and anonymous rate limits', async () => {
  const h = await createHarness({ overrides: { config: config({
    REQUESTS_PER_MINUTE: '2', AUTHENTICATED_IP_REQUESTS_PER_MINUTE: '3',
  }) } });
  try {
    const a = await h.guest(), b = await h.guest();
    expect((await h.app.inject('/v1/moderation/contact')).statusCode).toBe(429);
    expect((await h.app.inject('/health')).statusCode).toBe(200);
    for (let i = 0; i < 3; i++) {
      const request = await h.app.inject({ method: 'POST', url: '/v1/webhooks/revenuecat', headers: { authorization },
        payload: { event: { id: String(i), type: 'TEST' } } });
      expect(request.statusCode, request.body).toBe(200);
    }
    expect((await h.app.inject({ method: 'POST', url: '/v1/webhooks/revenuecat' })).statusCode).toBe(429);
    const me = (who: typeof a) => h.authed(who, { method: 'GET', url: '/v1/me' });
    expect((await me(a)).statusCode).toBe(200);
    expect((await me(a)).statusCode).toBe(200);
    expect((await me(a)).statusCode).toBe(429);
    expect((await me(b)).statusCode).toBe(200);
    expect((await me(b)).statusCode).toBe(429);
  } finally { await h.close(); }
});

it('returns the season-relative day and UTC day for the archived Daily Storm demo', async () => {
  const h = await createHarness();
  try {
    const today = utcDay(h.clock.now());
    await bootstrapSeasonOne(h.store, h.clock.now(), (today - 41) * 86_400_000);
    const demo = await h.app.inject('/v1/daily-storm/yesterday');
    expect(demo.statusCode).toBe(200);
    expect(demo.json()).toMatchObject({ dayNumber: 41, utcDay: today - 1, ranked: false });
  } finally { await h.close(); }
});

it.each(['guest auth', 'device registration'])('anchors default local Quiet Hours on the first report from %s', async source => {
  const h = await createHarness({ clock: new TestClock(21_000 * 86_400_000 + 5 * 3_600_000) });
  try {
    const deviceKey = 'quiet-hours-onboarding-device-key';
    const auth = (utcOffsetMinutes?: number) => h.app.inject({
      method: 'POST', url: '/v1/auth/guest',
      payload: { deviceKey, ...(utcOffsetMinutes === undefined ? {} : { utcOffsetMinutes }) },
    });
    expect((await auth(-841)).statusCode).toBe(400);
    expect((await auth(1.5)).statusCode).toBe(400);
    const response = await auth(source === 'guest auth' ? -300 : undefined);
    expect(response.statusCode, response.body).toBe(200);
    const who = response.json<Awaited<ReturnType<typeof h.guest>>>();
    const register = (utcOffsetMinutes: number) => h.authed(who, {
      method: 'POST', url: '/v1/push/devices', payload: { token: 'onboarding', platform: 'android', utcOffsetMinutes },
    });
    if (source === 'device registration') expect((await register(-300)).statusCode).toBe(200);
    const me = () => h.authed(who, { method: 'GET', url: '/v1/me' });
    const localQuiet = { startMinute: 1380, durationMinutes: 510, utcOffsetMinutes: -300, editedAtMs: null };
    expect((await me()).json()).toMatchObject({ utcOffsetMinutes: -300, quietHours: localQuiet });
    expect((await register(60)).statusCode).toBe(200);
    expect((await me()).json()).toMatchObject({ utcOffsetMinutes: 60, quietHours: localQuiet });
    const restored = await auth(120);
    expect(restored.statusCode, restored.body).toBe(200);
    expect(restored.json()).toMatchObject({ accountId: who.accountId });
    expect((await me()).json()).toMatchObject({ quietHours: localQuiet });
  } finally { await h.close(); }
});

it('keeps the raid Quiet Hours anchor through travel and validates re-anchoring as an edit', async () => {
  const h = await createHarness({ clock: new TestClock(21_000 * 86_400_000 + 12 * 3_600_000) });
  try {
    const who = await h.guest();
    const post = (path: string, payload: object) => h.authed(who, { method: 'POST', url: '/v1/push/' + path, payload });
    const register = (utcOffsetMinutes: number) => post('devices', { token: 'travel', platform: 'android', utcOffsetMinutes });
    const quiet = (startMinute: number) => post('quiet-hours', { startMinute, durationMinutes: 510 });
    expect((await register(0)).statusCode).toBe(200);
    expect((await register(720)).statusCode).toBe(200);
    expect((await h.authed(who, { method: 'GET', url: '/v1/me' })).json().quietHours.utcOffsetMinutes).toBe(0);
    expect((await register(0)).statusCode).toBe(200);
    expect((await quiet(1380)).statusCode).toBe(200);
    expect((await register(720)).statusCode).toBe(200);
    expect((await quiet(1380)).statusCode).toBe(409);
    const me = await h.authed(who, { method: 'GET', url: '/v1/me' });
    expect(me.json()).toMatchObject({ utcOffsetMinutes: 720, quietHours: { utcOffsetMinutes: 0 } });
    const account = (await h.store.read(tx => tx.get('accounts', who.accountId)))!;
    expect(beaconClock(account).offsetMinutes).toBe(0);
    expect((await forecastWeather(h.deps, account)).primeWindows.every(window => window.utcOffsetMinutes === 720)).toBe(true);
    h.clock.advance(7 * 86_400_000);
    // This instant is midnight in the new zone and 12:00 under the old schedule.
    expect((await quiet(1380)).statusCode).toBe(409);
    expect((await quiet(660)).statusCode).toBe(200);
    const after = await h.authed(who, { method: 'GET', url: '/v1/me' });
    expect(after.json().quietHours.utcOffsetMinutes).toBe(720);
    expect(await h.store.read(tx => tx.find('quiet_hours_history', { account_id: who.accountId }))).toMatchObject([
      { quiet_offset_minutes: 0, quiet_start_minute: 1380 }, { quiet_offset_minutes: 0, quiet_start_minute: 1380 },
    ]);
  } finally { await h.close(); }
});

it('resumes a broadcast after interruption without reserving or resending earlier devices', async () => {
  const h = await createHarness({ clock: new TestClock(21_000 * 86_400_000 + 12 * 3_600_000) });
  try {
    await h.store.transaction(async tx => {
      for (let i = 0; i < 130; i++) {
        const id = 'recipient-' + String(i).padStart(3, '0');
        await tx.insert('accounts', { id, invite_code: id, created_at: h.clock.now() });
        await tx.insert('push_devices', { id, account_id: id, token: id, platform: 'android', registered_at: h.clock.now() });
      }
    });
    const job = await h.store.transaction(tx => appendJob(tx, h.deps, { topic: 'push.weather_storms', payload: {} }));
    const sent: string[] = [];
    const transport = { async sendEachForMulticast(message: PushMessage) {
      sent.push(...message.tokens);
      return { responses: message.tokens.map(() => ({ success: true as const })) };
    } };
    let transactions = 0;
    const interrupted: Store = {
      kind: h.store.kind, read: h.store.read.bind(h.store), health: h.store.health.bind(h.store),
      transaction(fn) {
        if (++transactions === 2) return Promise.reject(new Error('interrupted during writeback'));
        return h.store.transaction(fn);
      },
    };
    const input = { channel: 'weather_storms' as const };
    await expect(dispatchPush({ ...h.deps, store: interrupted }, transport, job!.id, input)).rejects.toThrow('interrupted');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThan(130);
    const claimed = await h.store.read(tx => tx.find('push_dispatch_log', { job_id: job!.id }));
    expect(claimed).toHaveLength(sent.length);
    await dispatchPush(h.deps, transport, job!.id, input);
    expect(sent).toHaveLength(130);
    expect(new Set(sent).size).toBe(130);
  } finally { await h.close(); }
}, 30_000);
