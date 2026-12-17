import { RAID } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { provisional } from '../src/game-config.js';
import { createHarness } from './support.js';
import type { Guest } from './support.js';
import { addFruit, enableRaidAccount, idKey, raidClock, seedSeason } from './raid-fixture.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;

async function fixture(h: Harness) {
  await seedSeason(h.deps);
  const players: Guest[] = [];
  for (let index = 0; index < 4; index++) {
    const player = await h.guest();
    await enableRaidAccount(h.store, player, h.clock.now());
    players.push(player);
  }
  return players as [Guest, Guest, Guest, Guest];
}

async function lock(h: Harness, attacker: Guest, defender: Guest) {
  const fruit = await addFruit(h.deps, defender);
  const raid = await h.authed(attacker, { method: 'POST', url: '/v1/raid/lock', headers: idKey(fruit.id), payload: { plantId: fruit.id } });
  expect(raid.statusCode, raid.body).toBe(200);
  return { fruitId: fruit.id, ...raid.json<{ id: string; commitAtMs: number; extended: boolean }>() };
}

async function token(h: Harness, defender: Guest, key: string, raidId?: string) {
  const response = await h.authed(defender, {
    method: 'POST', url: '/v1/raid/sos/token', headers: idKey(key), remoteAddress: '203.0.113.1', payload: raidId ? { raidId } : {},
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ token: string }>().token;
}

async function page(h: Harness, tokenValue: string, state: string) {
  const response = await h.app.inject({ method: 'GET', url: '/v1/public/sos/' + tokenValue });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toMatchObject({ state });
}

async function cancel(h: Harness, defender: Guest, plantId: string) {
  const response = await h.authed(defender, { method: 'POST', url: '/v1/garden/harvest', headers: idKey(plantId), payload: { plantId } });
  expect(response.statusCode, response.body).toBe(200);
}

const tapUrl = '/v1/raid/sos/tap';
const options = { clock: raidClock, asnResolver: {
  async resolve(ip: string) { return ({ '203.0.113.1': 101, '203.0.113.2': 102, '203.0.113.3': 101 })[ip] ?? null; },
} };

describe.each(['memory', 'pglite'] as const)('shared SOS accounting on %s', store => {
  it('charges one day slot for a Standing Guard and one for concurrent taps, then preserves the last guard', async () => {
    const h = await createHarness({ store, clock: options.clock(), overrides: { asnResolver: options.asnResolver } });
    try {
      const [attacker, defender, friend, other] = await fixture(h);
      await h.store.transaction(tx => tx.insert('push_devices', {
        id: h.deps.ids.next(), account_id: friend.accountId, platform: 'ios', token: 'installed-' + friend.accountId,
        registered_at: h.clock.now(),
      }));
      const armed = await token(h, defender, 'guard');
      await page(h, armed, 'armed');
      const guard = await h.authed(friend, { method: 'POST', url: '/v1/raid/standing-guard/arm', payload: { token: armed, phase: 'app' } });
      expect(guard.statusCode, guard.body).toBe(200);
      const first = await lock(h, attacker, defender);
      expect(first.extended).toBe(true);
      expect(first.commitAtMs - h.clock.now()).toBe((RAID.lockedMinutes + RAID.sos.minutes) * 60_000);
      await page(h, armed, 'saved');
      await cancel(h, defender, first.fruitId);
      await page(h, armed, 'saved');
      const jobs = await h.store.read(tx => tx.find('job_outbox', { topic: 'push.standing-guard' }));
      expect(jobs.map(job => job.payload)).toEqual([
        { accountId: friend.accountId, raidId: first.id, signal: 'extension' },
        { accountId: friend.accountId, raidId: first.id, signal: 'saved' },
      ]);

      const second = await lock(h, attacker, defender);
      const live = await token(h, defender, 'live', second.id);
      await page(h, live, 'live');
      const tapped = await Promise.all([friend, other].map(actor => h.authed(actor, {
        method: 'POST', url: tapUrl, payload: { token: live, phase: 'app' },
      })));
      expect(tapped.map(response => response.statusCode).sort()).toEqual([200, 409]);
      await page(h, live, 'saved');
      await cancel(h, defender, second.fruitId);

      const next = await token(h, defender, 'next-guard');
      expect((await h.authed(friend, { method: 'POST', url: '/v1/raid/standing-guard/arm',
        payload: { token: next, phase: 'app' } })).statusCode).toBe(200);
      const third = await lock(h, attacker, defender);
      expect(third.extended).toBe(false);
      const thirdToken = await token(h, defender, 'third-raid', third.id);
      expect((await h.authed(other, { method: 'POST', url: tapUrl, payload: { token: thirdToken, phase: 'app' } })).statusCode).toBe(409);
      const ledger = await h.store.read(tx => tx.find('sos_ledger', { defender_id: defender.accountId }, { orderBy: [['day_slot', 'asc']] }));
      expect(ledger.map(row => [row.raid_id, row.day_slot, row.guard_id !== null])).toEqual([
        [first.id, 1, true], [second.id, 2, false],
      ]);
      expect(await h.store.read(tx => tx.find('standing_guards', { defender_id: defender.accountId, fired_raid_id: null }))).toHaveLength(1);
    } finally { await h.close(); }
  }, 20_000);
});

it('rejects forged, short, repeated, same-ASN and unknown-ASN web taps and measures the hold on the server', async () => {
  const h = await createHarness({ clock: options.clock(), overrides: { asnResolver: options.asnResolver } });
  try {
    const [attacker, defender, friend] = await fixture(h);
    const raid = await lock(h, attacker, defender);
    const link = await token(h, defender, 'live', raid.id);
    const start = (remoteAddress: string) => h.app.inject({
      method: 'POST', url: tapUrl, remoteAddress, payload: { token: link, phase: 'start' },
    });
    expect((await start('203.0.113.1')).statusCode).toBe(409);
    expect((await start('203.0.113.3')).statusCode).toBe(409);
    expect((await start('203.0.113.4')).statusCode).toBe(409);
    const began = await start('203.0.113.2');
    expect(began.statusCode, began.body).toBe(200);
    const cookie = String(began.headers['set-cookie']).split(';')[0]!;
    const { nonce } = began.json<{ nonce: string }>();
    const finish = (value: string, headers = { cookie }) => h.app.inject({
      method: 'POST', url: tapUrl, remoteAddress: '203.0.113.2', headers, payload: { token: link, phase: 'finish', nonce: value },
    });
    expect((await finish(nonce + 'x')).statusCode).toBe(409);
    expect((await finish(nonce, { cookie: 'bloomshock-sos=forged' })).statusCode).toBe(409);
    h.clock.advance(1_999);
    expect((await finish(nonce)).statusCode).toBe(409);
    expect((await h.app.inject({ method: 'POST', url: tapUrl, remoteAddress: '203.0.113.2', headers: { cookie },
      payload: { token: link, heldMs: 20_000 } })).statusCode).toBe(400);
    h.clock.advance(1);
    const verified = await finish(nonce);
    expect(verified.statusCode, verified.body).toBe(200);
    expect(verified.json()).toMatchObject({ state: 'saved' });
    expect((await finish(nonce)).statusCode).toBe(409);
    const rows = await h.store.read(tx => tx.find('sos_web_taps'));
    expect(rows).toMatchObject([{ held_ms: 2_000, verified: true, asn: 102 }]);
    expect(JSON.stringify(rows)).not.toContain('203.0.113.2');
    for (let index = 1; index < provisional.sosVerification.startsPerMinute; index++) {
      expect((await start('203.0.113.2')).statusCode).toBe(200);
    }
    expect((await start('203.0.113.2')).statusCode).toBe(429);

    h.clock.set(raid.commitAtMs + RAID.sos.minutes * 60_000);
    await page(h, link, 'raided');
    const late = await h.authed(friend, { method: 'POST', url: tapUrl, payload: { token: link, phase: 'app' } });
    expect(late.statusCode, late.body).toBe(200);
    expect(await h.store.read(tx => tx.get('raids', raid.id))).toMatchObject({ pending_assist: true });
    h.clock.advance(RAID.sos.guardHours * 3_600_000);
    await page(h, link, 'expired');
  } finally { await h.close(); }
});

it('uses the IP supplied by the immediate proxy for SOS verification', async () => {
  const h = await createHarness({ clock: options.clock(), overrides: {
    asnResolver: options.asnResolver, config: loadConfig({ NODE_ENV: 'test', TRUST_PROXY: '1' }),
  } });
  try {
    const [attacker, defender] = await fixture(h);
    const raid = await lock(h, attacker, defender);
    const link = await token(h, defender, 'verified-network', raid.id);
    const start = (forwarded: string) => h.app.inject({
      method: 'POST', url: tapUrl, remoteAddress: '10.0.0.2', headers: { 'x-forwarded-for': forwarded },
      payload: { token: link, phase: 'start' },
    });
    expect((await start('203.0.113.2, 203.0.113.3')).statusCode).toBe(409);
    expect((await start('203.0.113.3, 203.0.113.2')).statusCode).toBe(200);
  } finally { await h.close(); }
});

