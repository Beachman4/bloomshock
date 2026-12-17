import {
  dailyStormBoard, dailyStormTray, isFlora, pieceCell, plantAppraisal, rankedLoadout,
  resolveStorm, utcDay, DAILY_STORM, type DailyStormAttempt, type StormDecision, type TrayPlacement,
} from '@bloomshock/engine';
import { ApiError, ApiProtocolError, ApiUnavailableError } from '../net/api';

export const competitionPool = dailyStormTray().map(({ id, kind }) => ({ virtualId: id, kind }));
export const championshipLoadout = rankedLoadout({
  kind: 'botanical_championship', standardizedPool: competitionPool,
});
export const cupLoadout = rankedLoadout({ kind: 'guild_conservation_cup', virtualInventory: competitionPool });
export const championshipAttemptCap = championshipLoadout.attemptsPerUtcDay!;
export const championshipCountingAttempts = 5;

export function championshipBestFive(scores: readonly number[]) {
  const best = scores.slice().sort((a, b) => b - a).slice(0, championshipCountingAttempts);
  return { best, total: best.length ? best.reduce((sum, score) => sum + score, 0) : null };
}

export function championshipWindow(attemptsUsed: number, nowMs: number) {
  const day = utcDay(nowMs);
  const midnight = new Date(nowMs);
  midnight.setUTCHours(24, 0, 0, 0);
  return {
    day,
    resetsAtMs: midnight.getTime(),
    attemptsLeft: Math.max(0, championshipAttemptCap - attemptsUsed),
  };
}

export function competitionFailure(error: unknown) {
  if (error instanceof ApiUnavailableError) return {
    kind: 'offline' as const, message: 'Reconnect to see the latest competition results.',
  };
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return {
      kind: error.code === 'GUILD_REQUIRED' ? 'join' as const : 'blocked' as const,
      message: error.status === 404 && (error.code === 'NOT_FOUND' || error.code === 'HTTP_ERROR')
        ? 'This competition is unavailable right now.' : error.message,
    };
  }
  return {
    kind: 'unavailable' as const,
    message: error instanceof ApiProtocolError
      ? 'Competition details could not load.' : 'Competition service is unavailable right now.',
  };
}

export type CompetitionRequest = {
  day: number;
  attemptNumber: number;
  placements: readonly TrayPlacement[];
  decisions: readonly (readonly { cell: number; choice: StormDecision }[])[];
};

// Show a planning preview while the server keeps the shatter rolls private.
export function advanceCompetitionPlan(attempt: DailyStormAttempt, now: number): DailyStormAttempt {
  if (attempt.finishedAtMs !== undefined) return attempt;
  const placementEnds = attempt.revealedAtMs + DAILY_STORM.placementSeconds * 1000;
  if (now < placementEnds) return attempt;
  const stormMs = DAILY_STORM.stormSeconds * 1000;
  let next = { ...attempt, submittedAtMs: placementEnds, updatedAtMs: now };
  while (next.storms.length < next.forecast.length) {
    const index = next.storms.length;
    if (now < placementEnds + index * stormMs + DAILY_STORM.decisionSeconds * 1000) break;
    const targets = next.board.pieces.filter(isFlora).filter(piece => next.pending[pieceCell(piece)] === 'harvest');
    const harvested = targets.map(pieceCell);
    const board = { ...next.board, pieces: next.board.pieces.filter(piece => !harvested.includes(pieceCell(piece))) };
    const storm = resolveStorm(board, next.forecast[index]!, { nowMs: 0, fixedWeight: true, decideShatter: () => false });
    next = { ...next, board: storm.board, pending: {}, storms: [...next.storms, {
      board: storm.board, events: storm.events, harvested,
      presented: next.pending,
      appraisal: targets.reduce((value, piece) => value + plantAppraisal(piece.plant), 0),
    }] };
  }
  const finishedAtMs = placementEnds + next.forecast.length * stormMs;
  return now >= finishedAtMs ? { ...next, finishedAtMs } : next;
}

export function chooseCompetitionDecision(attempt: DailyStormAttempt, cell: number, choice: StormDecision, now: number) {
  const next = advanceCompetitionPlan(attempt, now);
  const elapsed = now - attempt.revealedAtMs - DAILY_STORM.placementSeconds * 1000;
  if (elapsed < 0 || next.finishedAtMs !== undefined ||
      elapsed % (DAILY_STORM.stormSeconds * 1000) >= DAILY_STORM.decisionSeconds * 1000 ||
      !next.board.pieces.some(piece => isFlora(piece) && pieceCell(piece) === cell)) {
    return next;
  }
  return { ...next, pending: { ...next.pending, [cell]: choice } };
}

export function competitionRequest(attempt: DailyStormAttempt, attemptNumber: number,
  placements: readonly TrayPlacement[]): CompetitionRequest {
  // Empty storm entries preserve the index of each later choice.
  const decisions = attempt.storms.map(storm => Object.entries(storm.presented)
    .flatMap(([cell, choice]) => choice ? [{ cell: Number(cell), choice }] : []));
  return { day: attempt.day, attemptNumber, placements, decisions };
}

export function createCompetitionPlan(day: number, forecast: DailyStormAttempt['forecast'], now: number): DailyStormAttempt {
  const board = dailyStormBoard([]);
  return { mode: 'practice', day, seed: 0, forecast, updatedAtMs: now, revealedAtMs: now,
    placement: board, board, pending: {}, storms: [] };
}
