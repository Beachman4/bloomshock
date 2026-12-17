import { generateKeyPairSync } from 'node:crypto';
import { expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { appendJob } from '../src/events.js';
import { createFcmTransport, planPush, pushDayMs, throttleMs, verifyPushPayload } from '../src/push.js';
import type { PushCandidate, PushMessage } from '../src/push.js';
import { dispatchPush } from '../src/services/push.js';
import { createHarness, TestClock } from './support.js';

const hour = 3_600_000;
const noon = 21_000 * pushDayMs + 12 * hour;

const device: PushCandidate = {
  accountId: 'actor', deviceId: 'device', token: 'token', offsetMinutes: 0,
  quiet: { startMinute: 1_380, durationMinutes: 510 }, channels: {}, osMuted: false,
  mutedChannels: [], hardcore: false, throttledUntil: null, deliveries: [],
};

it('enforces rolling limits, fatigue, Quiet Hours and P3 exceptions', () => {
  const deliveries = [1, 2, 3, 4, 5].map(n => noon - n * hour);
  expect(planPush('prismatic_drops', [{ ...device, deliveries }], noon)).toEqual([]);
  expect(planPush('prismatic_drops', [{ ...device, deliveries, hardcore: true }], noon)).toHaveLength(1);
  const throttled = { ...device, throttledUntil: noon + throttleMs, deliveries: deliveries.slice(0, 2) };
  expect(planPush('weather_storms', [throttled], noon)).toEqual([]);
  expect(planPush('raids_revenge', [{ ...throttled, deliveries }], noon)).toHaveLength(1);
  expect(planPush('raids_revenge', [{ ...throttled, channels: { raids_revenge: false } }], noon)).toEqual([]);
  expect(planPush('raids_revenge', [{ ...throttled, osMuted: true }], noon)).toEqual([]);
  expect(planPush('raids_revenge', [{ ...throttled, mutedChannels: ['raids_revenge'] }], noon)).toEqual([]);
  expect(planPush('raids_revenge', [throttled], noon + 11 * hour)).toEqual([]);
  expect(planPush('prismatic_drops', [{ ...device, deliveries: [noon - pushDayMs, ...deliveries.slice(0, 4)] }], noon)).toHaveLength(1);
});

it('segments and chunks batches at 500 distinct tokens', () => {
  const many = Array.from({ length: 1001 }, (_, index) => ({ ...device, deviceId: String(index), token: String(index) }));
  const other = { ...device, token: 'different-segment', offsetMinutes: 60 };
  const batches = planPush('guild_totems', [...many, many[0]!, other], noon);
  expect(batches.map(batch => batch.recipients.length)).toEqual([500, 500, 1, 1]);
  expect(batches.at(-1)?.segment).not.toBe(batches[0]?.segment);
  expect(batches.every(batch => batch.priority === 'P2')).toBe(true);
});

it('signs and sends at most once across retries, prunes invalid devices, and applies Quiet Hours edits', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signingKey = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const h = await createHarness({ clock: new TestClock(noon),
    overrides: { config: loadConfig({ NODE_ENV: 'test', PUSH_SIGNING_KEY: signingKey }) } });
  try {
    const who = await h.guest();
    const register = (token: string) => h.authed(who, { method: 'POST', url: '/v1/push/devices', payload: { token, platform: 'android' } });
    expect((await register('good-device')).statusCode).toBe(200);
    expect((await register('expired-device')).statusCode).toBe(200);
    const quiet = (durationMinutes: number) => h.authed(who, { method: 'POST', url: '/v1/push/quiet-hours', payload: { startMinute: 1_380, durationMinutes } });
    expect((await quiet(510)).statusCode).toBe(200);
    expect((await quiet(0)).statusCode).toBe(409);
    const messages: PushMessage[] = [];
    const transport = { async sendEachForMulticast(message: PushMessage) {
      messages.push(message);
      return { responses: message.tokens.map(token => token === 'good-device' ? { success: true } as const :
        { success: false, error: { code: 'messaging/registration-token-not-registered' } } as const) };
    } };
    const job = await h.store.transaction(tx => appendJob(tx, h.deps, { topic: 'push.prismatic_drops', payload: {} }));
    const micro = { shop_epoch_id: 3, seed_id: 'prismatic-1', price: 1000, expires_at_ms: noon + hour };
    const input = { channel: 'prismatic_drops' as const, accountIds: [who.accountId], micro };
    await dispatchPush(h.deps, transport, job!.id, input);
    await dispatchPush(h.deps, transport, job!.id, input);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.tokens).toEqual(['good-device', 'expired-device']);
    expect(verifyPushPayload(messages[0]!.data.signedMicroPayload!, publicKey)).toEqual(micro);
    expect((await h.store.read(tx => tx.find('push_devices', { token: 'expired-device' })))[0]?.revoked_at).toBe(noon);
    expect((await h.store.read(tx => tx.find('push_dispatch_log', { job_id: job!.id }))).map(log => log.status)).toEqual(['sent', 'failed']);
  } finally { await h.close(); }
}, 30_000);

it('activates a 48-hour throttle after four distinct ignored notifications', async () => {
  const h = await createHarness({ clock: new TestClock(noon) });
  try {
    const guest = await h.guest();
    const accountIds = [guest.accountId];
    const registered = await h.authed(guest, { method: 'POST', url: '/v1/push/devices',
      payload: { token: 'fatigue-token', platform: 'ios' } });
    expect(registered.statusCode, registered.body).toBe(200);
    const transport = { async sendEachForMulticast(message: PushMessage) {
      return { responses: message.tokens.map(() => ({ success: true as const })) };
    } };
    for (let index = 0; index < 4; ++index) {
      const job = await h.store.transaction(tx => appendJob(tx, h.deps, { topic: 'push.weather_storms', payload: {} }));
      await dispatchPush(h.deps, transport, job!.id, { channel: 'weather_storms', accountIds });
      h.clock.advance(500);
    }
    h.clock.advance(pushDayMs);
    const current = await h.store.transaction(tx => appendJob(tx, h.deps, { topic: 'push.weather_storms', payload: {} }));
    await dispatchPush(h.deps, transport, current!.id, { channel: 'weather_storms', accountIds });
    const fatigue = await h.store.read(tx => tx.get('push_fatigue', guest.accountId));
    expect(fatigue?.throttled_until).toBe(noon + 1_500 + pushDayMs + throttleMs);
  } finally { await h.close(); }
}, 30_000);

it('uses an OAuth service assertion and the HTTP v1 Android channel, and recognizes an unregistered token', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2_048 });
  const raw = JSON.stringify({ project_id: 'bloomshock-test', client_email: 'push@example.test',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
  let oauthRequests = 0;
  const mockFetch: typeof fetch = async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      oauthRequests++;
      expect(options?.body).toBeInstanceOf(URLSearchParams);
      const body = options!.body as URLSearchParams;
      const [header, claims, signature] = body.get('assertion')!.split('.');
      expect(signature).toBeTruthy();
      expect(JSON.parse(Buffer.from(header!, 'base64url').toString('utf8'))).toMatchObject({ alg: 'RS256' });
      expect(JSON.parse(Buffer.from(claims!, 'base64url').toString('utf8'))).toMatchObject({
        scope: 'https://www.googleapis.com/auth/firebase.messaging', iss: 'push@example.test',
      });
      return Response.json({ access_token: 'fake-access', expires_in: 3600 });
    }
    expect(url).toBe('https://fcm.googleapis.com/v1/projects/bloomshock-test/messages:send');
    expect(options?.headers).toMatchObject({ authorization: 'Bearer fake-access' });
    const body = JSON.parse(String(options?.body));
    expect(body).toMatchObject({ message: { android: { notification: { channel_id: 'raids_revenge' }, priority: 'high' } } });
    if (body.message.token === 'gone') return Response.json({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 });
    return Response.json({ name: 'test-fcm-message' });
  };
  const transport = createFcmTransport(raw, new TestClock(noon), mockFetch);
  const message = { tokens: ['live', 'gone'], channel: 'raids_revenge' as const, data: {}, notification: { title: 'Raid', body: 'Open the app' } };
  expect((await transport.sendEachForMulticast(message)).responses).toEqual([
    { success: true }, { success: false, error: { code: 'messaging/registration-token-not-registered' } },
  ]);
  await transport.sendEachForMulticast(message);
  expect(oauthRequests).toBe(1);
}, 30_000);
