import { utcDay } from '@bloomshock/engine';
import { assertAccountActive, requireHandle } from '../auth.js';
import { HttpError } from '../errors.js';
import { provisional } from '../game-config.js';
import { withIdempotency } from '../idempotency.js';
import type { AppDeps } from '../runtime.js';
import type { Reader } from '../store/index.js';
import {
  assertAttemptSlot, championshipLoadout, competitiveJson, competitiveResult, dailyWindow, dayMs, nextForecast, seasonView,
} from './competitive-modes.js';
import type { CompetitiveRequest } from './competitive-modes.js';
import { publicHandle } from './moderation.js';
import { requireSeason } from './seasons.js';
import { lockAccounts } from './wallet.js';

export const championshipLimit = championshipLoadout.attemptsPerUtcDay!;
const settings = provisional.championship;
const leaderboardSize = 100;

function dailyScores(attempts: readonly { score: number }[]) {
  const bestDailyScores = attempts.map(row => row.score).sort((a, b) => b - a).slice(0, settings.dailyScores);
  return { bestDailyScores, dailyTotal: bestDailyScores.reduce((sum, score) => sum + score, 0) };
}

async function seasonScore(tx: Reader, accountId: string, seasonId: string) {
  // A 30-day season intersects at most 31 UTC days, each bounded by the attempt key.
  const attempts = await tx.find('championship_attempts', { account_id: accountId, season_id: seasonId },
    { orderBy: [['day', 'asc']] });
  const days = new Map<number, typeof attempts>();
  for (const attempt of attempts) {
    const entries = days.get(attempt.day);
    if (entries) entries.push(attempt);
    else days.set(attempt.day, [attempt]);
  }
  return [...days.values()].reduce((total, entries) => total + dailyScores(entries).dailyTotal, 0);
}

async function viewerStanding(tx: Reader, seasonId: string, viewerId: string, score: number) {
  const handle = await publicHandle(tx, viewerId, viewerId);
  return handle ? { handle, seasonScore: score, rank: await tx.championshipRank(seasonId, score) } : null;
}

async function topStandings(tx: Reader, seasonId: string, viewerId: string) {
  const entries: { handle: string; seasonScore: number; rank: number }[] = [];
  let position = 0;
  let rank = 0;
  let previous: number | undefined;
  while (entries.length < leaderboardSize) {
    const page = await tx.championshipStandings(seasonId, leaderboardSize, position);
    for (const row of page) {
      position++;
      if (row.score !== previous) rank = position;
      previous = row.score;
      const handle = await publicHandle(tx, row.account_id, viewerId);
      if (handle) entries.push({ handle, seasonScore: row.score, rank });
      if (entries.length === leaderboardSize) break;
    }
    if (page.length < leaderboardSize) break;
  }
  return entries;
}

export function championshipStatus(deps: AppDeps, accountId: string) {
  return deps.store.read(async tx => {
    const now = deps.clock.now();
    const season = await requireSeason(tx, now);
    const account = (await tx.get('accounts', accountId))!;
    const unlocksAtMs = account.created_at + settings.unlockDay * dayMs;
    const unlocked = now >= unlocksAtMs;
    const attempts = await tx.find('championship_attempts', { account_id: accountId, day: utcDay(now) });
    const window = dailyWindow(season, now, championshipLimit, attempts.length);
    const own = await tx.get('championship_seasons', { season_id: season.id, account_id: accountId });
    const viewer = own ? await viewerStanding(tx, season.id, accountId, own.score) : null;
    return {
      ...window, unlocked, unlocksAtMs, pool: championshipLoadout.pieces, ...dailyScores(attempts),
      next: unlocked && window.remainingAttempts ? nextForecast(deps, 'championship', window.day, attempts.length + 1) : null,
      seasonScore: own?.score ?? 0, seasonRank: viewer?.rank ?? null,
    };
  });
}

export function championshipAttempt(deps: AppDeps, accountId: string, key: string, input: CompetitiveRequest) {
  return deps.store.transaction(async tx => {
    const account = (await lockAccounts(tx, [accountId])).get(accountId)!;
    assertAccountActive(account);
    const now = deps.clock.now();
    return withIdempotency(tx, { accountId, scope: 'championship.attempt', key, body: competitiveJson(input), nowMs: now }, async () => {
      if (utcDay(now - account.created_at) < settings.unlockDay) {
        throw new HttpError(409, 'CHAMPIONSHIP_LOCKED', 'Championship unlocks on account Day 4.');
      }
      requireHandle(account);
      const season = await requireSeason(tx, now);
      const attempts = await tx.find('championship_attempts', { account_id: accountId, day: utcDay(now) });
      const window = dailyWindow(season, now, championshipLimit, attempts.length);
      assertAttemptSlot(input, window.day, attempts.length, championshipLimit);
      const result = competitiveResult(deps, 'championship', window, championshipLoadout, input);
      await tx.insert('championship_attempts', {
        account_id: accountId, day: window.day, attempt_number: input.attemptNumber, season_id: season.id, score: result.score,
      });
      const score = await seasonScore(tx, accountId, season.id);
      const standing = { season_id: season.id, account_id: accountId };
      if (!await tx.insertIfAbsent('championship_seasons', { ...standing, score })) {
        await tx.update('championship_seasons', standing, { score });
      }
      return { status: 200, body: competitiveJson({ ...result, ...dailyScores([...attempts, result]), seasonScore: score }) };
    });
  });
}

export function championshipLeaderboard(deps: AppDeps, viewerId: string) {
  return deps.store.read(async tx => {
    const season = await requireSeason(tx, deps.clock.now());
    const own = await tx.get('championship_seasons', { season_id: season.id, account_id: viewerId });
    const viewer = own ? await viewerStanding(tx, season.id, viewerId, own.score) : null;
    const entries = await topStandings(tx, season.id, viewerId);
    return { season: seasonView(season), entries, viewer };
  });
}
