import {
  advanceDailyStorm, completeDailyStorm, DAILY_STORM, dailyStormClientView, dailyStormMedal, dailyStormPhase,
  dailyStormDecisionScore, dailyStormEmoji, dailyStormThreats, dailyStormTray, revealDailyStorm, resolveStorm, submitDailyStormPlacement,
  isFlora, pieceCell, updateDailyStormPlacement, validateBoard, type Board, type DailyStormAttempt, type Storm, type TrayPlacement, type Wind,
} from '@bloomshock/engine';
import { ApiProtocolError, record } from '../net/api';
import { WEB_BASE_URL } from '../links/web-url';

export const placementMs = DAILY_STORM.placementSeconds * 1000;
export const stormMs = DAILY_STORM.stormSeconds * 1000;
export const decisionMs = DAILY_STORM.decisionSeconds * 1000;
export const tray = dailyStormTray();
export type StormView = ReturnType<typeof dailyStormClientView>;
export type StormPhase = ReturnType<typeof dailyStormPhase>;
type ResolvedStorm = StormView['storms'][number];

export function stormOutcome(storm?: ResolvedStorm) {
  const shattered = storm?.events.filter(event => event.kind === 'resolution' && event.result.outcome === 'shattered').length ?? 0;
  const survived = storm?.board.pieces.filter(piece => isFlora(piece) && !piece.plant.terminal).length ?? 0;
  const reacted = storm?.events.some(event => event.kind === 'resolution' &&
    event.result.outcome === 'accepted' && event.candidate.plan.reaction.id !== null);
  const mark = shattered ? 'Shattered' : reacted ? 'Reaction' : storm?.harvested.length ? 'Harvested'
    : survived ? 'Held' : 'No specimens';
  return { shattered, survived, mark } as const;
}

export function runOutcome(storms: StormView['storms']) {
  const last = stormOutcome(storms.at(-1));
  return {
    shattered: storms.reduce((total, storm) => total + stormOutcome(storm).shattered, 0),
    survived: storms.reduce((total, storm) => total + storm.harvested.length, last.survived),
  };
}

export interface StormResult {
  score: number;
  par: number;
  medal: ReturnType<typeof dailyStormMedal>['medal'];
  parDelta: number;
  realizedAppraisal: number;
  percentile: number | null;
  share: string | null;
  shareCode?: string | null;
}

export function confirmedDailyShare(platform: string, action: string) {
  return platform === 'ios' && action === 'sharedAction';
}

export interface RankedStormView extends StormView {
  attemptId: string;
  dayNumber: number;
  revealedAtMs: number;
  submittedAtMs: number | null;
  streak: number;
  result: StormResult | null;
}

export function decodeRankedStorm(value: unknown): RankedStormView {
  const data = record(value);
  if (typeof data?.attemptId !== 'string' || typeof data.revealedAtMs !== 'number' ||
    typeof data.streak !== 'number' || typeof data.dayNumber !== 'number' || data.mode !== 'ranked' || !Array.isArray(data.forecast) ||
    data.forecast.length !== DAILY_STORM.stormCount || !Array.isArray(record(data.board)?.pieces) ||
    !Array.isArray(data.threats) || !Array.isArray(data.storms) ||
    !['placement', 'submitted', 'decision', 'resolution', 'complete'].includes(String(data.phase))) {
    throw new ApiProtocolError('Daily Storm didn’t load. Try again.');
  }
  if (data.result !== null && (typeof record(data.result)?.score !== 'number' || typeof record(data.result)?.par !== 'number')) {
    throw new ApiProtocolError('Your score didn’t load. Try again.');
  }
  return value as RankedStormView;
}

export function placementsFromBoard(board: Board): readonly TrayPlacement[] {
  const remaining = tray.filter(item => item.kind !== 'flora' && item.kind !== 'titan');
  return board.pieces.map(piece => {
    if (isFlora(piece)) return { pieceId: piece.plant.id, cell: pieceCell(piece) };
    const index = remaining.findIndex(item => item.kind === piece.kind);
    const [item] = index < 0 ? [] : remaining.splice(index, 1);
    if (!item) throw new ApiProtocolError('Your board didn’t load. Try again.');
    return { pieceId: item.id, cell: pieceCell(piece), ...(piece.kind === 'copper_reed' ? { redirect: piece.redirect } : {}) };
  });
}

export interface ArchivedStorm { day: number; dayNumber: number; seed: string; entryTicket?: string }

export function decodeArchived(value: unknown): ArchivedStorm {
  const data = record(value);
  if (typeof data?.day !== 'number' || !Number.isSafeInteger(data.day) || data.day !== data.utcDay ||
      typeof data.dayNumber !== 'number' || !Number.isSafeInteger(data.dayNumber) ||
      typeof data.seed !== 'string' || !data.seed) throw new ApiProtocolError('That past storm isn’t available.');
  return { day: data.day, dayNumber: data.dayNumber, seed: data.seed,
    ...(typeof data.entryTicket === 'string' ? { entryTicket: data.entryTicket } : {}) };
}

export function chooseArchive(archives: readonly ArchivedStorm[], dayNumber?: number) {
  return dayNumber === undefined ? archives[0] : archives.find(storm => storm.dayNumber === dayNumber);
}

export function rankedPhase(view: RankedStormView, now: number): StormPhase {
  const { submittedAtMs, ...state } = view;
  return dailyStormPhase({
    ...state, seed: 0, placement: state.board, updatedAtMs: state.revealedAtMs,
    ...(submittedAtMs === null ? {} : { submittedAtMs }),
  }, now);
}

export function revealPractice(day: number, seed: DailyStormAttempt['seed'], now: number) {
  return revealDailyStorm('practice', day, seed, now).attempt;
}

export function restorePractice(raw: string | undefined, now: number): DailyStormAttempt | undefined {
  try {
    const attempt = JSON.parse(raw ?? 'null') as DailyStormAttempt | null;
    if (!attempt || attempt.mode !== 'practice' || !Array.isArray(attempt.forecast) ||
        attempt.forecast.length !== DAILY_STORM.stormCount || !Array.isArray(attempt.storms) ||
        !Number.isFinite(attempt.revealedAtMs) || !Number.isFinite(attempt.updatedAtMs)) return;
    validateBoard(attempt.placement);
    validateBoard(attempt.board);
    const time = Math.max(now, attempt.updatedAtMs);
    return attempt.submittedAtMs === undefined ? submitDailyStormPlacement(attempt, time) : advanceDailyStorm(attempt, time);
  } catch { return; }
}

export function putPiece(placements: readonly TrayPlacement[], pieceId: string, cell: number, redirect: Wind) {
  const next = placements.filter(piece => piece.pieceId !== pieceId && piece.cell !== cell);
  const isReed = tray.find(piece => piece.id === pieceId)?.kind === 'copper_reed';
  return [...next, { pieceId, cell, ...(isReed ? { redirect } : {}) }];
}

export function placePractice(attempt: DailyStormAttempt, placements: readonly TrayPlacement[], now: number) {
  return updateDailyStormPlacement(attempt, placements, Math.max(attempt.updatedAtMs, now));
}

export function stormTiming(revealedAtMs: number, now: number) {
  const placementEnds = revealedAtMs + placementMs;
  const elapsed = Math.max(0, now - placementEnds);
  const index = Math.min(DAILY_STORM.stormCount - 1, Math.floor(elapsed / stormMs));
  const starts = placementEnds + index * stormMs;
  return { index, placementEnds, decisionEnds: starts + decisionMs, resolutionEnds: starts + stormMs };
}

export function effectiveThreats(threats: ReturnType<typeof dailyStormThreats>) {
  return threats.map(threat => ({ ...threat,
    shatterPercent: threat.glassShell ? 0 : threat.shatterPercent,
    interceptPercent: threat.glassShell ? threat.shatterPercent : 0,
  }));
}

export function* forecastThreatSteps(board: Board, forecast: readonly Storm[]) {
  for (const storm of forecast) {
    const risks = effectiveThreats(dailyStormThreats(board, storm));
    yield risks;
    board = resolveStorm(board, storm, { nowMs: 0, fixedWeight: true, decideShatter: () => false }).board;
  }
}

export function forecastThreats(board: Board, forecast: readonly Storm[]) {
  return [...forecastThreatSteps(board, forecast)];
}

export function skipEmptyPractice(attempt: DailyStormAttempt, now: number): DailyStormAttempt {
  if (attempt.mode !== 'practice' || now < attempt.revealedAtMs + placementMs) return attempt;
  const current = advanceDailyStorm(attempt, Math.max(now, attempt.updatedAtMs));
  if (current.board.pieces.some(piece => isFlora(piece) && !piece.plant.terminal)) return current;
  const finish = current.revealedAtMs + placementMs + DAILY_STORM.stormCount * stormMs;
  return advanceDailyStorm(current, Math.max(now, current.updatedAtMs, finish));
}

/** Four lines: the day, the five storms, the medal and the link. */
export function dailyShareCard({ dayNumber, code, storms, score, par }: {
  readonly dayNumber: number; readonly code: string; readonly storms: StormView['storms']; readonly score: number; readonly par: number;
}): string | null {
  if (!Number.isSafeInteger(dayNumber) || dayNumber < 1 || storms.length !== DAILY_STORM.stormCount || par <= 0 ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(code) || code === 'practice') return null;
  const { medal, parDelta } = dailyStormMedal(score, par);
  return [
    `Bloomshock Daily Storm #${dayNumber}`,
    storms.map(storm => dailyStormEmoji(storm)).join(''),
    `${medal} · ${100 + parDelta}% of Par`,
    `${WEB_BASE_URL}/d/${dayNumber}/${code}`,
  ].join('\n');
}

export function scorePractice(attempt: DailyStormAttempt, share?: { dayNumber: number; code: string },
  preparedPar?: { forecast: readonly Storm[]; value: number }): StormResult {
  const { score, par, realizedAppraisal } = attempt.mode === 'practice' && attempt.finishedAtMs !== undefined &&
    preparedPar?.forecast === attempt.forecast
    ? {
      score: dailyStormDecisionScore(attempt.placement, attempt.forecast, attempt.storms.map(storm => storm.presented)),
      par: preparedPar.value,
      realizedAppraisal: attempt.storms.reduce((sum, storm) => sum + storm.appraisal, 0),
    }
    : completeDailyStorm(attempt);
  return { score, par, realizedAppraisal, ...dailyStormMedal(score, par), percentile: null,
    share: share ? dailyShareCard({ ...share, storms: attempt.storms, score, par }) : null };
}

export function orderTray(placed: ReadonlySet<string>) {
  return [...tray.filter(item => !placed.has(item.id)), ...tray.filter(item => placed.has(item.id))];
}

export function nextTrayPiece(placements: readonly TrayPlacement[]) {
  const placed = new Set(placements.map(piece => piece.pieceId));
  return tray.find(item => !placed.has(item.id))?.id;
}

export function beginPracticePlacement(attempt: DailyStormAttempt, now: number): DailyStormAttempt {
  if (attempt.mode !== 'practice' || attempt.submittedAtMs !== undefined || attempt.updatedAtMs !== attempt.revealedAtMs) return attempt;
  const started = Math.max(now, attempt.revealedAtMs);
  return { ...attempt, revealedAtMs: started, updatedAtMs: started };
}
