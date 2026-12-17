import { createHmac } from 'node:crypto';
import {
  dailyStormBoard, dailyStormDecisionScore, dailyStormForecast, dailyStormPar, dailyStormTray, isFlora,
  pieceCell, rankedLoadout, realizeDailyStorm, utcDay,
} from '@bloomshock/engine';
import type { Storm, StormDecision, StormEvent, TrayPlacement } from '@bloomshock/engine';
import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';
import type { Json, SeasonsRow } from '../store/index.js';

export const dayMs = 86_400_000;

export interface CompetitiveRequest {
  day: number;
  attemptNumber: number;
  placements: TrayPlacement[];
  decisions?: { cell: number; choice: StormDecision }[][];
}

const tray = dailyStormTray().map(({ id, kind }) => ({ virtualId: id, kind }));
export const championshipLoadout = rankedLoadout({ kind: 'botanical_championship', standardizedPool: tray });
export const cupLoadout = rankedLoadout({ kind: 'guild_conservation_cup', virtualInventory: tray });
type Mode = 'championship' | 'guild-cup';

export function seasonView(season: SeasonsRow) {
  return { id: season.id, startsAtMs: season.starts_at, endsAtMs: season.resets_at };
}

export function dailyWindow(season: SeasonsRow, now: number, limit: number, used: number) {
  const day = utcDay(now);
  return { season: seasonView(season), day, nextResetAtMs: (day + 1) * dayMs, remainingAttempts: limit - used };
}

function forecastFor(deps: AppDeps, mode: Mode, day: number, number: number) {
  const seed = createHmac('sha256', deps.config.serverSecret).update(mode + '\0' + day + '\0' + number).digest('hex');
  return { seed, forecast: dailyStormForecast(seed) };
}

export function nextForecast(deps: AppDeps, mode: Mode, day: number, attemptNumber: number) {
  const { forecast } = forecastFor(deps, mode, day, attemptNumber);
  return { attemptNumber, forecast, par: dailyStormPar(forecast) };
}

export function assertAttemptSlot(input: CompetitiveRequest, day: number, used: number, limit: number) {
  if (input.day !== day) throw new HttpError(409, 'STALE_ATTEMPT', 'Refresh the forecast before submitting.');
  if (used >= limit) throw new HttpError(409, 'ATTEMPT_LIMIT', 'All ranked attempts for this UTC day have been used.');
  if (input.attemptNumber !== used + 1) throw new HttpError(409, 'STALE_ATTEMPT', 'Refresh the forecast before submitting.');
}

function eventView(event: StormEvent) {
  if ('candidate' in event) {
    const { cell, from, source, plan } = event.candidate;
    return { phase: event.phase, kind: event.kind, cell, from: from ?? null, source,
      weather: plan.weather, depth: plan.depth, reaction: plan.reaction.id,
      outcome: event.kind === 'resolution' ? event.result.outcome : null };
  }
  return event.kind === 'bolt' ? { ...event, redirect: event.redirect ?? null } : event;
}

/** Engine-only gameplay inputs for both modes. Paid and personal account state cannot enter here. */
function resolveAttempt(seed: string, forecast: readonly Storm[], placements: readonly TrayPlacement[],
  decisions: CompetitiveRequest['decisions']) {
  const initial = dailyStormBoard(placements);
  const available = new Set(initial.pieces.filter(isFlora).map(pieceCell));
  // Validate on the branch where every plant survives, independent of the private shatter rolls.
  const choices = decisions?.map(storm => {
    const byCell: Record<number, StormDecision> = {};
    for (const { cell, choice } of storm) {
      if (Object.hasOwn(byCell, cell) || !available.has(cell)) {
        throw new HttpError(422, 'INVALID_DECISION', 'Choose distinct plant anchors that have not been harvested.');
      }
      byCell[cell] = choice;
      if (choice === 'harvest') available.delete(cell);
    }
    return byCell;
  });
  let board = initial;
  const storms = forecast.map((storm, index) => {
    const realized = realizeDailyStorm(board, storm, seed, choices?.[index] ?? {},
      index === forecast.length - 1);
    board = realized.board;
    return { ...realized, events: realized.events.map(eventView) };
  });
  return {
    score: dailyStormDecisionScore(initial, forecast, storms.map(storm => storm.presented)),
    par: dailyStormPar(forecast),
    realizedAppraisal: storms.reduce((sum, storm) => sum + storm.appraisal, 0),
    storms, board,
  };
}

export function competitiveResult(deps: AppDeps, mode: Mode, window: ReturnType<typeof dailyWindow>,
  loadout: typeof championshipLoadout, input: CompetitiveRequest) {
  const ids = new Set(loadout.pieces.map(piece => piece.virtualId));
  if (input.placements.some(piece => !ids.has(piece.pieceId))) {
    throw new HttpError(422, 'INVALID_TRAY_PIECE', 'Choose a piece from the virtual inventory.');
  }
  const { seed, forecast } = forecastFor(deps, mode, window.day, input.attemptNumber);
  return {
    season: window.season, day: window.day, attemptNumber: input.attemptNumber,
    remainingAttempts: window.remainingAttempts - 1, ...resolveAttempt(seed, forecast, input.placements, input.decisions),
  };
}

export function competitiveJson(value: object): Json {
  return JSON.parse(JSON.stringify(value));
}
