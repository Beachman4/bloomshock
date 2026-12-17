import { ApiError, ApiProtocolError, type ApiClient } from '../net/api';
import { array, boolean, integer, member, object, text } from '../net/decode-fields';
import { DAILY_STORM, dailyStormBoard, dailyStormMedal, type Storm } from '@bloomshock/engine';
import { championshipAttemptCap, championshipCountingAttempts, competitionPool } from './controller';
import type { StormResult, stormOutcome } from '../daily/controller';
import type { CompetitionRequest } from './controller';

const weather = ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'] as const;
const winds = ['N', 'E', 'S', 'W'] as const;
const kinds = ['flora', 'titan', 'copper_reed', 'mist_fern', 'canopy'] as const;
const cells = DAILY_STORM.rows * DAILY_STORM.columns;
export const cupAttemptCap = 3;
export const cupMilestoneTargets = [25, 50, 100] as const;

const number = (value: unknown, min = 0) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) throw new ApiProtocolError();
  return value;
};
const rank = (value: unknown) => integer(value, 1);
const nullable = <T>(value: unknown, decode: (entry: unknown) => T) => value === null ? null : decode(value);

function decodeSeason(value: unknown) {
  const data = object(value);
  const startsAtMs = integer(data.startsAtMs);
  return { id: text(data.id), startsAtMs, endsAtMs: integer(data.endsAtMs, startsAtMs + 1) };
}

function decodePool(value: unknown) {
  const pool = array(value, entry => {
    const item = object(entry);
    return { virtualId: text(item.virtualId), kind: member(item.kind, kinds) };
  });
  const byId = new Map(pool.map(piece => [piece.virtualId, piece.kind]));
  if (pool.length !== competitionPool.length || competitionPool.some(piece => byId.get(piece.virtualId) !== piece.kind)) {
    throw new ApiProtocolError('The competition pool could not load.');
  }
  return pool;
}

function decodeBestFive(value: unknown) {
  const scores = array(value, entry => number(entry));
  if (scores.length > championshipCountingAttempts || scores.some((score, index) => index > 0 && score > scores[index - 1]!)) {
    throw new ApiProtocolError();
  }
  return scores;
}

function decodeClock(data: Record<string, unknown>, cap: number) {
  const remainingAttempts = integer(data.remainingAttempts, 0, cap);
  const next = nullable(data.next, value => {
    const item = object(value);
    const forecast: Storm[] = array(item.forecast, raw => {
      const storm = object(raw);
      return { weather: member(storm.weather, weather), wind: member(storm.wind, winds) };
    });
    if (forecast.length !== DAILY_STORM.stormCount || remainingAttempts === 0 ||
        new Set(forecast.map(storm => storm.weather)).size !== forecast.length) throw new ApiProtocolError();
    return { forecast, attemptNumber: integer(item.attemptNumber, cap - remainingAttempts + 1, cap - remainingAttempts + 1),
      par: number(item.par, Number.MIN_VALUE) };
  });
  return { day: integer(data.day), season: decodeSeason(data.season), nextResetAtMs: integer(data.nextResetAtMs), remainingAttempts, next };
}

export function decodeChampionshipStatus(value: unknown) {
  const data = object(value);
  return {
    ...decodeClock(data, championshipAttemptCap),
    unlocked: boolean(data.unlocked),
    unlocksAtMs: integer(data.unlocksAtMs),
    pool: decodePool(data.pool),
    bestDailyScores: decodeBestFive(data.bestDailyScores),
    dailyTotal: number(data.dailyTotal),
    seasonScore: number(data.seasonScore),
    seasonRank: nullable(data.seasonRank, rank),
  };
}

function decodeMilestone(value: unknown) {
  const item = object(value);
  return { target: integer(item.target, 1), progress: number(item.progress), reachedAtMs: nullable(item.reachedAtMs, integer) };
}

export function decodeGuildCupStatus(value: unknown) {
  const data = object(value);
  return {
    ...decodeClock(data, cupAttemptCap),
    virtualInventory: decodePool(data.virtualInventory),
    guild: nullable(data.guild, value => {
      const item = object(value);
      return { guildId: text(item.guildId), name: nullable(item.name, text), total: integer(item.total),
        memberCount: integer(item.memberCount), normalizedPerMember: number(item.normalizedPerMember),
        milestones: array(item.milestones, decodeMilestone),
        contributions: array(item.contributions, value => {
          const entry = object(value);
          return { handle: text(entry.handle), points: integer(entry.points) };
        }) };
    }),
  };
}

function decodeLeaderboard<Entry>(value: unknown, decodeEntry: (entry: unknown) => Entry) {
  const data = object(value);
  return { season: decodeSeason(data.season), entries: array(data.entries, decodeEntry), viewer: nullable(data.viewer, decodeEntry) };
}

function seasonStandings<Entry extends { id: string }>(seasonId: string, leaderboard: {
  season: { id: string }; entries: Entry[]; viewer: Entry | null;
}) {
  if (seasonId !== leaderboard.season.id) return { leaderboard: undefined, viewerId: undefined };
  const { entries, viewer } = leaderboard;
  const standings = viewer && !entries.some(entry => entry.id === viewer.id) ? [...entries, viewer] : entries;
  return { leaderboard: standings, viewerId: viewer?.id };
}

const championshipEntry = (value: unknown) => {
  const item = object(value);
  const handle = text(item.handle);
  return { id: handle, name: handle, rank: rank(item.rank), score: number(item.seasonScore) };
};
const guildEntry = (value: unknown) => {
  const item = object(value);
  return { id: text(item.guildId), name: nullable(item.name, text), rank: rank(item.rank), score: number(item.normalizedPerMember),
    total: integer(item.total), memberCount: integer(item.memberCount) };
};

export async function readChampionship(api: ApiClient, signal: AbortSignal) {
  const [status, leaderboard] = await Promise.all([
    api.request('/v1/championship/status', decodeChampionshipStatus, { signal }),
    api.request('/v1/championship/leaderboard', value => decodeLeaderboard(value, championshipEntry), { signal }),
  ]);
  return { ...status, ...seasonStandings(status.season.id, leaderboard) };
}

export async function readGuildCup(api: ApiClient, signal: AbortSignal) {
  const [status, leaderboard] = await Promise.all([
    api.request('/v1/guild-cup/status', decodeGuildCupStatus, { signal }),
    api.request('/v1/guild-cup/leaderboard', value => decodeLeaderboard(value, guildEntry), { signal }),
  ]);
  return { ...status, ...seasonStandings(status.season.id, leaderboard) };
}

export type ChampionshipStatus = Awaited<ReturnType<typeof readChampionship>>;
export type GuildCupStatus = Awaited<ReturnType<typeof readGuildCup>>;
export type CompetitionKind = 'championship' | 'guild-cup';
export type CompetitionRound = NonNullable<ChampionshipStatus['next']> & { day: number };
export interface CompetitionResult extends StormResult {
  day: number;
  attemptNumber: number;
  remainingAttempts: number;
  marks: ReturnType<typeof stormOutcome>['mark'][];
  survived: number;
  shattered: number;
  points?: number;
}

export function decodePendingSubmission(value: unknown, kind: CompetitionKind) {
  const data = object(value);
  const body = object(data.body);
  const key = text(data.key);
  if (!/^[0-9a-f-]{36}$/i.test(key)) throw new ApiProtocolError();
  const placements = array(body.placements, value => {
    const piece = object(value);
    return { pieceId: text(piece.pieceId), cell: integer(piece.cell, 0, cells - 1),
      ...(piece.redirect === undefined ? {} : { redirect: member(piece.redirect, winds) }) };
  });
  dailyStormBoard(placements);
  const decisions = array(body.decisions, storm => {
    const choices = array(storm, value => {
      const item = object(value);
      return { cell: integer(item.cell, 0, cells - 1), choice: member(item.choice, ['hold', 'harvest'] as const) };
    });
    if (new Set(choices.map(choice => choice.cell)).size !== choices.length) throw new ApiProtocolError();
    return choices;
  });
  if (!placements.length || placements.length > cells || decisions.length > DAILY_STORM.stormCount) throw new ApiProtocolError();
  const request: CompetitionRequest = { day: integer(body.day), attemptNumber: integer(body.attemptNumber, 1,
    kind === 'championship' ? championshipAttemptCap : cupAttemptCap), placements, decisions };
  return { body: request, key };
}

export function decodeCompetitionResult(value: unknown, kind: CompetitionKind): CompetitionResult {
  const data = object(value);
  decodeSeason(data.season);
  const score = number(data.score);
  const par = number(data.par, Number.MIN_VALUE);
  const rounds = array(data.storms, raw => {
    const storm = object(raw);
    const outcomes = array(storm.events, value => {
      const event = object(value);
      if (event.kind !== 'resolution') return null;
      const outcome = member(event.outcome, ['accepted', 'intercepted', 'shattered'] as const);
      return { outcome, reaction: nullable(event.reaction, text) };
    });
    const harvested = array(storm.harvested, cell => integer(cell, 0, cells - 1)).length;
    const shattered = outcomes.filter(event => event?.outcome === 'shattered').length;
    const reacted = outcomes.some(event => event?.outcome === 'accepted' && event.reaction !== null);
    const board = object(storm.board);
    integer(board.rows, DAILY_STORM.rows, DAILY_STORM.rows);
    integer(board.columns, DAILY_STORM.columns, DAILY_STORM.columns);
    const flora = array(board.pieces, item => {
      const piece = object(item);
      const kind = member(piece.kind, kinds);
      return (kind === 'flora' || kind === 'titan') && object(piece.plant).terminal === null;
    }).some(Boolean);
    const mark = shattered ? 'Shattered' : reacted ? 'Reaction' : harvested ? 'Harvested' : flora ? 'Held' : 'No specimens';
    return { harvested, shattered, mark } as const;
  });
  if (rounds.length !== DAILY_STORM.stormCount) throw new ApiProtocolError();
  const cap = kind === 'championship' ? championshipAttemptCap : cupAttemptCap;
  return {
    day: integer(data.day), attemptNumber: integer(data.attemptNumber, 1, cap),
    remainingAttempts: integer(data.remainingAttempts, 0, cap), score, par, ...dailyStormMedal(score, par),
    realizedAppraisal: integer(data.realizedAppraisal), percentile: null, share: null,
    marks: rounds.map(round => round.mark),
    survived: rounds.reduce((total, round) => total + round.harvested, 0),
    shattered: rounds.reduce((total, round) => total + round.shattered, 0),
    ...(kind === 'guild-cup' ? { points: integer(data.points) } : {}),
  };
}

export function submitCompetition(api: ApiClient, kind: CompetitionKind, body: CompetitionRequest, idempotencyKey: string) {
  if (body.placements.length === 0) {
    throw new ApiError(422, 'NO_SPECIMENS', 'Place at least one piece before submitting an attempt.');
  }
  const path = kind === 'championship' ? '/v1/championship/attempt' : '/v1/guild-cup/contribute';
  return api.request(path, value => {
    const result = decodeCompetitionResult(value, kind);
    if (result.day !== body.day || result.attemptNumber !== body.attemptNumber) throw new ApiProtocolError();
    return result;
  }, { method: 'POST', body, idempotencyKey });
}
