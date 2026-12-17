import { createHmac } from 'node:crypto';
import { utcDay } from '@bloomshock/engine';
import { expect, it } from 'vitest';
import { bootstrapSeasonOne } from '../src/services/seasons.js';
import { createHarness } from './support.js';

it('serves five SOS states and routes expiry to the archived demo', async () => {
  const h = await createHarness();
  try {
    const defender = await h.guest();
    const attacker = await h.guest();
    const now = h.clock.now();
    const day = utcDay(now);
    await bootstrapSeasonOne(h.store, now, (day - 40) * 86_400_000);
    const token = 'public-sos-token';
    const hash = createHmac('sha256', h.deps.config.serverSecret).update('sos-link\0').update(token).digest('base64url');
    await h.store.transaction(async tx => {
      const [plant] = await tx.find('plants', { account_id: defender.accountId });
      await tx.insert('raids', { id: 'public-raid', attacker_id: attacker.accountId, defender_id: defender.accountId,
        plant_id: plant!.id, locked_at: now, commit_at: now + 600_000, base_reserve: 20, lantern_escrow: 0 });
      await tx.insert('sos_tokens', { id: 'public-sos', token_hash: hash, defender_id: defender.accountId,
        created_at: now, expires_at: now + 1_200_000 });
    });
    const get = () => h.app.inject('/v1/public/sos/' + token);
    expect((await get()).json()).toMatchObject({ state: 'armed' });
    await h.store.transaction(tx => tx.update('sos_tokens', 'public-sos', { raid_id: 'public-raid' }));
    const live = await get();
    expect(live.json()).toMatchObject({ state: 'live', commitAtMs: now + 600_000 });
    expect(live.body).not.toContain(defender.accountId);
    expect(live.body).not.toContain(attacker.accountId);
    await h.store.transaction(tx => tx.update('raids', 'public-raid', { extended: true }));
    expect((await get()).json()).toMatchObject({ state: 'saved' });
    await h.store.transaction(tx => tx.update('raids', 'public-raid', { state: 'COMMITTED' }));
    expect((await get()).json()).toMatchObject({ state: 'raided' });
    h.clock.advance(1_200_000);
    const expired = await get();
    expect(expired.json()).toMatchObject({ state: 'expired', dailyStormApi: '/v1/daily-storm/yesterday',
      dailyStormDayNumber: 41, dailyStormUtcDay: day, dailyStormUrl: '/d/41/' + token });
    expect((await h.app.inject('/v1/daily-storm/yesterday')).statusCode).toBe(200);
  } finally { await h.close(); }
}, 30_000);

it('projects replay metadata and blocks private views without exposing private data in the log', async () => {
  const h = await createHarness();
  try {
    const owner = await h.guest();
    const viewer = await h.guest();
    await h.authed(owner, { method: 'POST', url: '/v1/profile/handle', payload: { handle: 'ReplayGrower' } });
    await h.store.transaction(tx => tx.insert('share_replays', {
      code: 'replay-public', account_id: owner.accountId, kind: 'harvest', created_at: h.clock.now(),
      media_url: '/media/replay.mp4', event_log: { speciesId: 'sp_rare_01', speciesName: 'Stormvine', appraisal: 7_213,
        weightGrams: 2_000, strikes: ['rain', 'lightning', 'bad-weather'], reactions: ['conducted'], accountId: owner.accountId,
        balances: { suncoins: 1_234 }, ownerName: 'UntrustedSnapshot' },
    }));
    const url = '/v1/public/replay/replay-public';
    const visible = await h.authed(viewer, { method: 'GET', url });
    expect(visible.statusCode, visible.body).toBe(200);
    expect(visible.json()).toMatchObject({ ownerName: 'ReplayGrower', strikes: ['rain', 'lightning'],
      videoUrl: '/media/replay.mp4', outcome: 'harvest', appraisal: 7_213 });
    expect(visible.body).not.toContain(owner.accountId);
    expect(visible.body).not.toContain('UntrustedSnapshot');
    expect(visible.body).not.toContain('suncoins');
    await h.authed(viewer, { method: 'POST', url: '/v1/moderation/block', payload: { targetAccountId: owner.accountId } });
    expect((await h.authed(viewer, { method: 'GET', url })).statusCode).toBe(404);
    await h.authed(owner, { method: 'POST', url: '/v1/moderation/privacy', payload: { enabled: true } });
    expect((await h.app.inject(url)).statusCode).toBe(404);
  } finally { await h.close(); }
}, 30_000);
