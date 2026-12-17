import { createHmac } from 'node:crypto';
import { dailyStormBoard, dailyStormDecisionScore, floorStable, realizeDailyStorm, utcDay } from '@bloomshock/engine';
import type { Storm, StormDecisions } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { raidClock, seedSeason, testDay } from './raid-fixture.js';
import { createHarness } from './support.js';
import type { Guest } from './support.js';
import type { Reader } from '../src/store/index.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;
const placements = [{ pieceId: 'flora-1', cell: 0 }];
const fullBoard = [0, 1, 2, 3, 4, 5, 6, 7].map((cell, index) => ({ cell, pieceId: 'flora-' + (index + 1) }));

function submit(h: Harness, actor: Guest, mode: 'championship' | 'guild-cup', number: number,
  key: string, extra: Record<string, unknown> = {}) {
  return h.authed(actor, {
    method: 'POST', url: mode === 'championship' ? '/v1/championship/attempt' : '/v1/guild-cup/contribute',
    headers: { 'idempotency-key': key },
    payload: { day: utcDay(h.clock.now()), attemptNumber: number, placements, ...extra },
  });
}

function get(h: Harness, actor: Guest, mode: string, endpoint = 'status') {
  return h.authed(actor, { method: 'GET', url: '/v1/' + mode + '/' + endpoint });
}

async function grower(h: Harness, handle: string, age = 4 * testDay) {
  const actor = await h.guest();
  await h.store.transaction(tx => tx.update('accounts', actor.accountId, {
    handle, created_at: h.clock.now() - age,
  }));
  return actor;
}

describe.each(['memory', 'pglite'] as const)('competitive HTTP routes on %s', store => {
  it('enforces Day 4, rejects invalid boards and stale forecasts, and keeps the best five across 12 slots', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps, 0);
      const who = await grower(h, 'ChampPlayer', 4 * testDay - 1);
      const locked = await get(h, who, 'championship');
      expect(locked.json()).toMatchObject({ unlocked: false, unlocksAtMs: h.clock.now() + 1, remainingAttempts: 12, next: null });
      expect((await submit(h, who, 'championship', 1, 'first')).json()).toMatchObject({ error: { code: 'CHAMPIONSHIP_LOCKED' } });
      h.clock.advance(1);
      const initial = (await get(h, who, 'championship')).json();
      expect(initial).toMatchObject({ unlocked: true, next: { attemptNumber: 1 } });
      expect(initial.pool).toHaveLength(15);
      expect(initial.next.forecast).toHaveLength(5);
      expect(JSON.stringify(initial)).not.toContain('"seed"');
      for (const [extra, code] of [
        [{ placements: [] }, 'INVALID_REQUEST'],
        [{ placements: [{ pieceId: 'pay-to-win', cell: 0 }] }, 'INVALID_TRAY_PIECE'],
        [{ decisions: [[{ cell: 3, choice: 'hold' }]] }, 'INVALID_DECISION'],
        [{ day: initial.day - 1 }, 'STALE_ATTEMPT'],
        [{ attemptNumber: 2 }, 'STALE_ATTEMPT'],
        [{ seed: 'client-secret' }, 'INVALID_REQUEST'],
      ] as const) {
        expect((await submit(h, who, 'championship', 1, 'first', extra)).json()).toMatchObject({ error: { code } });
      }
      expect((await get(h, who, 'championship')).json().remainingAttempts).toBe(12);

      const scores: number[] = [];
      for (let attempt = 1; attempt <= 11; attempt++) {
        const response = await submit(h, who, 'championship', attempt, 'attempt-' + attempt, {
          placements: attempt === 6 ? fullBoard : placements,
          decisions: attempt === 6 ? undefined : [[{ cell: 0, choice: 'harvest' }]],
        });
        expect(response.statusCode, response.body).toBe(200);
        const result = response.json();
        expect(result.storms).toHaveLength(5);
        expect(result.remainingAttempts).toBe(12 - attempt);
        scores.push(result.score);
        const best = [...scores].sort((a, b) => b - a).slice(0, 5);
        expect(result.bestDailyScores).toEqual(best);
        expect(result.dailyTotal).toBe(best.reduce((total, score) => total + score, 0));
        expect(result.seasonScore).toBe(result.dailyTotal);
        if (attempt === 6) expect(result.score).toBeGreaterThan(scores[0]!);
      }
      const concurrent = await Promise.all(Array.from({ length: 5 }, (_, i) =>
        submit(h, who, 'championship', 12, 'last-' + i)));
      expect(concurrent.map(response => response.statusCode).sort()).toEqual([200, 409, 409, 409, 409]);
      const winner = concurrent.findIndex(response => response.statusCode === 200);
      const exhausted = (await get(h, who, 'championship')).json();
      expect(exhausted).toMatchObject({ remainingAttempts: 0, next: null });
      h.clock.set(exhausted.nextResetAtMs - 1);
      expect((await get(h, who, 'championship')).json().remainingAttempts).toBe(0);
      h.clock.advance(1);
      const replay = await submit(h, who, 'championship', 12, 'last-' + winner, { day: initial.day });
      expect(replay.json()).toEqual(concurrent[winner]!.json());
      expect((await submit(h, who, 'championship', 12, 'last-' + winner)).json())
        .toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } });
      expect((await get(h, who, 'championship')).json()).toMatchObject({
        remainingAttempts: 12, next: { attemptNumber: 1 }, bestDailyScores: [], seasonScore: exhausted.seasonScore,
      });
    } finally { await h.close(); }
  }, 30_000);

  it('ranks Championship ties, filters private and blocked entries, and splits a UTC day at rollover', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps, 0);
      const reset = h.clock.now() + 1_000;
      await h.store.transaction(async tx => {
        await tx.update('seasons', 'season-test', { starts_at: reset - 30 * testDay, resets_at: reset });
        await tx.insert('seasons', { id: 'second', rules: 'S2', starts_at: reset, resets_at: reset + 30 * testDay });
      });
      const a = await grower(h, 'AlphaGrower');
      const b = await grower(h, 'BetaGrower');
      const c = await grower(h, 'GammaGrower');
      for (const player of [a, b, c]) {
        const response = await submit(h, player, 'championship', 1, 'first', player === c
          ? { placements: [{ pieceId: 'canopy-1', cell: 0 }] } : {});
        expect(response.statusCode, response.body).toBe(200);
      }
      const leaderboard = () => get(h, c, 'championship', 'leaderboard');
      expect((await leaderboard()).json().entries.map(({ handle, rank }: { handle: string; rank: number }) => [handle, rank]))
        .toEqual([['AlphaGrower', 1], ['BetaGrower', 1], ['GammaGrower', 3]]);
      await h.store.transaction(async tx => {
        await tx.update('accounts', a.accountId, { privacy_enabled: true });
        await tx.insert('blocks', { account_id: b.accountId, blocked_id: c.accountId, created_at: h.clock.now() });
      });
      expect((await leaderboard()).json()).toMatchObject({
        entries: [{ handle: 'GammaGrower', rank: 3 }], viewer: { handle: 'GammaGrower', rank: 3 },
      });
      h.clock.set(reset);
      const newSeason = (await get(h, b, 'championship')).json();
      expect(newSeason).toMatchObject({ season: { id: 'second' }, seasonScore: 0, remainingAttempts: 11, next: { attemptNumber: 2 } });
      expect(newSeason.bestDailyScores).toHaveLength(1);
      const result = await submit(h, b, 'championship', 2, 'second');
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json().seasonScore).toBe(result.json().score);
      expect(result.json().bestDailyScores).toHaveLength(2);
      await h.store.transaction(tx => tx.update('accounts', b.accountId, { ejected_at: h.clock.now() }));
      expect((await submit(h, b, 'championship', 3, 'third')).json()).toMatchObject({ error: { code: 'ACCOUNT_EJECTED' } });
    } finally { await h.close(); }
  }, 30_000);

  it('accepts multiple decisions per storm and matches direct engine resolution in both modes', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps, 0);
      const actor = await grower(h, 'MultiGrower');
      const now = h.clock.now();
      await h.store.transaction(async tx => {
        await tx.insert('guilds', { id: 'multi-guild', created_at: now });
        await tx.update('accounts', actor.accountId, { guild_id: 'multi-guild' });
        await tx.insert('guild_members', { guild_id: 'multi-guild', account_id: actor.accountId, joined_at: now - 1 });
      });
      const placed = [...placements, { pieceId: 'flora-2', cell: 1 }, { pieceId: 'flora-3', cell: 2 }];
      const harvest = [{ cell: 0, choice: 'harvest' }, { cell: 1, choice: 'harvest' }] as const;
      for (const mode of ['championship', 'guild-cup'] as const) {
        const status = (await get(h, actor, mode)).json<{ day: number; next: { forecast: Storm[] } }>();
        for (const decisions of [
          [[{ cell: 0, choice: 'hold' }, { cell: 0, choice: 'harvest' }]],
          [harvest, [{ cell: 1, choice: 'hold' }]],
        ]) {
          const invalid = await submit(h, actor, mode, 1, 'multi', { placements: placed, decisions });
          expect(invalid.statusCode, invalid.body).toBe(422);
          expect(invalid.json()).toMatchObject({ error: { code: 'INVALID_DECISION' } });
        }

        const response = await submit(h, actor, mode, 1, 'multi', {
          placements: placed, decisions: [harvest, [], [{ cell: 2, choice: 'hold' }]],
        });
        expect(response.statusCode, response.body).toBe(200);
        const result = response.json();
        const seed = createHmac('sha256', h.deps.config.serverSecret)
          .update(mode + '\0' + status.day + '\0' + 1).digest('hex');
        const forecast = status.next.forecast;
        const initial = dailyStormBoard(placed);
        const actions: StormDecisions[] = [{ 0: 'harvest', 1: 'harvest' }, {}, { 2: 'hold' }];
        let board = initial;
        const expected = forecast.map((storm, index) => {
          const realized = realizeDailyStorm(board, storm, seed, actions[index] ?? {}, index === forecast.length - 1);
          board = realized.board;
          const { harvested, appraisal, presented } = realized;
          return { board, harvested, appraisal, presented };
        });
        expect(result.storms[0].harvested).toEqual([0, 1]);
        expect(result.storms).toMatchObject(expected);
        expect(result.board).toEqual(board);
        expect(result.score).toBe(dailyStormDecisionScore(initial, forecast, expected.map(storm => storm.presented)));
        expect(result.realizedAppraisal).toBe(expected.reduce((total, storm) => total + storm.appraisal, 0));
      }
    } finally { await h.close(); }
  }, 30_000);

  it('uses constant store calls for a Championship status far down the standings', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps, 0);
      const viewer = await grower(h, 'RankViewer');
      const now = h.clock.now();
      const seasonId = 'season-test';
      await h.store.transaction(tx => tx.insert('championship_seasons', {
        season_id: seasonId, account_id: viewer.accountId, score: 1,
      }));
      const read = h.store.read.bind(h.store);
      let calls = 0;
      h.store.read = <T>(fn: (reader: Reader) => Promise<T>) => read(reader => fn(new Proxy(reader, {
        get(target, property, receiver) {
          const member: unknown = Reflect.get(target, property, receiver);
          if (typeof member !== 'function') return member;
          return (...args: unknown[]) => {
            calls++;
            return Reflect.apply(member, target, args);
          };
        },
      })));
      const first = await get(h, viewer, 'championship');
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json().seasonRank).toBe(1);
      const singlePlayerCalls = calls;

      await h.store.transaction(async tx => {
        for (let i = 0; i < 140; i++) {
          const id = 'higher-rank-' + i;
          await tx.insert('accounts', {
            id, invite_code: id, handle: 'HigherGrower_' + i, created_at: now,
            privacy_enabled: i === 0, ejected_at: i === 1 ? now : null,
          });
          await tx.insert('championship_seasons', { season_id: seasonId, account_id: id, score: 2 + i });
        }
        await tx.insert('blocks', { account_id: viewer.accountId, blocked_id: 'higher-rank-139', created_at: now });
      });
      calls = 0;
      const status = await get(h, viewer, 'championship');
      expect(status.statusCode, status.body).toBe(200);
      expect(status.json().seasonRank).toBe(140);
      expect(calls).toBe(singlePlayerCalls);
      expect(calls).toBeLessThanOrEqual(12);

      const leaderboard = await get(h, viewer, 'championship', 'leaderboard');
      expect(leaderboard.statusCode, leaderboard.body).toBe(200);
      const result = leaderboard.json();
      expect(result.entries).toHaveLength(100);
      expect(result.entries[0]).toMatchObject({ handle: 'HigherGrower_138', rank: 2 });
      expect(result.entries.at(-1)).toMatchObject({ rank: 101 });
      expect(result.viewer).toMatchObject({ handle: 'RankViewer', rank: 140 });
    } finally { await h.close(); }
  }, 30_000);

  it('keeps Cup points and milestones with the guild and the daily cap with the account', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps, 0);
      const contributor = await grower(h, 'CupGrower');
      const newcomer = await grower(h, 'CupNewcomer');
      const now = h.clock.now();
      expect((await get(h, contributor, 'guild-cup')).json()).toMatchObject({ guild: null, next: null, remainingAttempts: 3 });
      expect((await submit(h, contributor, 'guild-cup', 1, 'one')).json()).toMatchObject({ error: { code: 'GUILD_REQUIRED' } });
      await h.store.transaction(async tx => {
        await tx.insert('rows', { id: 'cup-row', kind: 'standard', created_at: now, capacity: 8, utc_offset_bucket: 0, install_week: 0 });
        for (const id of ['cup-east', 'cup-west']) await tx.insert('guilds', { id, name: id, created_at: now });
        for (const actor of [contributor, newcomer]) await tx.update('accounts', actor.accountId, { row_id: 'cup-row' });
        await tx.update('accounts', contributor.accountId, { guild_id: 'cup-east' });
        await tx.insert('guild_members', { guild_id: 'cup-east', account_id: contributor.accountId, joined_at: now - 10, role: 'owner' });
        for (let i = 0; i < 19; i++) {
          const id = 'east-' + i;
          await tx.insert('accounts', { id, invite_code: id, created_at: now - testDay, guild_id: 'cup-east' });
          await tx.insert('guild_members', { guild_id: 'cup-east', account_id: id, joined_at: now - 10 });
        }
      });
      const measured = await submit(h, contributor, 'guild-cup', 1, 'one');
      expect(measured.statusCode, measured.body).toBe(200);
      const first = measured.json();
      expect(first.points).toBe(floorStable(first.score / first.par * 100));
      expect(first).toMatchObject({ guildId: 'cup-east', remainingAttempts: 2, memberCount: 20, total: first.points });

      const outsider = await grower(h, 'CupObserver');
      const leaver = await grower(h, 'CupLeaver');
      await h.store.transaction(async tx => {
        // Seed a known season standing to isolate the 21-member churn regression.
        await tx.update('guild_cup_seasons', { season_id: 'season-test', guild_id: 'cup-east' }, { total: 2100 });
        await tx.insert('guild_cup_seasons', { season_id: 'season-test', guild_id: 'cup-west', total: 2000 });
        await tx.update('accounts', leaver.accountId, { guild_id: 'cup-east', row_id: 'cup-row' });
        await tx.insert('guild_members', { guild_id: 'cup-east', account_id: leaver.accountId, joined_at: now - 10 });
      });
      const rankings = () => get(h, outsider, 'guild-cup', 'leaderboard');
      const expectedTie = [
        { guildId: 'cup-east', memberCount: 21, normalizedPerMember: 100, rank: 1 },
        { guildId: 'cup-west', memberCount: 20, normalizedPerMember: 100, rank: 1 },
      ];
      expect((await rankings()).json().entries).toMatchObject(expectedTie);
      expect((await h.authed(leaver, { method: 'POST', url: '/v1/guild/leave' })).statusCode).toBe(200);
      expect((await rankings()).json().entries).toMatchObject(expectedTie);
      expect((await h.authed(leaver, { method: 'POST', url: '/v1/guild/join', payload: { guildId: 'cup-east' } })).statusCode).toBe(200);
      h.clock.advance(1);
      expect((await rankings()).json().entries).toMatchObject(expectedTie);

      const milestoneResponse = await submit(h, contributor, 'guild-cup', 2, 'two');
      expect(milestoneResponse.statusCode, milestoneResponse.body).toBe(200);
      const reachedAtMs = h.clock.now();
      expect(milestoneResponse.json().milestones.map(({ reachedAtMs }: { reachedAtMs: number }) => reachedAtMs))
        .toEqual([reachedAtMs, reachedAtMs, reachedAtMs]);
      h.clock.advance(1);
      const third = await submit(h, contributor, 'guild-cup', 3, 'three');
      expect(third.statusCode, third.body).toBe(200);
      expect(third.json().milestones.map(({ reachedAtMs }: { reachedAtMs: number }) => reachedAtMs))
        .toEqual([reachedAtMs, reachedAtMs, reachedAtMs]);
      expect((await h.authed(newcomer, { method: 'POST', url: '/v1/guild/join', payload: { guildId: 'cup-east' } })).statusCode).toBe(200);
      h.clock.advance(1);
      const status = (await get(h, newcomer, 'guild-cup')).json().guild;
      expect(status).toMatchObject({ memberCount: 22, normalizedPerMember: third.json().total / 22 });
      await h.store.transaction(tx => tx.insert('blocks', { account_id: contributor.accountId, blocked_id: newcomer.accountId, created_at: h.clock.now() }));
      expect((await get(h, newcomer, 'guild-cup')).json().guild.contributions).toEqual([]);

      expect((await h.authed(contributor, { method: 'POST', url: '/v1/guild/leave' })).statusCode).toBe(200);
      expect((await h.authed(contributor, { method: 'POST', url: '/v1/guild/join', payload: { guildId: 'cup-west' } })).statusCode).toBe(200);
      expect((await get(h, contributor, 'guild-cup')).json()).toMatchObject({ remainingAttempts: 0, next: null });
      expect((await submit(h, contributor, 'guild-cup', 1, 'new-guild')).json()).toMatchObject({ error: { code: 'ATTEMPT_LIMIT' } });
      expect((await submit(h, contributor, 'guild-cup', 3, 'three')).json()).toEqual(third.json());
      expect((await rankings()).json().entries.find(({ guildId }: { guildId: string }) => guildId === 'cup-east').total).toBe(third.json().total);
    } finally { await h.close(); }
  }, 30_000);
});
