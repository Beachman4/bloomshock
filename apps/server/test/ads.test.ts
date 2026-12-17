import { generateKeyPairSync, sign } from 'node:crypto';
import { ECONOMY, OFFER_GOVERNANCE, RAID, WEATHER } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { reconcileMissedAdRewards } from '../src/services/ads.js';
import { periodicJobs } from '../src/worker.js';
import { createHarness, productionEnv } from './support.js';
import type { Guest } from './support.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;
type Attempt = { attempt_id: string; ssv_custom_data: string; status: string };
const harvest = 'harvest_bonus';
const rules = OFFER_GOVERNANCE.rewardedAds;
const coins = Math.floor(ECONOMY.faucets.rewardedAds / rules.harvest);
const webhook = '/v1/webhooks/admob-ssv';
const message = 'Your ad reward got stuck. It’s in your account now!';

async function addHarvests(h: Harness, who: Guest, count = 1) {
  return h.store.transaction(async tx => {
    const [bed] = await tx.find('beds', { account_id: who.accountId });
    return Promise.all(Array.from({ length: count }, () => tx.insert('plants', {
      id: h.deps.ids.next(), account_id: who.accountId, bed_id: bed!.id, kind: 'flora', rarity: 'common',
      species_id: 'sp_common_01', planted_at: h.clock.now(), ready_at: h.clock.now(), terminal_at: h.clock.now(),
      state: 'HARVEST', base_value: 120, weight_grams: 1_000, strikes: ['rain'], checks_used: 1,
    })));
  });
}

function ack(h: Harness, who: Guest, attemptIds: string[]) {
  return h.authed(who, { method: 'POST', url: '/v1/ads/compensations/ack', payload: { attemptIds } });
}

function start(h: Harness, who: Guest, placement = harvest, plantId?: string, key?: string) {
  return h.authed(who, { method: 'POST', url: '/v1/ads/start',
    payload: { placement, ...(plantId ? { plantId } : {}) }, ...(key ? { headers: { 'Idempotency-Key': key } } : {}) });
}

async function started(h: Harness, who: Guest, placement = harvest, plantId?: string) {
  const response = await start(h, who, placement, plantId);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<Attempt>();
}

function complete(h: Harness, who: Guest, attempt: Attempt) {
  return h.authed(who, { method: 'POST', url: '/v1/ads/client-complete', payload: { attempt_id: attempt.attempt_id } });
}

function ssv(h: Harness, attempt: Attempt, transaction = attempt.attempt_id) {
  return h.app.inject({ method: 'POST', url: webhook, payload: {
    custom_data: attempt.ssv_custom_data, transaction_id: transaction, ad_unit: 'unit', reward_amount: 999, reward_item: 'coins',
  } });
}

function sync(h: Harness, who: Guest) { return h.authed(who, { method: 'GET', url: '/v1/sync/delta' }); }
const status = (response: { json<T>(): T }) => response.json<{ status: string }>().status;

describe.each(['memory', 'pglite'] as const)('%s rewarded ads', store => {
  it('requires SSV, handles either arrival order and earns exactly one ledger credit per attempt', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const other = await h.guest();
      await addHarvests(h, who, 2);
      const first = await started(h, who);
      expect(JSON.parse(first.ssv_custom_data)).toEqual({ attempt_id: first.attempt_id, user_id: who.accountId });
      expect((await complete(h, other, first)).statusCode).toBe(404);
      expect(status(await complete(h, who, first))).toBe('client_completed');
      expect(status(await complete(h, who, first))).toBe('client_completed');
      expect(await h.store.read(tx => tx.get('wallets', who.accountId))).toMatchObject({ suncoins: 0 });
      expect(status(await ssv(h, first, 'first-tx'))).toBe('granted');
      expect((await ssv(h, first, 'first-tx')).statusCode).toBe(200);
      const second = await started(h, who);
      expect(status(await ssv(h, second, 'first-tx'))).toBe('ignored');
      expect(status(await ssv(h, { ...second, ssv_custom_data: JSON.stringify({ attempt_id: second.attempt_id, user_id: other.accountId }) })))
        .toBe('ignored');
      expect(status(await ssv(h, second))).toBe('ssv_verified');
      const replies = await Promise.all([complete(h, who, second), ssv(h, second), complete(h, who, second)]);
      expect(replies.map(reply => reply.statusCode)).toEqual([200, 200, 200]);
      expect(status(await complete(h, who, second))).toBe('granted');
      const postings = await h.store.read(tx => tx.find('audit_ledger', { account_id: who.accountId }));
      expect(postings.map(entry => entry.delta)).toEqual([coins, coins]);
      expect(await h.store.read(tx => tx.get('wallets', who.accountId))).toMatchObject({ suncoins: 2 * coins });
      const telemetry = await h.store.read(tx => tx.find('telemetry_events', { account_id: who.accountId }));
      for (const name of ['ad_started', 'ad_completed_client', 'ad_ssv_received', 'ad_reward_granted', 'rewarded_ad_completed']) {
        const events = telemetry.filter(event => event.event === name);
        expect(events).toHaveLength(2);
        for (const event of events) expect(event.payload).toMatchObject({
          balance_delta: name === 'ad_reward_granted' ? [{ currency: 'suncoins', amount: coins }] : [],
        });
      }
    } finally { await h.close(); }
  }, 20_000);

  it('honors the original UTC day and frees abandoned slots under concurrent starts', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      h.clock.set(Math.ceil(h.clock.now() / 86_400_000) * 86_400_000 - 20 * 60_000);
      await addHarvests(h, who, 3);
      const first = await start(h, who, harvest, undefined, 'same-key');
      expect((await start(h, who, harvest, undefined, 'same-key')).json()).toEqual(first.json());
      const attempt = first.json<Attempt>();
      const starts = await Promise.all([start(h, who), start(h, who)]);
      expect(starts.map(result => result.statusCode).sort()).toEqual([200, 429]);
      expect(starts.find(result => result.statusCode === 429)?.json()).toMatchObject({ error: { code: 'AD_REWARD_CAP_REACHED' } });
      const kept = starts.find(result => result.statusCode === 200)!.json<Attempt>();
      await complete(h, who, kept);
      h.clock.advance(15 * 60_000);
      const replacement = await started(h, who);
      await complete(h, who, replacement);
      h.clock.advance(5 * 60_000);
      expect(status(await ssv(h, attempt))).toBe('expired');
      expect(status(await ssv(h, replacement))).toBe('granted');
      const nextDay = await started(h, who);
      h.clock.advance(15 * 60_000);
      expect(status(await ssv(h, nextDay))).toBe('ssv_verified');
      expect(status(await complete(h, who, nextDay))).toBe('granted');
    } finally { await h.close(); }
  });

  it('credits missing rewards after 60 seconds and repeats the banner until acknowledged', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const other = await h.guest();
      await addHarvests(h, who, 2);
      await addHarvests(h, other);
      const attempt = await started(h, who);
      const pending = await started(h, who);
      const foreign = await started(h, other);
      await ssv(h, foreign);
      expect(status(await ssv(h, attempt))).toBe('ssv_verified');
      h.clock.advance(59_000);
      expect((await sync(h, who)).json()).toMatchObject({ suncoins: 0, pendingAdCompensations: [] });
      h.clock.advance(1_000);
      expect((await sync(h, who)).json()).toMatchObject({ suncoins: coins, pendingAdCompensations: [
        { type: 'ad_reward_compensated', attemptId: attempt.attempt_id, placement: harvest, message },
      ], events: expect.arrayContaining([expect.objectContaining({ payload: expect.objectContaining({ message }) })]) });
      expect((await sync(h, who)).json()).toMatchObject({ suncoins: coins, pendingAdCompensations: [{ attemptId: attempt.attempt_id }] });
      expect((await ack(h, who, [attempt.attempt_id, attempt.attempt_id])).statusCode).toBe(400);
      expect((await ack(h, who, [attempt.attempt_id, pending.attempt_id, foreign.attempt_id, 'unknown'])).json())
        .toEqual({ acknowledged: [attempt.attempt_id] });
      const timestamp = h.clock.now();
      h.clock.advance(1);
      expect((await ack(h, who, [attempt.attempt_id])).json()).toEqual({ acknowledged: [attempt.attempt_id] });
      expect(await h.store.read(tx => tx.get('ad_reward_attempts', attempt.attempt_id))).toMatchObject({ player_notified_at: timestamp });
      expect((await sync(h, who)).json()).toMatchObject({ suncoins: coins, pendingAdCompensations: [] });
      expect((await sync(h, other)).json()).toMatchObject({ pendingAdCompensations: [{ attemptId: foreign.attempt_id }] });
      const telemetry = await h.store.read(tx => tx.find('telemetry_events', { account_id: who.accountId }));
      expect(telemetry.filter(row => row.event === 'ad_reward_missing_compensated')).toMatchObject([{ payload: {
        balance_delta: [{ currency: 'suncoins', amount: coins }], properties: { attempt_id: attempt.attempt_id,
          placement: harvest, ssv_transaction_id: attempt.attempt_id, status: 'compensated' },
      } }]);
      expect(telemetry.filter(row => row.event === 'rewarded_ad_completed')).toMatchObject([{ payload: { balance_delta: [] } }]);
      expect(telemetry.filter(row => row.event === 'ad_reward_granted')).toHaveLength(0);
    } finally { await h.close(); }
  });

  it('delivers every placement, falls back when the incubator matures, and caps the UTC day', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const other = await h.guest();
      const now = h.clock.now();
      const [plant] = await h.store.read(tx => tx.find('plants', { account_id: who.accountId }));
      const [otherPlant] = await h.store.read(tx => tx.find('plants', { account_id: other.accountId }));
      const reduction = rules.incubatorMinutes * 60_000;
      const beforeReady = now + reduction + 60_000;
      const oldShield = now + 3 * 3_600_000;
      await h.store.transaction(async tx => {
        await tx.update('plants', plant!.id, { ready_at: beforeReady });
        await tx.update('accounts', who.accountId, { immunity_until: oldShield });
      });
      expect((await start(h, who, 'incubator_boost')).statusCode).toBe(409);
      expect((await start(h, other, 'incubator_boost', plant!.id)).statusCode).toBe(409);
      expect((await start(h, who, 'post_raid_shield')).statusCode).toBe(409);
      const deliver = async (attempt: Attempt, owner = who) => {
        await complete(h, owner, attempt);
        const response = await ssv(h, attempt);
        expect(status(response)).toBe('granted');
        return response.json();
      };
      const incubator = await started(h, who, 'incubator_boost', plant!.id);
      expect(await deliver(incubator)).toMatchObject({ reward_payload: { actual: {
        kind: 'growth_boost', plant_id: plant!.id, previous_ready_at: beforeReady, ready_at: beforeReady - reduction,
      } } });
      expect((await sync(h, who)).json()).toMatchObject({ garden: { plants: expect.arrayContaining([
        expect.objectContaining({ readyAtMs: beforeReady - reduction }),
      ]) } });
      const fallback = await started(h, who, 'incubator_boost', plant!.id);
      expect(status(await ssv(h, fallback))).toBe('ssv_verified');
      h.clock.advance(60_000);
      expect((await sync(h, who)).json()).toMatchObject({ pendingAdCompensations: [{ attemptId: fallback.attempt_id }] });
      expect(await h.store.read(tx => tx.get('ad_reward_attempts', fallback.attempt_id))).toMatchObject({
        status: 'compensated', reward_payload: {
          intended: { kind: 'growth_boost' }, actual: { kind: 'item', item_id: 'speed_grow_fertilizer', quantity: 1 },
        },
      });
      const fragment = await started(h, who, 'contract_fragment');
      await deliver(fragment);
      expect((await start(h, who, 'contract_fragment')).statusCode).toBe(429);
      await h.store.transaction(tx => tx.insert('raids', { id: 'shield-fixture', attacker_id: other.accountId,
        defender_id: who.accountId, plant_id: plant!.id, state: 'RESOLVED', locked_at: now, commit_at: now, resolved_at: now,
        base_reserve: 0, lantern_escrow: 0 }));
      await deliver(await started(h, who, 'post_raid_shield'));
      expect(await h.store.read(tx => tx.get('accounts', who.accountId))).toMatchObject({
        immunity_until: oldShield + rules.shieldHours * 3_600_000,
      });
      expect(await h.store.read(tx => tx.find('item_inventory', { account_id: who.accountId, source: 'rewarded-ad' })))
        .toMatchObject([{ item_id: 'speed_grow_fertilizer', bound: true }, { item_id: 'contract_cosmetic_fragment', bound: true }]);
      await addHarvests(h, who, 2);
      await deliver(await started(h, who));
      const final = await start(h, who);
      expect(final.json()).toMatchObject({ remaining_caps: { global: 0, placement: 0 } });
      for (const placement of [harvest, 'incubator_boost', 'contract_fragment', 'post_raid_shield', 'restock_peek', 'shatter_seed']) {
        expect((await start(h, who, placement, plant!.id)).statusCode).toBe(429);
      }
      const shieldEnd = now + RAID.postRaidShieldHours * 3_600_000;
      h.clock.set(Math.max(shieldEnd, Math.ceil(now / 86_400_000) * 86_400_000));
      expect((await start(h, who, 'post_raid_shield')).statusCode).toBe(409);
      await h.store.transaction(tx => tx.update('plants', otherPlant!.id, { ready_at: h.clock.now() + 1 }));
      const clamped = await started(h, other, 'incubator_boost', otherPlant!.id);
      expect(await deliver(clamped, other)).toMatchObject({ reward_payload: { actual: { ready_at: h.clock.now() } } });
    } finally { await h.close(); }
  });

  it('expires unverified client completions at 24 hours and never moves them into a new day', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const attempt = await started(h, who, 'contract_fragment');
      await complete(h, who, attempt);
      h.clock.advance(24 * 3_600_000 - 1);
      await reconcileMissedAdRewards(h.deps, h.clock.now());
      expect(status(await complete(h, who, attempt))).toBe('client_completed');
      h.clock.advance(1);
      await reconcileMissedAdRewards(h.deps, h.clock.now());
      expect(status(await complete(h, who, attempt))).toBe('expired');
      await started(h, who, 'contract_fragment');
      expect(status(await ssv(h, attempt))).toBe('granted');
      expect((await start(h, who, 'contract_fragment')).statusCode).toBe(429);
    } finally { await h.close(); }
  });

  it('keeps a failed grant receipt and sweeps other attempts while the player is away', async () => {
    const h = await createHarness({ store });
    try {
      const blocked = await h.guest();
      const away = await h.guest();
      const ejected = await h.guest();
      await addHarvests(h, blocked);
      await addHarvests(h, away);
      await addHarvests(h, ejected);
      const failure = await started(h, blocked);
      const outstanding = await started(h, away);
      const skip = await started(h, ejected);
      await h.grant(blocked, Number.MAX_SAFE_INTEGER);
      await complete(h, blocked, failure);
      expect(status(await ssv(h, failure))).toBe('client_completed');
      expect(await h.store.read(tx => tx.get('ad_reward_attempts', failure.attempt_id))).toMatchObject({
        status: 'client_completed', ssv_receipt: { transaction_id: failure.attempt_id }, granted_at: null,
      });
      await ssv(h, outstanding);
      await ssv(h, skip);
      const now = h.clock.now();
      await h.store.transaction(tx => tx.update('accounts', ejected.accountId, { ejected_at: now }));
      h.clock.advance(60_000);
      expect((await sync(h, blocked)).json()).toMatchObject({ suncoins: Number.MAX_SAFE_INTEGER, pendingAdCompensations: [] });
      const job = periodicJobs.find(job => job.name === 'ad-reward-reconciliation');
      expect(job).toBeDefined();
      await expect(job!.run(h.deps)).rejects.toThrow('Could not reconcile 1 ad reward attempt(s)');
      expect(await h.store.read(tx => tx.get('ad_reward_attempts', skip.attempt_id))).toMatchObject({ status: 'ssv_verified' });
      expect(await h.store.read(tx => tx.get('ad_reward_attempts', outstanding.attempt_id))).toMatchObject({
        status: 'compensated', player_notified_at: null,
      });
      const syncs = await Promise.all([sync(h, away), sync(h, away)]);
      expect(syncs.flatMap(reply => reply.json<{ pendingAdCompensations: unknown[] }>().pendingAdCompensations)).toEqual([
        { type: 'ad_reward_compensated', attemptId: outstanding.attempt_id, placement: harvest, message },
        { type: 'ad_reward_compensated', attemptId: outstanding.attempt_id, placement: harvest, message },
      ]);
      await h.grant(blocked, -Number.MAX_SAFE_INTEGER);
      await job!.run(h.deps);
      expect((await sync(h, blocked)).json()).toMatchObject({ suncoins: coins, pendingAdCompensations: [{ attemptId: failure.attempt_id }] });
      expect(await h.store.read(tx => tx.find('event_outbox', { account_id: away.accountId, topic: 'ad_reward_compensated' })))
        .toMatchObject([{ payload: { message, attemptId: outstanding.attempt_id } }]);
    } finally { await h.close(); }
  });

  it('settles concurrent callbacks and sweep once and binds a transaction to a single account', async () => {
    const h = await createHarness({ store });
    try {
      const one = await h.guest();
      const two = await h.guest();
      await addHarvests(h, one);
      await addHarvests(h, two);
      const a = await started(h, one);
      const b = await started(h, two);
      const callbacks = await Promise.all([ssv(h, a, 'shared'), ssv(h, b, 'shared')]);
      expect(callbacks.map(status).sort()).toEqual(['ignored', 'ssv_verified']);
      const winner = status(callbacks[0]!) === 'ssv_verified' ? { who: one, attempt: a } : { who: two, attempt: b };
      h.clock.advance(60_000);
      await Promise.all([complete(h, winner.who, winner.attempt), ssv(h, winner.attempt, 'shared'),
        reconcileMissedAdRewards(h.deps, h.clock.now()), reconcileMissedAdRewards(h.deps, h.clock.now())]);
      const attempts = await h.store.read(tx => tx.find('ad_reward_attempts', { ssv_transaction_id: 'shared' }));
      expect(attempts).toHaveLength(1);
      expect(['granted', 'compensated']).toContain(attempts[0]?.status);
      const ledger = await h.store.read(tx => tx.find('audit_ledger', { reason: 'rewarded-ad' }));
      expect(ledger.map(row => row.delta).sort((x, y) => x - y)).toEqual([-coins, coins]);
    } finally { await h.close(); }
  });

  it('guards the admin history, stores only sanitized receipt fields, and isolates the callback rate limit', async () => {
    const sharedSecret = 'admob-test-secret';
    const admin = 'admin-test-key';
    const h = await createHarness({ store, overrides: { config: loadConfig({ NODE_ENV: 'test', ADMOB_SSV_SECRET: sharedSecret,
      ADMIN_API_KEY: admin, REQUESTS_PER_MINUTE: '4', ADMOB_SSV_REQUESTS_PER_MINUTE: '6' }) } });
    try {
      const who = await h.guest();
      await addHarvests(h, who, 2);
      const first = await started(h, who);
      const header = { 'X-AdMob-SSV-Secret': sharedSecret };
      const query = new URLSearchParams({ custom_data: first.ssv_custom_data, transaction_id: 'secret-tx' });
      expect((await ssv(h, first)).statusCode).toBe(401);
      expect(status(await h.app.inject({ method: 'GET', url: webhook, headers: header }))).toBe('ignored');
      expect(status(await h.app.inject({ method: 'GET', url: webhook + '?custom_data=' + encodeURIComponent(JSON.stringify({
        attempt_id: 'unknown', user_id: who.accountId,
      })) + '&transaction_id=ignored', headers: header }))).toBe('ignored');
      expect(status(await h.app.inject({ method: 'GET', url: webhook + '?' + query + '&user_id=wrong', headers: header }))).toBe('ignored');
      expect(status(await h.app.inject({ method: 'POST', url: webhook, headers: header, payload: {
        custom_data: first.ssv_custom_data, transaction_id: 'secret-tx', ad_unit: 'unit', reward_amount: 1,
        signature: 'omit-this-signature', secret: 'omit-this-secret',
      } }))).toBe('ssv_verified');
      expect(status(await h.app.inject({ method: 'POST', url: webhook + '?' + query, headers: header }))).toBe('ssv_verified');
      expect((await h.app.inject({ method: 'GET', url: webhook, headers: header })).statusCode).toBe(429);
      await complete(h, who, first);
      h.clock.advance(1);
      const second = await started(h, who);
      const adminRoute = '/v1/admin/ad-rewards/';
      expect((await h.app.inject({ method: 'GET', url: adminRoute + who.accountId, headers: header })).statusCode).toBe(401);
      const adminHeader = { 'X-Admin-Api-Key': admin };
      const response = await h.app.inject({ method: 'GET', url: adminRoute + who.accountId, headers: adminHeader });
      expect(response.json()).toMatchObject({ attempts: [
        { attempt_id: second.attempt_id, ssv_receipt: null },
        { attempt_id: first.attempt_id, status: 'granted', ssv_receipt: { ad_unit: 'unit', reward_amount: '1', transaction_id: 'secret-tx' } },
      ] });
      expect(response.body).not.toMatch(/omit-this-|signature/);
      expect((await h.app.inject({ method: 'GET', url: adminRoute + 'unknown', headers: adminHeader })).statusCode).toBe(404);
    } finally { await h.close(); }
  });
});

it.each(['memory', 'pglite'] as const)('%s verifies decoded AdMob queries and rejects malformed or ambiguous callbacks', async store => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  let fetches = 0;
  const h = await createHarness({ store, overrides: {
    config: loadConfig({ NODE_ENV: 'test', ADMOB_SSV_VERIFY_SIGNATURE: 'true' }),
    admobKeyProvider: async () => { fetches++; return new Map([['123', publicKey]]); },
  } });
  try {
    const who = await h.guest();
    await addHarvests(h, who, 2);
    const attempt = await started(h, who);
    const second = await started(h, who);
    const custom = encodeURIComponent(attempt.ssv_custom_data);
    const raw = `ad_network=42&ad_unit=unit&custom_data=${custom}&reward_amount=1` +
      `&reward_item=a+b%20caf%C3%A9%3Dcoin%26tokens%26other%3Dvalue&timestamp=${h.clock.now()}` +
      `&transaction_id=valid&user_id=${who.accountId}`;
    const signQuery = (content: string) => sign('sha256', Buffer.from(content), privateKey).toString('base64url');
    const signature = signQuery(decodeURIComponent(raw));
    const suffix = `&signature=${signature}&key_id=123`;
    const get = (query: string) => h.app.inject({ method: 'GET', url: webhook + '?' + query });
    expect((await get(raw + `&signature=${signQuery(raw)}&key_id=123`)).statusCode).toBe(401);
    expect((await get(raw.replace('valid', 'edited') + suffix)).statusCode).toBe(401);
    expect((await get(raw + `&signature=${signature}&key_id=456`)).statusCode).toBe(401);
    expect(fetches).toBe(2);
    expect((await get(raw + suffix + '&user_id=unsigned')).statusCode).toBe(400);
    expect((await get(raw + `&key_id=123&signature=${signature}`)).statusCode).toBe(400);
    expect((await get(raw + '&transaction_id=duplicate' + suffix)).statusCode).toBe(400);
    for (const malformed of ['%ZZ', '%C3']) {
      expect((await get(raw.replace('caf%C3%A9', malformed) + suffix)).statusCode).toBe(400);
    }

    for (const [name, value] of [['transaction_id', 'other-tx'], ['custom_data', attempt.ssv_custom_data]] as const) {
      const data = JSON.stringify({ attempt_id: second.attempt_id, user_id: who.accountId, note: `&${name}=${value}` });
      const original = raw.replace(custom, encodeURIComponent(data));
      const reencoded = original.replace(`%26${name}%3D`, `&${name}=`);
      expect(decodeURIComponent(reencoded)).toBe(decodeURIComponent(original));
      const ambiguousSuffix = `&signature=${signQuery(decodeURIComponent(original))}&key_id=123`;
      expect((await get(original + ambiguousSuffix)).statusCode).toBe(400);
      expect((await get(reencoded + ambiguousSuffix)).statusCode).toBe(400);
    }

    for (const pending of [attempt, second]) {
      expect(await h.store.read(tx => tx.get('ad_reward_attempts', pending.attempt_id))).toMatchObject({ ssv_receipt: null });
    }
    const genuine = await get(raw + suffix);
    expect(genuine.statusCode, genuine.body).toBe(200);
    expect(status(genuine)).toBe('ssv_verified');
    expect(await h.store.read(tx => tx.get('ad_reward_attempts', attempt.attempt_id))).toMatchObject({ ssv_receipt: {
      reward_item: 'a+b café=coin', transaction_id: 'valid',
    } });
    h.clock.advance(24 * 3_600_000);
    expect(status(await get(raw.replace('a+b', 'a%2Bb') + suffix))).toBe('ssv_verified');
    expect(fetches).toBe(3);
  } finally { await h.close(); }
});

it.each(['memory', 'pglite'] as const)('%s accepts either verification method and returns 503 when key fetch fails', async store => {
  let fetches = 0;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const h = await createHarness({ store, overrides: {
    config: loadConfig({ NODE_ENV: 'test', ADMOB_SSV_VERIFY_SIGNATURE: 'true', ADMOB_SSV_SECRET: 'shared-secret' }),
    admobKeyProvider: async () => {
      fetches++;
      if (fetches === 1) throw new Error('key server unavailable');
      return new Map(fetches === 2 ? [['123', publicKey]] : [['456', publicKey]]);
    },
  } });
  try {
    const who = await h.guest();
    await addHarvests(h, who, 2);
    const attempt = await started(h, who);
    const raw = 'custom_data=' + encodeURIComponent(attempt.ssv_custom_data) + '&reward_item=coins%26tokens&transaction_id=rotation';
    const sig = sign('sha256', Buffer.from(decodeURIComponent(raw)), privateKey).toString('base64url');
    const signed = webhook + '?' + raw + '&signature=' + sig + '&key_id=456';
    expect((await h.app.inject({ method: 'GET', url: signed })).statusCode).toBe(503);
    const ping = await h.app.inject({ method: 'POST', url: webhook, headers: { 'X-AdMob-SSV-Secret': 'shared-secret' }, payload: {} });
    expect(status(ping)).toBe('ignored');
    expect(fetches).toBe(1);
    expect(status(await h.app.inject({ method: 'GET', url: signed, headers: {
      'X-AdMob-SSV-Secret': 'wrong-secret',
    } }))).toBe('ssv_verified');
    expect(fetches).toBe(3);
    expect(await h.store.read(tx => tx.get('ad_reward_attempts', attempt.attempt_id))).toMatchObject({ ssv_receipt: { reward_item: 'coins' } });
    expect((await h.app.inject({ method: 'GET', url: signed + '&custom_data=unsigned', headers: {
      'X-AdMob-SSV-Secret': 'shared-secret',
    } })).statusCode).toBe(400);
    const second = await started(h, who);
    const query = new URLSearchParams({
      custom_data: second.ssv_custom_data, reward_item: 'two words&transaction_id=note', transaction_id: 'secret-tx',
      signature: 'unverified', key_id: '456',
    });
    expect(status(await h.app.inject({ method: 'GET', url: webhook + '?' + query, headers: {
      'X-AdMob-SSV-Secret': 'shared-secret',
    } }))).toBe('ssv_verified');
    expect(await h.store.read(tx => tx.get('ad_reward_attempts', second.attempt_id))).toMatchObject({ ssv_receipt: {
      reward_item: 'two words&transaction_id=note', transaction_id: 'secret-tx',
    } });
    expect(fetches).toBe(3);
  } finally { await h.close(); }
});

it('fails closed in production without valid rewarded ad bindings and signature verification', async () => {
  const production = productionEnv;
  for (const ADMOB_AD_UNIT_MAP of [undefined, '', '   ', '{"harvest_bonus":"100"}',
    '{"harvest_bonus":"100","incubator_boost":"100","contract_fragment":"300","post_raid_shield":"400"}']) {
    expect(() => loadConfig({ ...production, ADMOB_AD_UNIT_MAP })).toThrow('ADMOB_AD_UNIT_MAP');
  }
  for (const ADMOB_SSV_VERIFY_SIGNATURE of [undefined, '', 'false']) {
    expect(() => loadConfig({ ...production, ADMOB_SSV_VERIFY_SIGNATURE })).toThrow('ADMOB_SSV_VERIFY_SIGNATURE');
  }
  expect(loadConfig({ ADMOB_AD_UNIT_MAP: '   ' }).admobAdUnitMap).toBeUndefined();
  expect(loadConfig(production).admobAdUnitMap?.size).toBe(6);
  expect(() => loadConfig({ ...production, ADMIN_API_KEY: 'short' })).toThrow('requires at least 32');
  expect(() => loadConfig({ ...production, ADMIN_API_KEY: production.JWT_SECRET })).toThrow('must be distinct');
  expect(() => loadConfig({ ...production, ADMIN_API_KEY: 'a'.repeat(32), ADMOB_SSV_SECRET: 'a'.repeat(32) })).toThrow('must be distinct');
  const h = await createHarness({ store: 'pglite', overrides: { config: loadConfig(production) } });
  try {
    expect((await h.app.inject({ method: 'GET', url: '/v1/admin/ad-rewards/unknown', headers: {
      'X-Admin-Api-Key': 'arbitrary',
    } })).statusCode).toBe(401);
  } finally { await h.close(); }
});

describe.each(['memory', 'pglite'] as const)('ad launch eligibility (%s)', store => {
  it('binds AdMob units before storing or admitting a receipt', async () => {
    const units = { harvest_bonus: ['ca-app-pub-123/100', '101'], incubator_boost: '200',
      contract_fragment: '300', post_raid_shield: '400', restock_peek: '500', shatter_seed: '600' };
    const config = loadConfig({ NODE_ENV: 'test', ADMOB_AD_UNIT_MAP: JSON.stringify(units) });
    const h = await createHarness({ store, overrides: { config } });
    try {
      const player = await h.guest();
      await addHarvests(h, player, 2);
      const first = await started(h, player);
      await complete(h, player, first);
      const report = (unit?: string) => h.app.inject({ method: 'POST', url: webhook, payload: {
        custom_data: first.ssv_custom_data, transaction_id: 'unit-check', ...(unit ? { ad_unit: unit } : {}),
      } });
      expect((await report()).json()).toEqual({ status: 'ignored' });
      expect((await report('200')).json()).toEqual({ status: 'ignored' });
      expect(await h.store.read(tx => tx.get('ad_reward_attempts', first.attempt_id))).toMatchObject({
        status: 'client_completed', ssv_receipt: null, granted_at: null,
      });
      expect(status(await report('100'))).toBe('granted');
      const second = await started(h, player);
      expect(status(await h.app.inject({ method: 'POST', url: webhook, payload: {
        custom_data: second.ssv_custom_data, transaction_id: 'unit-check-full', ad_unit: 'ca-app-pub-456/101',
      } }))).toBe('ssv_verified');
      for (const invalid of [{ ...units, extra: '500' }, { ...units, post_raid_shield: [] },
        { ...units, post_raid_shield: 'ca-app-pub-444/100' }, { harvest_bonus: '100' }]) {
        expect(() => loadConfig({ ADMOB_AD_UNIT_MAP: JSON.stringify(invalid) })).toThrow('Invalid ADMOB_AD_UNIT_MAP');
      }
    } finally { await h.close(); }
  });

  it('rejects Heirlooms and jackpots, binds one harvest, and retains invalid receipts', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const ftue = await h.authed(who, { method: 'POST', url: '/v1/ftue/claim', payload: {} });
      expect(ftue.statusCode, ftue.body).toBe(200);
      expect((await start(h, who)).json()).toMatchObject({ error: { code: 'AD_HARVEST_UNAVAILABLE' } });
      const [jackpot, ordinary] = await addHarvests(h, who, 2);
      await h.store.transaction(tx => tx.update('plants', jackpot!.id, {
        strikes: ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'], checks_used: WEATHER.maxStrikes,
      }));
      expect((await start(h, who, harvest, jackpot!.id)).statusCode).toBe(409);
      const old = await started(h, who, harvest, ordinary!.id);
      expect((await start(h, who, harvest, ordinary!.id)).statusCode).toBe(409);
      h.clock.advance(15 * 60_000);
      const current = await started(h, who);
      expect(status(await ssv(h, old))).toBe('expired');
      expect(await h.store.read(tx => tx.get('ad_reward_attempts', old.attempt_id))).toMatchObject({
        ssv_receipt: { transaction_id: old.attempt_id }, granted_at: null,
      });
      await complete(h, who, current);
      await h.store.transaction(tx => tx.update('plants', ordinary!.id, { state: 'PRESERVE' }));
      expect(status(await ssv(h, current))).toBe('expired');
      expect(await reconcileMissedAdRewards(h.deps, h.clock.now() + 60_000)).toBe(0);
      const [delayed] = await addHarvests(h, who);
      const eligible = await started(h, who, harvest, delayed!.id);
      await complete(h, who, eligible);
      h.clock.advance(24 * 3_600_000);
      expect(status(await ssv(h, eligible))).toBe('granted');
      expect((await start(h, who, harvest, delayed!.id)).statusCode).toBe(409);
      const [legacy] = await addHarvests(h, who);
      const noBinding = await started(h, who, harvest, legacy!.id);
      await h.store.transaction(tx => tx.update('ad_reward_attempts', noBinding.attempt_id, {
        reward_payload: { intended: { kind: 'suncoins', amount: coins }, actual: null },
      }));
      await ssv(h, noBinding);
      h.clock.advance(60_000);
      expect(await reconcileMissedAdRewards(h.deps, h.clock.now())).toBe(0);
      expect(await h.store.read(tx => tx.get('ad_reward_attempts', noBinding.attempt_id))).toMatchObject({
        status: 'expired', ssv_receipt: { transaction_id: noBinding.attempt_id }, granted_at: null,
      });
    } finally { await h.close(); }
  });
});
