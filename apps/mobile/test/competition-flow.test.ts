import { dailyStormForecast, dailyStormPar, DAILY_STORM, utcDay } from '@bloomshock/engine';
import { describe, expect, it, vi } from 'vitest';
import {
  decodeChampionshipStatus, decodeCompetitionResult, decodeGuildCupStatus, decodePendingSubmission,
  readChampionship, readGuildCup, submitCompetition,
} from '../src/competition/client';
import {
  advanceCompetitionPlan, championshipAttemptCap, championshipBestFive, championshipLoadout, championshipWindow,
  chooseCompetitionDecision, competitionFailure, competitionPool, competitionRequest, createCompetitionPlan, cupLoadout,
} from '../src/competition/controller';
import { decisionMs, placePractice, placementMs, stormMs } from '../src/daily/controller';
import { ApiClient, ApiError, ApiProtocolError, ApiUnavailableError } from '../src/net/api';
import { ServerClock } from '../src/net/clock';

const midnight = Date.UTC(2026, 11, 18);
const start = midnight - 120_000;
const day = utcDay(start);
const season = { id: 's1', startsAtMs: start - 3600_000, endsAtMs: midnight + 3600_000 };
const forecast = dailyStormForecast('competition fixture');
const next = { attemptNumber: 1, forecast, par: dailyStormPar(forecast) };
const clock = { day, season, nextResetAtMs: midnight, next };
const championship = { ...clock, remainingAttempts: championshipAttemptCap, unlocked: true, unlocksAtMs: start,
  pool: competitionPool, bestDailyScores: [], dailyTotal: 0, seasonScore: 18, seasonRank: 4 };
const cup = { ...clock, remainingAttempts: 3, virtualInventory: competitionPool, guild: {
  guildId: 'my-guild', name: 'North Wing', total: 76, memberCount: 3, normalizedPerMember: 76 / 3,
  milestones: [{ target: 25, progress: 76 / 3, reachedAtMs: start }, { target: 50, progress: 76 / 3, reachedAtMs: null }],
  contributions: [{ handle: 'Gardener', points: 26 }],
} };
const placements = [{ pieceId: 'flora-1', cell: 0 }, { pieceId: 'flora-2', cell: 1 }, { pieceId: 'flora-3', cell: 2 }];
const emptyBoard = { rows: DAILY_STORM.rows, columns: DAILY_STORM.columns, pieces: [] };
const rounds = forecast.map((_, index) => ({ board: emptyBoard, harvested: index === 0 ? [0] : [],
  events: index === 1 ? [{ kind: 'resolution', outcome: 'shattered', reaction: null }] : [], appraisal: 0, presented: {} }));
const attempt = { season, day, attemptNumber: 1, remainingAttempts: championshipAttemptCap - 1,
  score: 124, par: next.par, storms: rounds, board: emptyBoard, realizedAppraisal: 2,
  bestDailyScores: [124], dailyTotal: 124, seasonScore: 124 };
const pendingKey = 'e862953e-7d1f-406f-9f90-b1dae07f386c';

describe('competitive storm planning', () => {
  it('uses the same virtual pool on the engine-sized board in both ranked modes', () => {
    expect(championshipLoadout.pieces).toEqual(cupLoadout.pieces);
    expect(competitionPool.reduce<Record<string, number>>((counts, { kind }) => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      return counts;
    }, {})).toEqual({ flora: 8, titan: 1, copper_reed: 2, mist_fern: 2, canopy: 2 });
    expect(championshipLoadout.board).toEqual({ rows: DAILY_STORM.rows, columns: DAILY_STORM.columns });
  });

  it('counts only the five highest attempts, preserving ties and an honest empty score', () => {
    const scores = [4, 1, 3, 9, 7, 100, 9, 2];
    expect(championshipBestFive(scores)).toEqual({ best: [100, 9, 9, 7, 4], total: 129 });
    expect(championshipBestFive([])).toEqual({ best: [], total: null });
    expect(scores).toEqual([4, 1, 3, 9, 7, 100, 9, 2]);
  });

  it('clamps the daily budget and changes day at midnight UTC', () => {
    expect(championshipAttemptCap).toBe(12);
    expect(championshipWindow(11, midnight - 1)).toEqual({ day, resetsAtMs: midnight, attemptsLeft: 1 });
    expect(championshipWindow(12, midnight - 1).attemptsLeft).toBe(0);
    expect(championshipWindow(13, midnight - 1).attemptsLeft).toBe(0);
    expect(championshipWindow(0, midnight)).toEqual({ day: day + 1, resetsAtMs: Date.UTC(2026, 11, 19), attemptsLeft: 12 });
  });

  it('keeps choices by storm, lets the player change one bed, and removes harvested beds before the next choice', () => {
    const initial = createCompetitionPlan(day, forecast, start);
    const placed = placePractice(initial, placements, start + 1);
    const second = start + placementMs + stormMs;
    let planning = chooseCompetitionDecision(placed, 0, 'hold', second);
    planning = chooseCompetitionDecision(planning, 1, 'harvest', second + 1);
    planning = chooseCompetitionDecision(planning, 0, 'harvest', second + 2);
    expect(chooseCompetitionDecision(planning, 2, 'harvest', second + decisionMs).pending).toEqual({});
    const third = second + stormMs;
    planning = chooseCompetitionDecision(planning, 0, 'hold', third);
    expect(planning.pending).toEqual({});
    planning = chooseCompetitionDecision(planning, 2, 'hold', third + 1);
    const finished = advanceCompetitionPlan(planning, start + placementMs + DAILY_STORM.stormCount * stormMs);
    expect(competitionRequest(finished, 1, placements)).toEqual({
      day, attemptNumber: 1, placements,
      decisions: [[], [{ cell: 0, choice: 'harvest' }, { cell: 1, choice: 'harvest' }], [{ cell: 2, choice: 'hold' }], [], []],
    });
  });

  it('separates transport and service failures from 4xx decisions', () => {
    expect(competitionFailure(new ApiUnavailableError('offline')).kind).toBe('offline');
    expect(competitionFailure(new ApiError(503, 'UNAVAILABLE', 'service unavailable')).kind).toBe('unavailable');
    expect(competitionFailure(new ApiError(409, 'CHAMPIONSHIP_LOCKED', 'Come back on Day 4.'))).toEqual({
      kind: 'blocked', message: 'Come back on Day 4.',
    });
    expect(competitionFailure(new ApiError(409, 'ATTEMPT_LIMIT', 'Today’s attempts are used.')).kind).toBe('blocked');
    expect(competitionFailure(new ApiError(404, 'NOT_FOUND', 'The requested route does not exist.'))).toEqual({
      kind: 'blocked', message: 'This competition is unavailable right now.',
    });
    expect(competitionFailure(new ApiError(409, 'GUILD_REQUIRED', 'Join a guild first.'))).toEqual({
      kind: 'join', message: 'Join a guild first.',
    });
  });
});

describe('competitive API contract', () => {
  it('decodes a playable, locked or exhausted Championship, including a private player’s season rank', () => {
    expect(decodeChampionshipStatus(championship)).toEqual(championship);
    expect(decodeChampionshipStatus({ ...championship, unlocked: false, next: null }).next).toBeNull();
    expect(decodeChampionshipStatus({ ...championship, remainingAttempts: 0, next: null }).remainingAttempts).toBe(0);
    expect(() => decodeChampionshipStatus({ ...championship, remainingAttempts: 0 })).toThrow(ApiProtocolError);
    expect(() => decodeChampionshipStatus({ ...championship, pool: [] })).toThrow(ApiProtocolError);
    expect(() => decodeChampionshipStatus({ ...championship, bestDailyScores: [1, 9] })).toThrow(ApiProtocolError);
    expect(() => decodeChampionshipStatus({ ...championship, next: { ...next, forecast: forecast.slice(1) } })).toThrow(ApiProtocolError);
  });

  it('preserves fractional progress, milestone timestamps and a no-guild status', () => {
    expect(decodeGuildCupStatus(cup)).toEqual(cup);
    expect(decodeGuildCupStatus({ ...cup, next: null, guild: null }).guild).toBeNull();
    expect(decodeGuildCupStatus({ ...cup, guild: { ...cup.guild, name: null } }).guild?.name).toBeNull();
    expect(() => decodeGuildCupStatus({ ...cup, guild: { ...cup.guild, normalizedPerMember: Infinity } })).toThrow(ApiProtocolError);
  });

  it('uses server rank values, including gaps from hidden entries', async () => {
    const fetcher = async (url: string) => Response.json(url.endsWith('/status')
      ? url.includes('championship') ? championship : cup
      : { season, viewer: null, entries: url.includes('championship') ? [
        { handle: 'Visible', seasonScore: 124, rank: 3 },
      ] : [{ guildId: 'my-guild', name: 'North Wing', rank: 2, normalizedPerMember: 76 / 3, total: 76, memberCount: 3 }] });
    const api = new ApiClient(new ServerClock(() => start), 'https://test.invalid', fetcher);
    const { signal } = new AbortController();
    expect(await readChampionship(api, signal)).toMatchObject({ seasonRank: 4, leaderboard: [{ name: 'Visible', rank: 3 }] });
    expect(await readGuildCup(api, signal)).toMatchObject({ leaderboard: [{ id: 'my-guild', rank: 2, score: 76 / 3 }] });
  });

  it('identifies the viewer, includes their standing beyond the top entries, and discards stale seasons', async () => {
    const entry = { handle: 'Visible', seasonScore: 124, rank: 3 };
    const viewer = { handle: 'Gardener', seasonScore: 18, rank: 101 };
    const guild = { guildId: 'my-guild', name: 'North Wing', rank: 2, normalizedPerMember: 76 / 3, total: 76, memberCount: 3 };
    let leaderboardSeason = season;
    const api = new ApiClient(new ServerClock(() => start), 'https://test.invalid', async url => {
      if (url.endsWith('/status')) return Response.json(url.includes('championship') ? championship : cup);
      return Response.json(url.includes('championship')
        ? { season: leaderboardSeason, entries: [entry], viewer }
        : { season: leaderboardSeason, entries: [guild], viewer: guild });
    });
    const { signal } = new AbortController();
    expect(await readChampionship(api, signal)).toMatchObject({
      viewerId: 'Gardener', leaderboard: [{ id: 'Visible', rank: 3 }, { id: 'Gardener', rank: 101 }],
    });
    expect(await readGuildCup(api, signal)).toMatchObject({ viewerId: 'my-guild', leaderboard: [{ id: 'my-guild' }] });
    leaderboardSeason = { ...season, id: 'other-season' };
    expect(await readChampionship(api, signal)).toMatchObject({ viewerId: undefined, leaderboard: undefined });
  });

  it('retries the same request and idempotency key after an ambiguous transport error', async () => {
    const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce(Response.json(attempt))
      .mockResolvedValueOnce(Response.json({ ...attempt, points: 6, remainingAttempts: 2 }));
    const api = new ApiClient(new ServerClock(() => start), 'https://test.invalid', fetcher);
    const body = { day, attemptNumber: 1, placements, decisions: [[{ cell: 0, choice: 'hold' as const }], []] };
    const pending = decodePendingSubmission({ key: pendingKey, body }, 'championship');
    await expect(submitCompetition(api, 'championship', pending.body, pending.key)).rejects.toBeInstanceOf(ApiUnavailableError);
    await expect(submitCompetition(api, 'championship', pending.body, pending.key)).resolves.toMatchObject({
      score: attempt.score, survived: 1, shattered: 1, marks: ['Harvested', 'Shattered', 'No specimens', 'No specimens', 'No specimens'],
    });
    const first = fetcher.mock.calls[0]!;
    expect(first[0]).toBe('https://test.invalid/v1/championship/attempt');
    expect(new Headers(first[1].headers).get('Idempotency-Key')).toBe(pendingKey);
    expect(JSON.parse(String(first[1].body))).toEqual(body);
    const retry = fetcher.mock.calls[1]!;
    expect(retry[0]).toBe(first[0]);
    expect(retry[1].body).toBe(first[1].body);
    expect(new Headers(retry[1].headers).get('Idempotency-Key')).toBe(pendingKey);
    await expect(submitCompetition(api, 'guild-cup', body, pendingKey)).resolves.toMatchObject({ points: 6 });
    expect(fetcher.mock.calls[2]?.[0]).toBe('https://test.invalid/v1/guild-cup/contribute');
    expect(() => decodeCompetitionResult({ ...attempt, par: 0 }, 'championship')).toThrow(ApiProtocolError);
    expect(() => decodePendingSubmission({ key: pendingKey, body: { ...body, decisions: [[
      { cell: 0, choice: 'hold' }, { cell: 0, choice: 'harvest' },
    ]] } }, 'championship')).toThrow(ApiProtocolError);
  });
});
