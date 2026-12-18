import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { provisional } from '../src/game-config.js';
import { addFruit, enableRaidAccount, idKey, raidClock, seedSeason } from './raid-fixture.js';
import { createHarness } from './support.js';

describe('Bug bash server regressions', () => {
  it('transfers guild ownership to the next earliest active member when the owner is ejected by moderation', async () => {
    const secret = 'test-bugbash-mod-secret';
    const h = await createHarness({
      clock: raidClock(),
      overrides: { config: loadConfig({ NODE_ENV: 'test', MODERATION_OPERATOR_SECRET: secret }) },
    });
    try {
      const owner = await h.guest();
      const successor = await h.guest();
      const reporter = await h.guest();
      await enableRaidAccount(h.store, owner, h.clock.now());
      await enableRaidAccount(h.store, successor, h.clock.now());
      await enableRaidAccount(h.store, reporter, h.clock.now());
      expect((await h.authed(owner, { method: 'POST', url: '/v1/row/create' })).statusCode).toBe(200);
      expect((await h.authed(successor, { method: 'POST', url: '/v1/row/create' })).statusCode).toBe(200);

      const created = await h.authed(owner, {
        method: 'POST', url: '/v1/guild/create', payload: { name: 'StormWatch' },
      });
      expect(created.statusCode, created.body).toBe(200);
      const { guildId } = created.json<{ guildId: string }>();

      const joined = await h.authed(successor, {
        method: 'POST', url: '/v1/guild/join', payload: { guildId },
      });
      expect(joined.statusCode, joined.body).toBe(200);

      const ownerRow = await h.store.read(tx => tx.get('accounts', owner.accountId));
      await h.store.transaction(tx => tx.insert('share_replays', {
        code: 'owner-replay-1', account_id: owner.accountId, kind: 'harvest',
        event_log: {}, created_at: h.clock.now(),
      }));
      const targets: readonly ['handle' | 'replay', string][] = [
        ['handle', ownerRow!.handle!],
        ['replay', 'owner-replay-1'],
      ];
      for (const [index, [targetType, targetId]] of targets.entries()) {
        const rep = await h.authed(reporter, {
          method: 'POST', url: '/v1/moderation/report',
          payload: { targetType, targetId, reason: 'spam' },
        });
        expect(rep.statusCode, rep.body).toBe(200);
        const { reportId } = rep.json<{ reportId: string }>();
        const act = await h.app.inject({
          method: 'POST', url: '/v1/moderation/action',
          headers: { 'x-moderation-authorization': secret },
          payload: { reportId, decision: 'uphold', resolution: `strike-${index + 1}` },
        });
        expect(act.statusCode, act.body).toBe(200);
        expect(act.json<{ ejected: boolean }>().ejected).toBe(index === 1);
      }

      const activeMembers = await h.store.read(tx => tx.find('guild_members', { guild_id: guildId, left_at: null }));
      expect(activeMembers).toHaveLength(1);
      expect(activeMembers[0]?.account_id).toBe(successor.accountId);
      expect(activeMembers[0]?.role).toBe('owner');
    } finally {
      await h.close();
    }
  });

  it('returns refreshed raid.charges from GET /v1/me immediately after UTC midnight', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const attacker = await h.guest();
      const defender = await h.guest();
      await enableRaidAccount(h.store, attacker, h.clock.now());
      await enableRaidAccount(h.store, defender, h.clock.now());

      const fruit = await addFruit(h.deps, defender);
      const locked = await h.authed(attacker, {
        method: 'POST', url: '/v1/raid/lock', headers: idKey(fruit.id), payload: { plantId: fruit.id },
      });
      expect(locked.statusCode, locked.body).toBe(200);

      const beforeMidnight = await h.authed(attacker, { method: 'GET', url: '/v1/me' });
      expect(beforeMidnight.statusCode).toBe(200);
      expect(beforeMidnight.json<{ raid: { charges: number } }>().raid.charges).toBe(provisional.dailyRaidCharges - 1);

      // Advance past UTC midnight without calling /v1/sync/delta or any raid mutation
      h.clock.advance(86_400_000);
      const afterMidnight = await h.authed(attacker, { method: 'GET', url: '/v1/me' });
      expect(afterMidnight.statusCode).toBe(200);
      expect(afterMidnight.json<{ raid: { charges: number } }>().raid.charges).toBe(provisional.dailyRaidCharges);
    } finally {
      await h.close();
    }
  });

  it('returns page, serverNowMs, and verified on POST /v1/raid/sos/tap finish for web clients', async () => {
    const asnResolver = {
      async resolve(ip: string) {
        return ({ '203.0.113.1': 101, '203.0.113.2': 102 })[ip] ?? null;
      },
    };
    const h = await createHarness({ clock: raidClock(), overrides: { asnResolver } });
    try {
      await seedSeason(h.deps);
      const attacker = await h.guest();
      const defender = await h.guest();
      await enableRaidAccount(h.store, attacker, h.clock.now());
      await enableRaidAccount(h.store, defender, h.clock.now());

      const fruit = await addFruit(h.deps, defender);
      const locked = await h.authed(attacker, {
        method: 'POST', url: '/v1/raid/lock', headers: idKey(fruit.id), payload: { plantId: fruit.id },
      });
      const raidId = locked.json<{ id: string }>().id;

      const tok = await h.authed(defender, {
        method: 'POST', url: '/v1/raid/sos/token', headers: idKey('sos-1'), remoteAddress: '203.0.113.1', payload: { raidId },
      });
      const tokenValue = tok.json<{ token: string }>().token;

      const started = await h.app.inject({
        method: 'POST', url: '/v1/raid/sos/tap', remoteAddress: '203.0.113.2',
        payload: { token: tokenValue, phase: 'start' },
      });
      expect(started.statusCode).toBe(200);
      const cookie = String(started.headers['set-cookie']).split(';')[0]!;
      const { nonce } = started.json<{ nonce: string }>();

      h.clock.advance(2_100);
      const finished = await h.app.inject({
        method: 'POST', url: '/v1/raid/sos/tap', remoteAddress: '203.0.113.2',
        headers: { cookie },
        payload: { token: tokenValue, phase: 'finish', nonce },
      });
      expect(finished.statusCode, finished.body).toBe(200);
      const body = finished.json<Record<string, unknown>>();
      expect(body.verified).toBe(true);
      expect(body.page).toBe('saved');
      expect(typeof body.serverNowMs).toBe('number');
      expect(typeof body.expiresAtMs).toBe('number');
    } finally {
      await h.close();
    }
  });
});
