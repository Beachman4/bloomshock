import { tmpdir } from 'node:os';
import { loadConfig } from '../src/config.js';
import { describe, expect, it } from 'vitest';
import { addBed } from '../src/services/accounts.js';
import { processReplayExports } from '../src/services/replay-exports.js';
import { weatherEpochId } from '../src/services/weather.js';
import { enableRaidAccount, seedSeason, testDay } from './raid-fixture.js';
import { createHarness } from './support.js';

describe.each(['memory', 'pglite'] as const)('launch endpoints (%s)', store => {
  it('records hold-dare and invite install-link clicks through both web telemetry endpoints', async () => {
    const h = await createHarness({ store });
    try {
      for (const url of ['/v1/public/web-events', '/v1/telemetry/web']) {
        for (const artifact_type of ['hold_dare', 'invite']) {
          const response = await h.app.inject({ method: 'POST', url, payload: {
            anon_web_id: 'browser', share_code: 'link', artifact_type, channel: 'web', event: 'install_from_share',
          } });
          expect(response.statusCode, response.body).toBe(204);
          expect(response.body).toBe('');
        }
      }
      const rows = await h.store.read(tx => tx.find('telemetry_events', { event: 'install_from_share' }));
      expect(rows).toHaveLength(4);
      expect(rows).toEqual(expect.arrayContaining(['hold_dare', 'invite'].map(artifact_type =>
        expect.objectContaining({ family: 'web', payload: expect.objectContaining({ artifact_type }) }))));
    } finally { await h.close(); }
  }, 20_000);

  it('validates and deduplicates client telemetry without accepting server facts', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const other = await h.guest();
      const base = { account_id: who.accountId, cohort_id: 'forged', ts_ms: h.clock.now(), tx_id: 'request',
        config_version: 'test-v1', balance_delta: [] };
      const event = { ...base, event: 'tutorial_step', properties: { step: 1 } };
      const send = (events: unknown[]) => h.authed(who, { method: 'POST', url: '/v1/telemetry', payload: { events } });
      const batch = [event, null, { ...event, account_id: other.accountId }, { ...event, properties: { step: -1 } },
        { ...event, balance_delta: [{ currency: 'suncoins', amount: 10 }] },
        { ...base, event: 'first_mutation', properties: { plant_id: 'fruit', reaction: 'conducted' } },
        { ...base, event: 'tutorial_completed', properties: { duration_ms: 100 } },
        { ...base, event: 'daily_storm_shared', properties: { day: 1, share_code: 'code' } }];
      expect((await send(batch)).json()).toEqual({ accepted: 1, rejected: 7 });
      expect((await send([{ properties: { step: 1 }, event: 'tutorial_step', ...base, cohort_id: 'different' }])).json())
        .toEqual({ accepted: 1, rejected: 0 });
      expect((await send(Array(101).fill(event))).statusCode).toBe(400);
      const account = await h.store.read(tx => tx.get('accounts', who.accountId));
      expect(await h.store.read(tx => tx.find('telemetry_events', { account_id: who.accountId }))).toMatchObject([
        { event: 'tutorial_step', payload: { cohort_id: account!.cohort_id } },
      ]);
    } finally { await h.close(); }
  }, 20_000);

  it('rejects individual telemetry events containing strings that JSONB cannot store', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const event = { account_id: who.accountId, cohort_id: 'client', ts_ms: h.clock.now(), tx_id: 'request',
        config_version: 'test-v1', balance_delta: [], event: 'share_artifact_exported', properties: { artifact_type: '🌱' } };
      const response = await h.authed(who, { method: 'POST', url: '/v1/telemetry', payload: { events: [
        { ...event, tx_id: 'a\u0000b' },
        { ...event, properties: { artifact_type: 'a\ud800b' } },
        { ...event, properties: { artifact_type: 'a\udc00b' } },
        { ...event, cohort_id: 'a\u0000b' },
        event,
      ] } });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({ accepted: 1, rejected: 4 });
      const rows = await h.store.read(tx => tx.find('telemetry_events', { account_id: who.accountId }));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ payload: { properties: { artifact_type: '🌱' } } });
    } finally { await h.close(); }
  }, 20_000);

  it('moves growing support and overlapping Titan footprints, with durable idempotency and bed settings', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const foreign = await h.guest();
      const now = h.clock.now();
      await enableRaidAccount(h.store, who, now);
      const move = (plantId: string, targetBedId: string, key = h.deps.ids.next()) =>
        h.authed(who, { method: 'POST', url: '/v1/garden/move', headers: { 'Idempotency-Key': key },
          payload: { plantId, targetBedId } });
      const beds = await h.store.transaction(async tx => {
        const result = (await tx.find('beds', { account_id: who.accountId }, { orderBy: [['number', 'asc']] })).map(row => row.id);
        for (let n = 3; n <= 12; n++) result.push(await addBed(tx, who.accountId, n, now));
        const [starter] = await tx.find('plants', { account_id: who.accountId });
        await tx.delete('plant_cells', { plant_id: starter!.id, bed_id: starter!.bed_id });
        await tx.update('plants', starter!.id, { state: 'HARVEST', terminal_at: now });
        await tx.update('beds', result[1]!, { overnight_risk_hold: true });
        await tx.update('accounts', who.accountId, { lantern_bed_id: result[1]! });
        await tx.insert('plants', { id: 'titan', account_id: who.accountId, bed_id: result[0]!, kind: 'titan',
          rarity: 'epic', species_id: 'sp_epic_01', base_value: 120, weight_grams: 1_000, planted_at: now,
          ready_at: now + 60_000, strikes: ['rain', 'lightning', 'blood_moon'], checks_used: 3 });
        for (const index of [0, 1, 2, 3]) await tx.insert('plant_cells', { plant_id: 'titan', bed_id: result[index]! });
        await tx.insert('plants', { id: 'fern', account_id: who.accountId, bed_id: result[5]!, kind: 'mist_fern',
          rarity: 'common', species_id: 'sp_fern', base_value: 120, weight_grams: 1_000, planted_at: now, ready_at: now + 60_000 });
        await tx.insert('plant_cells', { plant_id: 'fern', bed_id: result[5]! });
        await tx.insert('plants', { id: 'reed', account_id: who.accountId, bed_id: result[10]!, kind: 'copper_reed',
          rarity: 'common', species_id: 'sp_reed', base_value: 120, weight_grams: 1_000, planted_at: now,
          ready_at: now + 60_000, redirect: 'W' });
        await tx.insert('plant_cells', { plant_id: 'reed', bed_id: result[10]! });
        return result;
      });
      expect((await move('titan', beds[4]!)).json()).toMatchObject({ error: { code: 'BED_UNAVAILABLE' } });
      expect((await move('titan', beds[5]!)).json()).toMatchObject({ error: { code: 'BED_UNAVAILABLE' } });
      const shifted = await move('titan', beds[1]!, 'shift');
      expect(shifted.statusCode, shifted.body).toBe(200);
      expect(shifted.json()).toMatchObject({ plantId: 'titan', cells: [1, 2, 5, 6], overnightRiskHold: true });
      expect((await move('titan', beds[1]!, 'shift')).json()).toEqual(shifted.json());
      expect(await h.store.read(tx => tx.get('plants', 'titan'))).toMatchObject({ lantern_frame: true });
      expect((await move('titan', beds[1]!)).json()).toEqual(shifted.json());
      expect((await move('titan', beds[0]!)).json()).toMatchObject({ cells: [0, 1, 4, 5], overnightRiskHold: false });
      expect((await move('titan', beds[8]!)).json()).toMatchObject({ error: { code: 'BED_UNAVAILABLE' } });
      expect((await move('fern', beds[4]!)).json()).toMatchObject({ kind: 'mist_fern', cells: [2] });
      expect((await move('fern', beds[5]!)).json()).toMatchObject({ cells: [3] });
      expect((await move('fern', foreign.accountId + ':bed:01')).json()).toMatchObject({ error: { code: 'BED_UNAVAILABLE' } });
      const reed = await move('reed', beds[11]!);
      expect(reed.statusCode, reed.body).toBe(200);
      expect(reed.json()).toMatchObject({ kind: 'copper_reed', redirect: 'W' });
      expect(await h.store.read(tx => tx.get('plants', 'reed'))).toMatchObject({ bed_id: beds[11], redirect: 'W' });
      await h.store.transaction(async tx => {
        await tx.update('plants', 'titan', { state: 'COMMITTED' });
      });
      expect((await move('titan', beds[1]!)).json()).toMatchObject({ error: { code: 'PLANT_COMMITTED' } });
      await h.store.transaction(async tx => {
        await tx.update('plants', 'titan', { state: 'LOCKED' });
        await tx.insert('offline_queue', { id: 'queued', account_id: who.accountId, plant_id: 'titan',
          epoch_id: weatherEpochId(now), position: 0, cell: 0, source: 'weather', weather: 'frost' });
      });
      expect((await move('titan', beds[1]!)).json()).toMatchObject({ error: { code: 'QUEUED_STRIKE_PENDING' } });
      await h.store.transaction(tx => tx.delete('offline_queue', 'queued'));
      expect((await move('titan', beds[1]!)).json()).toMatchObject({ state: 'LOCKED', cells: [1, 2, 5, 6] });
      const delta = await h.authed(who, { method: 'GET', url: '/v1/sync/delta' });
      expect(delta.json()).toMatchObject({ garden: { plants: expect.arrayContaining([
        expect.objectContaining({ plantId: 'fern', cells: [3] }),
      ]) }, events: expect.arrayContaining([expect.objectContaining({ topic: 'garden.moved' })]) });
    } finally { await h.close(); }
  }, 20_000);

  it('syncs bottled weather and Dome trophies including a seller-owned auction specimen', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const seller = await h.guest();
      const now = h.clock.now();
      const ftue = await h.authed(who, { method: 'POST', url: '/v1/ftue/claim', payload: {} });
      expect(ftue.statusCode, ftue.body).toBe(200);
      await h.store.transaction(async tx => {
        await tx.insert('bottle_state', { account_id: who.accountId, weather: 'rain', expires_at: now + 1 });
        for (const [id, owner, state, provenance, retired] of [
          ['preserved', who, 'PRESERVE', 'earned', null], ['harvested', who, 'HARVEST', 'earned', null],
          ['auction', seller, 'HARVEST', 'auction_purchase', null], ['retired', who, 'PRESERVE', 'earned', now],
        ] as const) {
          const bed = owner.accountId + ':bed:01';
          await tx.insert('plants', { id, kind: 'flora', state, account_id: owner.accountId, bed_id: bed,
            rarity: 'rare', species_id: 'sp_rare_01', weight_grams: 2_000, base_value: 150,
            planted_at: now, ready_at: now, terminal_at: now, strikes: ['rain', 'lightning'], checks_used: 2, good_reactions: 1 });
          await tx.insert('trophies', { id: id + '-trophy', account_id: who.accountId, plant_id: id, species_id: 'sp_rare_01',
            appraisal: 1_000, provenance, tradeable: false, ladder_eligible: false, created_at: now, retired_at: retired });
        }
      });
      const sync = () => h.authed(who, { method: 'GET', url: '/v1/sync/delta' });
      expect((await sync()).json()).toMatchObject({ bottledStorm: { weather: 'rain', expiresAtMs: now + 1 },
        ownedTrophies: expect.arrayContaining([
          expect.objectContaining({ provenance: 'heirloom', rarity: null, weightGrams: null, strikes: [], reactions: [] }),
          expect.objectContaining({ trophyId: 'preserved-trophy', reactions: ['conducted'], goodReactions: 1 }),
          expect.objectContaining({ trophyId: 'auction-trophy', rarity: 'rare', weightGrams: 2_000 }),
        ]) });
      h.clock.advance(1);
      const expired = (await sync()).json();
      expect(expired.bottledStorm).toBeNull();
      expect(expired.ownedTrophies).toHaveLength(3);
    } finally { await h.close(); }
  }, 20_000);

  it('computes current season free tiers and suppresses the owned pass offer', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const now = h.clock.now();
      const me = async () => (await h.authed(who, { method: 'GET', url: '/v1/me' })).json();
      expect(await me()).toMatchObject({ seasonEndMs: null, freeTrackTier: 0, offerEligibility: { seasonPass: false } });
      const season = await seedSeason(h.deps);
      await h.store.transaction(async tx => {
        for (let window_id = 0; window_id <= 5; window_id++) await tx.insert('daily_contracts', {
          account_id: who.accountId, window_id, harvests: 4, completed_at: window_id ? now : now - testDay - 1,
        });
      });
      expect(await me()).toMatchObject({ seasonEndMs: now + 29 * testDay, freeTrackTier: 5, offerEligibility: { seasonPass: true } });
      await h.store.transaction(async tx => {
        for (let window_id = 6; window_id <= 51; window_id++) await tx.insert('daily_contracts', {
          account_id: who.accountId, window_id, harvests: 4, completed_at: now,
        });
        await tx.update('accounts', who.accountId, { season_pass_id: season });
      });
      expect(await me()).toMatchObject({ freeTrackTier: 50, offerEligibility: { seasonPass: false } });
    } finally { await h.close(); }
  }, 20_000);

  it('queues, deduplicates, fails, requeues and renders exports under UTC quota and share rules', async () => {
    let available = false;
    let renders = 0;
    const h = await createHarness({ store, overrides: {
      config: loadConfig({ NODE_ENV: 'test', REPLAY_STORAGE_DIR: tmpdir() }),
      replayFfmpegProbe: () => available,
      replayRenderer: async () => ++renders === 1 ? 'http://unsafe.test/video' : 'https://media.test/replay.mp4',
    } });
    try {
      const who = await h.guest();
      const other = await h.guest();
      const root = '/v1/replays/export';
      for (const id of ['a%00b', 'a%2Fb', 'a%ED%A0%80b', 'a%b', 'a'.repeat(101), 'id-99999999']) {
        const response = await h.app.inject({ method: 'GET', url: root + '/' + id });
        expect(response.statusCode, response.body).toBe(404);
        expect(response.json()).toMatchObject({ error: { code: 'REPLAY_NOT_FOUND' } });
      }
      const caps = async () => (await h.authed(who, { method: 'GET', url: root + '/capabilities' })).json();
      const log = (index: number) => JSON.stringify([1, 2, 2, 'player', index, [], [[0, 0, 1, 0, 0]]]);
      const post = (strikeLog: string, frames = 180) => h.authed(who, { method: 'POST', url: root,
        payload: { strikeLog, frames, fps: 30, width: 720, height: 1280, peakBytesExclusive: 16 * 1024 ** 2,
          videoCodec: 'h264', audioCodec: 'aac' } });
      expect(await caps()).toMatchObject({ available: false, format: 'mp4', remainingToday: 3, reason: expect.any(String) });
      expect((await post(log(1))).statusCode).toBe(503);
      expect(await h.store.read(tx => tx.find('replay_exports', {}))).toEqual([]);
      available = true;
      h.clock.advance(30_000);
      expect(await caps()).toMatchObject({ available: true, remainingToday: 3 });
      expect((await post(log(1), 240)).statusCode).toBe(400);
      expect((await post('[1,4,2,"player",0,[],[[]]]')).statusCode).toBe(400);
      const [a, b] = await Promise.all([post(log(1)), post(log(1))]);
      expect(a.statusCode, a.body).toBe(200);
      const job = a.json();
      expect(b.json()).toEqual(job);
      expect(job).toMatchObject({ status: 'queued', replayId: expect.stringMatching(/^[a-f0-9]{64}$/) });
      expect(await caps()).toMatchObject({ remainingToday: 2 });
      const path = root + '/' + job.jobId;
      const shared = () => h.app.inject({ method: 'GET', url: path + '?code=' + job.shareCode });
      expect((await h.app.inject({ method: 'GET', url: path + '?code=wrong' })).statusCode).toBe(404);
      expect((await h.authed(other, { method: 'GET', url: path })).statusCode).toBe(404);
      await Promise.all([processReplayExports(h.deps), processReplayExports(h.deps)]);
      expect(renders).toBe(1);
      expect((await shared()).json()).toMatchObject({ status: 'failed', error: 'REPLAY_RENDER_FAILED' });
      expect((await post(log(1))).json()).toEqual(job);
      await processReplayExports(h.deps);
      expect((await shared()).json()).toMatchObject({ status: 'ready', downloadUrl: 'https://media.test/replay.mp4',
        uri: 'https://media.test/replay.mp4', width: 720, height: 1280, fps: 30 });
      expect((await post(log(2))).statusCode).toBe(200);
      expect((await post(log(3))).statusCode).toBe(429);
      expect((await post(log(1))).json()).toMatchObject({ status: 'ready', jobId: job.jobId });
      await h.store.transaction(tx => tx.update('accounts', who.accountId, { privacy_enabled: true }));
      expect((await shared()).statusCode).toBe(404);
      expect((await h.authed(who, { method: 'GET', url: path })).statusCode).toBe(200);
      const queued = (await h.store.read(tx => tx.find('replay_exports', { status: 'queued' })))[0]!;
      await h.store.transaction(tx => tx.update('replay_exports', queued.id, {
        lease_token: 'crashed', available_at: h.clock.now() - 1, attempts: 3,
      }));
      await processReplayExports(h.deps);
      expect(await h.store.read(tx => tx.get('replay_exports', queued.id))).toMatchObject({
        status: 'failed', error: 'REPLAY_RENDER_TIMEOUT', lease_token: null,
      });
      h.clock.advance(testDay);
      expect((await post(log(3))).statusCode).toBe(200);
      await h.store.transaction(tx => tx.update('accounts', who.accountId, { privacy_enabled: false, ejected_at: h.clock.now() }));
      expect((await shared()).statusCode).toBe(404);
      expect((await h.authed(who, { method: 'GET', url: path })).statusCode).toBe(404);
    } finally { await h.close(); }
  }, 20_000);
});

