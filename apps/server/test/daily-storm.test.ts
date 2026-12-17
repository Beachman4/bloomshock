import { createHmac } from 'node:crypto';
import { DAILY_STORM, dailyStormForecast, utcDay } from '@bloomshock/engine';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { bootstrapSeasonOne } from '../src/services/seasons.js';
import { dailyStormJobs, rankedDevice } from '../src/services/daily-storm.js';
import { createHarness, productionEnv, TestClock } from './support.js';
import type { Guest } from './support.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;
const runMs = DAILY_STORM.totalSeconds * 1_000;
const placementMs = DAILY_STORM.placementSeconds * 1_000;

async function named(h: Harness, handle: string): Promise<Guest> {
  const guest = await h.guest();
  const result = await h.authed(guest, { method: 'POST', url: '/v1/profile/handle', payload: { handle } });
  expect(result.statusCode, result.body).toBe(200);
  const tutorial = await h.authed(guest, { method: 'POST', url: '/v1/ftue/claim', payload: {} });
  expect(tutorial.statusCode, tutorial.body).toBe(200);
  expect((await h.authed(guest, { method: 'GET', url: '/v1/sync/delta' })).statusCode).toBe(200);
  h.clock.advance(91_000);
  const foreground = await h.authed(guest, { method: 'GET', url: '/v1/sync/delta' });
  expect(foreground.statusCode, foreground.body).toBe(200);
  return guest;
}

for (const store of ['memory', 'pglite'] as const) describe('Daily Storm on ' + store, () => {
  it('consumes a ranked reveal and locks placement at the exact cutoff', async () => {
    const h = await createHarness({ store });
    try {
      const guest = await named(h, 'StormReader');
      const post = (path: string, payload: object = {}) => h.authed(guest, { method: 'POST', url: '/v1/daily-storm/' + path, payload });
      const start = h.clock.now();
      const reveal = await post('reveal');
      expect(reveal.statusCode, reveal.body).toBe(200);
      const attemptId = reveal.json<{ attemptId: string }>().attemptId;
      const day = utcDay(start);
      const stored = await h.store.read(tx => tx.get('daily_storm_days', day));
      expect(reveal.body).not.toContain(stored!.seed);
      expect(reveal.json()).toMatchObject({ placementEndsAtMs: start + placementMs, phase: 'placement' });
      expect((await post('reveal')).json()).toMatchObject({ error: { code: 'ATTEMPT_UNAVAILABLE' } });
      h.clock.advance(placementMs - 1);
      const placed = await post('placement', { attemptId, placements: [{ pieceId: 'flora-1', cell: 0 }] });
      expect(placed.statusCode, placed.body).toBe(200);
      h.clock.advance(1);
      expect((await post('placement', { attemptId, placements: [] })).json()).toMatchObject({ error: { code: 'PLACEMENT_CLOSED' } });
      const locked = await post('submit', { attemptId });
      expect(locked.json()).toMatchObject({ submittedAtMs: start + placementMs, phase: 'decision' });
      expect(locked.json<{ board: { pieces: unknown[] } }>().board.pieces).toHaveLength(1);
      const decision = await post('decide', { attemptId, cell: 0, choice: 'hold' });
      expect(decision.statusCode, decision.body).toBe(200);
      h.clock.set(start + runMs);
      const finished = await post('submit', { attemptId });
      expect(finished.statusCode, finished.body).toBe(200);
      expect(finished.json()).toMatchObject({ phase: 'complete', streak: 1, result: { percentile: null, share: expect.stringContaining('% vs par)') } });
      expect((await post('submit', { attemptId })).body).toEqual(finished.body);
      const events = await h.store.read(tx => tx.find('telemetry_events', { event: 'daily_storm_completed' }));
      expect(events).toHaveLength(1);
    } finally { await h.close(); }
  }, 30_000);

  it('sweeps a disconnected run, including across midnight and a new reveal', async () => {
    const midnight = 21_000 * 86_400_000;
    const start = midnight - 45_000;
    const h = await createHarness({ store, clock: new TestClock(start - 91_000) });
    try {
      const guest = await named(h, 'MidnightGarden');
      const post = (path: string, payload = {}) => h.authed(guest, { method: 'POST', url: '/v1/daily-storm/' + path, payload });
      const previous = (await post('reveal')).json<{ attemptId: string }>().attemptId;
      const placement = await post('placement', { attemptId: previous, placements: [{ pieceId: 'titan-1', cell: 5 }] });
      expect(placement.statusCode, placement.body).toBe(200);
      h.clock.set(start + placementMs + DAILY_STORM.decisionSeconds * 1_000);
      await dailyStormJobs[0]!.run(h.deps);
      expect(await h.store.read(tx => tx.get('daily_storm_attempts', previous))).toMatchObject({
        submitted_at: start + placementMs, finished_at: null, storms: [expect.anything()],
      });
      h.clock.set(midnight);
      const today = await post('reveal');
      expect(today.statusCode, today.body).toBe(200);
      const todayId = today.json<{ attemptId: string }>().attemptId;
      expect((await h.app.inject('/v1/daily-storm/yesterday')).statusCode).toBe(409);
      h.clock.set(start + runMs);
      await dailyStormJobs[0]!.run(h.deps);
      const yesterday = await h.app.inject('/v1/daily-storm/yesterday?day=21000');
      expect(yesterday.statusCode, yesterday.body).toBe(200);
      const demo = yesterday.json<{ day: number; seed: string; forecast: unknown; ranked: boolean }>();
      expect(demo).toMatchObject({ day: 20_999, ranked: false, forecast: dailyStormForecast(demo.seed) });
      expect(yesterday.body).not.toContain((await h.store.read(tx => tx.get('daily_storm_days', 21_000)))!.seed);
      const final = await h.authed(guest, { method: 'GET', url: '/v1/daily-storm/attempt?attemptId=' + previous });
      expect(final.json()).toMatchObject({ finishedAtMs: start + runMs, streak: 1, result: { score: expect.any(Number) } });
      for (let repeat = 0; repeat < 2; repeat++) expect((await post('reveal', { mode: 'practice', day: 20_999 })).statusCode).toBe(200);
      expect((await post('reveal', { mode: 'practice', day: 21_000 })).statusCode).toBe(409);
      h.clock.set(midnight + runMs);
      const current = await post('submit', { attemptId: todayId });
      expect(current.json()).toMatchObject({ phase: 'complete', streak: 2, longestStreak: 2 });
    } finally { await h.close(); }
  }, 30_000);
});

it('keeps the share and replay on the original season-relative day after midnight', async () => {
  const h = await createHarness();
  try {
    const guest = await named(h, 'ShareCalendar');
    const utc = utcDay(h.clock.now());
    await bootstrapSeasonOne(h.store, h.clock.now(), (utc - 40) * 86_400_000);
    const post = (path: string, payload: object = {}) =>
      h.authed(guest, { method: 'POST', url: '/v1/daily-storm/' + path, payload });
    const reveal = await post('reveal');
    expect(reveal.statusCode, reveal.body).toBe(200);
    const { attemptId } = reveal.json<{ attemptId: string }>();
    h.clock.set((utc + 1) * 86_400_000 + runMs);
    const share = await post('share', { attemptId });
    expect(share.statusCode, share.body).toBe(200);
    const { shareCode } = share.json<{ shareCode: string }>();
    expect(share.json()).toMatchObject({ dayNumber: 41, utcDay: utc, shareUrl: '/d/41/' + shareCode,
      share: expect.stringContaining('Bloomshock Daily Storm #41') });
    expect(share.json().share).toContain('https://bloomshock.the9grounds.com/d/41/' + shareCode);
    const replay = await h.app.inject('/v1/public/replay/' + shareCode);
    expect(replay.json()).toMatchObject({ dayNumber: 41, utcDay: utc, dailyStormUrl: '/d/41/' + shareCode });
  } finally { await h.close(); }
});

it('publishes percentiles only at 200 entrants after close', async () => {
  const h = await createHarness();
  try {
    const guest = await named(h, 'ParGrower');
    const now = h.clock.now();
    const day = utcDay(now);
    const post = (path: string, payload = {}) => h.authed(guest, { method: 'POST', url: '/v1/daily-storm/' + path, payload });
    const start = await post('reveal');
    expect(start.statusCode, start.body).toBe(200);
    h.clock.advance(runMs);
    expect((await post('submit')).statusCode).toBe(200);
    const addEntrants = (first: number, end: number) => h.store.transaction(async tx => {
      for (let index = first; index < end; index++) {
        const id = 'competitor-' + index;
        await tx.insert('accounts', { id, invite_code: id, created_at: now });
        await tx.insert('daily_storm_attempts', { id, account_id: id, day, ranked: true, revealed_at: now, updated_at: now + runMs,
          submitted_at: now + placementMs, finished_at: now + runMs, board: {}, placement: {}, pending: {}, storms: [],
          score: 0, realized_appraisal: 0, medal: 'No Medal' });
      }
    });
    await addEntrants(1, 199);
    const leaderboard = () => h.app.inject('/v1/daily-storm/leaderboard?day=' + day);
    expect((await leaderboard()).json()).toMatchObject({ closed: false, entries: [] });
    h.clock.set((day + 1) * 86_400_000);
    expect((await leaderboard()).json()).toMatchObject({ closed: true, entrants: 199, entries: [{ percentile: null }] });
    await addEntrants(199, 200);
    expect((await leaderboard()).json()).toMatchObject({ entrants: 200, entries: [{ handle: 'ParGrower', percentile: 100 }] });
    const submitted = await post('submit');
    expect(submitted.json()).toMatchObject({ result: { percentile: 100, share: expect.stringContaining('Matched or beat 100% of players') } });
    const attemptId = submitted.json<{ attemptId: string }>().attemptId;
    for (let index = 0; index < 2; index++) expect((await post('share', { attemptId })).statusCode).toBe(200);
    expect(await h.store.read(tx => tx.find('telemetry_events', { event: 'daily_storm_shared' }))).toHaveLength(1);
  } finally { await h.close(); }
}, 30_000);

it('locks a verified device once per day across accounts and rejects missing attestations', async () => {
  const h = await createHarness({ overrides: {
    config: loadConfig({ NODE_ENV: 'test', DAILY_STORM_REQUIRE_ATTESTATION: 'true' }),
    verifyDailyStormDevice: async (_account, proof) => proof === 'trusted-proof' ? 'same-physical-device' : null,
  } });
  try {
    const first = await named(h, 'FirstStorm');
    const second = await named(h, 'SecondStorm');
    const reveal = (who: Guest, attestation?: string) => h.authed(who, { method: 'POST', url: '/v1/daily-storm/reveal',
      payload: { ...(attestation ? { attestation } : {}) } });
    expect((await reveal(first)).statusCode).toBe(403);
    expect((await reveal(first, 'trusted-proof')).statusCode).toBe(200);
    expect((await reveal(second, 'trusted-proof')).json()).toMatchObject({ error: { code: 'ATTEMPT_UNAVAILABLE' } });
  } finally { await h.close(); }
}, 30_000);

it('accepts missing optional proof, persists unattested attempts, and rejects supplied invalid proof', async () => {
  const h = await createHarness({ overrides: { verifyDailyStormDevice: async () => null } });
  try {
    const guest = await named(h, 'UnattestedStorm');
    const reveal = (payload: object) => h.authed(guest, { method: 'POST', url: '/v1/daily-storm/reveal', payload });
    expect((await reveal({ attestation: 'invalid' })).statusCode).toBe(403);
    expect((await reveal({})).statusCode).toBe(200);
    expect(await h.store.read(tx => tx.find('daily_storm_attempts', { account_id: guest.accountId })))
      .toMatchObject([{ ranked: true, ranked_device_hash: null }]);

    const config = loadConfig(productionEnv);
    const { verifyDailyStormDevice: _, ...deps } = h.deps;
    await expect(rankedDevice({ ...deps, config }, guest.accountId, undefined)).resolves.toBeNull();
  } finally { await h.close(); }
});

it('accepts account-bound gateway assertions in the header or body with ranked enforcement enabled', async () => {
  const secret = 'signed-device-gateway-test-secret-01';
  const config = loadConfig({ NODE_ENV: 'test', DAILY_STORM_REQUIRE_ATTESTATION: 'true', DAILY_STORM_ATTESTATION_SECRET: secret });
  const h = await createHarness({ overrides: { config } });
  try {
    const first = await named(h, 'HeaderAttested');
    const second = await named(h, 'BodyAttested');
    const proof = (who: Guest, deviceId: string) => {
      const message = Buffer.from(JSON.stringify({ accountId: who.accountId, deviceId,
        expiresAtMs: h.clock.now() + 60_000 })).toString('base64url');
      return message + '.' + createHmac('sha256', secret).update(message).digest('base64url');
    };
    const header = (who: Guest, token: string) => h.authed(who, { method: 'POST', url: '/v1/daily-storm/reveal',
      headers: { 'x-device-attestation': token } });
    expect((await header(second, proof(first, 'same'))).statusCode).toBe(403);
    expect((await header(first, proof(first, 'header'))).statusCode).toBe(200);
    const fromBody = await h.authed(second, { method: 'POST', url: '/v1/daily-storm/reveal',
      payload: { attestation: ' ' + proof(second, 'body') + ' ' } });
    expect(fromBody.statusCode, fromBody.body).toBe(200);
  } finally { await h.close(); }
});

it('authenticates challenge and exchange, then accepts only a gateway assertion for that account', async () => {
  const secret = 'signed-device-gateway-test-secret-01';
  const gateway = 'https://gateway.bloomshock.test';
  const h = await createHarness({ overrides: { config: loadConfig({ NODE_ENV: 'test',
    DAILY_STORM_ATTESTATION_SECRET: secret, DAILY_STORM_ATTESTATION_GATEWAY_URL: gateway,
    DAILY_STORM_REQUIRE_ATTESTATION: 'true',
  }) } });
  const upstream = vi.spyOn(globalThis, 'fetch');
  try {
    const who = await named(h, 'GatewayStorm');
    const other = await h.guest();
    const challenge = '/v1/attestation/challenge';
    const exchange = '/v1/attestation/exchange';
    const post = (url: string, payload: object, guest = who) => h.authed(guest, { method: 'POST', url, payload });
    const evidence = { platform: 'android', challenge: 'session-challenge', integrityToken: 'platform-evidence' };
    expect((await h.app.inject({ method: 'POST', url: challenge, payload: {} })).statusCode).toBe(401);
    expect((await post(exchange, { ...evidence, platform: 'ios' })).statusCode).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
    upstream.mockResolvedValueOnce(Response.json({ challenge: evidence.challenge }));
    expect((await post(challenge, {})).json()).toEqual({ challenge: evidence.challenge });
    expect(upstream).toHaveBeenLastCalledWith(new URL('/v1/daily-storm/attestation/challenge', gateway),
      expect.objectContaining({ headers: { authorization: `Bearer ${who.token}`, 'content-type': 'application/json' }, redirect: 'error' }));

    const message = Buffer.from(JSON.stringify({ accountId: who.accountId, deviceId: 'verified-device',
      expiresAtMs: h.clock.now() + 60_000 })).toString('base64url');
    const attestation = message + '.' + createHmac('sha256', secret).update(message).digest('base64url');
    upstream.mockResolvedValueOnce(Response.json({ attestation }));
    expect((await post(exchange, evidence, other)).statusCode).toBe(403);
    upstream.mockResolvedValueOnce(Response.json({ attestation }));
    expect((await post(exchange, evidence)).json()).toEqual({ attestation });
    expect(upstream).toHaveBeenLastCalledWith(new URL('/v1/daily-storm/attestation', gateway),
      expect.objectContaining({ body: JSON.stringify(evidence) }));
    expect((await post('/v1/daily-storm/reveal', { attestation })).statusCode).toBe(200);

    upstream.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect((await post(challenge, {})).statusCode).toBe(503);
  } finally {
    upstream.mockRestore();
    await h.close();
  }
});
