import { floorStable } from './math.js';
import { DAILY_STORM, WEATHER } from './constants.js';
import { applyStrike, plantAppraisal, utcDay } from './chemistry.js';
import { EngineError } from './errors.js';
import { isFlora, pieceCell, resolveStorm, stormPlantGroups, validateBoard } from './grid.js';
import type { FloraPiece, StormEvent, StormResult } from './grid.js';
import { dailyStormForecastStream, dailyStormShatterRoll } from './prng.js';
import type { SeedKey } from './prng.js';
import type { Board, BoardPiece, CellId, Plant, Storm, StrikeWeather, Wind } from './types.js';

const config = DAILY_STORM;
const placementMs = config.placementSeconds * 1000;
const stormMs = config.stormSeconds * 1000;
const decisionMs = config.decisionSeconds * 1000;
const weatherTypes = ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'] as const;

export type StormDecision = 'harvest' | 'hold';
export type StormDecisions = Readonly<Partial<Record<CellId, StormDecision>>>;

export function dailyStormForecast(daySeed: SeedKey): readonly Storm[] {
  const random = dailyStormForecastStream(daySeed).nextDouble;
  const remaining: StrikeWeather[] = [...weatherTypes];
  const forecast: Storm[] = [];
  while (remaining.length) {
    const weight = (weather: StrikeWeather) => Math.round(WEATHER.odds[weather] * 100);
    let ticket = Math.floor(random() * remaining.reduce((sum, weather) => sum + weight(weather), 0));
    const index = remaining.findIndex(weather => (ticket -= weight(weather)) < 0);
    const [weather] = remaining.splice(index, 1);
    const wind = WEATHER.winds[Math.floor(random() * WEATHER.winds.length)]!;
    forecast.push({ weather: weather!, wind });
  }
  return forecast;
}

export type TrayKind = BoardPiece['kind'];

export interface TrayPlacement {
  readonly pieceId: string;
  readonly cell: CellId;
  readonly redirect?: Wind;
}

export function dailyStormTray(): readonly { readonly id: string; readonly kind: TrayKind }[] {
  return (Object.keys(config.tray) as TrayKind[]).flatMap(kind =>
    Array.from({ length: config.tray[kind] }, (_, index) => ({ id: `${kind}-${index + 1}`, kind })));
}

function trayPlant(id: string, titan: boolean): Plant {
  return {
    id, rarity: 'epic', weightGrams: config.weightGrams,
    baseValue: config.floraBaseValue * (titan ? config.titanMultiplier : 1),
    strikes: [], checksUsed: 0, goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0,
  };
}

export function dailyStormBoard(placements: readonly TrayPlacement[]): Board {
  const tray = new Map(dailyStormTray().map(piece => [piece.id, piece.kind]));
  const pieces: BoardPiece[] = [];
  for (const { pieceId, cell, redirect } of placements) {
    const kind = tray.get(pieceId);
    if (!kind) throw new EngineError('INVALID_TRAY_PIECE', 'Each Daily Storm tray piece may be placed at most once.');
    tray.delete(pieceId);
    if (kind === 'flora' || kind === 'titan') {
      const cells = kind === 'flora' ? [cell] : [cell, cell + 1, cell + config.columns, cell + config.columns + 1];
      pieces.push({ kind, cells, plant: trayPlant(pieceId, kind === 'titan') });
    } else if (kind === 'copper_reed') {
      if (!redirect) throw new EngineError('MISSING_REDIRECT', 'Choose an orthogonal redirect for the Reed.');
      pieces.push({ kind, cell, redirect });
    } else {
      pieces.push({ kind, cell });
    }
  }
  const board = { rows: config.rows, columns: config.columns, pieces: pieces.sort((a, b) => pieceCell(a) - pieceCell(b)) };
  validateBoard(board);
  return board;
}

function living(board: Board): FloraPiece[] {
  return board.pieces.filter(isFlora).filter(piece => !piece.plant.terminal);
}

function harvestDecisions(board: Board, decisions: StormDecisions) {
  let appraisal = 0;
  const cells: CellId[] = [];
  const pieces = board.pieces.filter(piece => {
    if (!isFlora(piece)) return true;
    const cell = pieceCell(piece);
    if (decisions[cell] !== 'harvest') return true;
    if (!piece.plant.terminal) {
      appraisal += plantAppraisal(piece.plant);
      cells.push(cell);
    }
    return false;
  });
  return { board: { ...board, pieces }, appraisal, cells };
}

function allSurvive(board: Board, storm: Storm) {
  return resolveStorm(board, storm, { nowMs: 0, fixedWeight: true, decideShatter: () => false });
}

type Resolution = Extract<StormEvent, { kind: 'resolution' }>;

function riskyStrikes(result: StormResult): Resolution[] {
  return result.events.filter((event): event is Resolution =>
    event.kind === 'resolution' && event.candidate.plan.shatterProbability > 0);
}

/** Nominal odds for this board, assuming every live bed holds. */
export function dailyStormThreats(board: Board, storm: Storm) {
  return allSurvive(board, storm).events.flatMap(event => event.kind === 'resolution' ? [{
    cell: event.candidate.cell, weather: event.candidate.plan.weather, reaction: event.candidate.plan.reaction,
    shatterPercent: Math.round(100 * event.candidate.plan.shatterProbability),
    glassShell: event.candidate.plant.glassShell,
  }] : []);
}

function expectedAppraisals(result: StormResult): ReadonlyMap<CellId, number> {
  const expectations = new Map(living(result.board).map(piece => [pieceCell(piece), plantAppraisal(piece.plant)]));
  for (const { candidate, result: strike } of riskyStrikes(result)) {
    const p = candidate.plan.shatterProbability;
    expectations.set(candidate.cell, (1 - p) * plantAppraisal(strike.plant) +
      (candidate.plant.glassShell ? p * plantAppraisal(candidate.plant) : 0));
  }
  return expectations;
}

/** I-16. The forecast storm is simulated with every plant held. */
export function referenceStormDecisions(board: Board, storm: Storm): StormDecisions {
  const expectations = expectedAppraisals(allSurvive(board, storm));
  return Object.fromEntries(living(board).map(piece => [
    pieceCell(piece), expectations.get(pieceCell(piece))! >= plantAppraisal(piece.plant) ? 'hold' : 'harvest',
  ]));
}

function summableBoard(result: Board): Board {
  return { ...result, pieces: result.pieces.filter(piece => !isFlora(piece) || !piece.plant.terminal) };
}

function scoreKey(board: Board): string {
  // Geometry and initial plant values are fixed across branches. Only live
  // cells, accepted weather, checks, reaction count and shell can affect future EV.
  return JSON.stringify(living(board).map(({ cells, plant }) => [
    Math.min(...cells), plant.strikes.join(','), plant.checksUsed, plant.goodReactions, plant.glassShell,
  ]));
}

function scoreBranches(success: StormResult, visit: (board: Board, probability: number) => void): void {
  const risky = riskyStrikes(success).map(({ candidate }) => ({
    cell: candidate.cell, p: candidate.plan.shatterProbability,
    failure: applyStrike(candidate.plant, candidate.plan, { nowMs: 0, failed: true, fixedWeight: true }).plant,
  }));
  if (!risky.length) {
    visit(success.board, 1);
    return;
  }
  const failures = new Map<CellId, Plant>();
  function branch(index: number, mass: number): void {
    const roll = risky[index];
    if (!roll) {
      const pieces = success.board.pieces.flatMap(piece => {
        const failure = isFlora(piece) ? failures.get(pieceCell(piece)) : undefined;
        if (!failure) return [piece];
        return failure.terminal ? [] : [{ ...piece, plant: failure } as FloraPiece];
      });
      visit({ ...success.board, pieces }, mass);
      return;
    }
    branch(index + 1, mass * (1 - roll.p));
    failures.set(roll.cell, roll.failure);
    branch(index + 1, mass * roll.p);
    failures.delete(roll.cell);
  }
  branch(0, 1);
}

function checkForecast(forecast: readonly Storm[]): void {
  if (forecast.length !== config.stormCount ||
      new Set(forecast.map(storm => storm.weather)).size !== config.stormCount ||
      forecast.some(storm => storm.weather === 'clear' || !weatherTypes.includes(storm.weather) ||
        !WEATHER.winds.includes(storm.wind))) {
    throw new EngineError('INVALID_FORECAST', 'Expected each non-Clear weather exactly once with valid winds.');
  }
}

function independentBoards(board: Board, remaining: readonly Storm[]): Board[] {
  const supports = board.pieces.filter(piece => !isFlora(piece));
  const possibleWet = new Set<CellId>();
  const beforeLightning = remaining.slice(0, remaining.findIndex(storm => storm.weather === 'lightning'));
  const rainAhead = beforeLightning.some(storm => storm.weather === 'rain');
  for (const piece of living(board)) {
    const plant = piece.plant;
    if (plant.strikes.includes('lightning')) continue;
    if (rainAhead || (plant.strikes.length === 0 && supports.some(support => support.kind === 'mist_fern'))) {
      possibleWet.add(pieceCell(piece));
      continue;
    }
    if (plant.strikes.at(-1) !== 'rain') continue;
    const broad = beforeLightning.filter(storm => (storm.weather === 'blood_moon' || storm.weather === 'aurora') &&
      !plant.strikes.includes(storm.weather));
    // Without upcoming Frost, the specimen can intercept at most one
    // fresh, guaranteed global hit and still be Wet at Lightning.
    const possibleShell = Number(plant.glassShell || beforeLightning.some(storm => storm.weather === 'frost'));
    const probe = { ...board, pieces: [...supports, piece] };
    const guaranteed = broad.filter(storm =>
      allSurvive(probe, storm).events.some(event => event.kind === 'resolution' && event.candidate.source === 'weather')).length;
    if (guaranteed <= possibleShell) possibleWet.add(pieceCell(piece));
  }
  return stormPlantGroups(board, remaining, possibleWet)
    .map(group => ({ ...board, pieces: [...supports, ...group].sort((a, b) => pieceCell(a) - pieceCell(b)) }));
}

function enumerateScore(initial: Board, forecast: readonly Storm[], decisions: readonly StormDecisions[], start: number): number {
  let states = new Map([[scoreKey(initial), { board: initial, mass: 1 }]]);
  let score = 0;
  for (let index = start; index < forecast.length; index++) {
    const storm = forecast[index]!;
    const next = new Map<string, { board: Board; mass: number }>();
    const final = index === forecast.length - 1;
    for (const entry of states.values()) {
      if (!final && states.size <= 32 && living(entry.board).length > 1) {
        const components = independentBoards(entry.board, forecast.slice(index));
        if (components.length > 1) {
          for (const component of components) score += entry.mass * enumerateScore(component, forecast, decisions, index);
          continue;
        }
      }
      const fixed = decisions[index] ?? {};
      let choices = fixed;
      let held: StormResult | undefined;
      if (living(entry.board).some(piece => fixed[pieceCell(piece)] === undefined)) {
        held = allSurvive(entry.board, storm);
        const expectations = expectedAppraisals(held);
        choices = Object.fromEntries(living(entry.board).map(piece => {
          const cell = pieceCell(piece);
          return [cell, fixed[cell] ?? (expectations.get(cell)! >= plantAppraisal(piece.plant) ? 'hold' : 'harvest')];
        }));
      }
      const harvested = harvestDecisions(entry.board, choices);
      score += entry.mass * harvested.appraisal;
      const result = held && harvested.cells.length === 0 ? held : allSurvive(harvested.board, storm);
      if (final) {
        // Linearity collapses the final Cartesian product, since no later
        // targeting depends on which subset survived this storm.
        for (const expected of expectedAppraisals(result).values()) score += entry.mass * expected;
      } else {
        scoreBranches(result, (survivors, p) => {
          if (living(survivors).length === 0) return;
          const key = scoreKey(survivors);
          const existing = next.get(key);
          if (existing) existing.mass += entry.mass * p;
          else next.set(key, { board: survivors, mass: entry.mass * p });
        });
      }
    }
    states = next;
  }
  return score;
}

/** I-17. Enumerate nominal rolls, merge boards, and factor independent plant groups. */
export function dailyStormDecisionScore(board: Board, forecast: readonly Storm[], decisions: readonly StormDecisions[] = []): number {
  checkForecast(forecast);
  validateBoard(board);
  return enumerateScore(summableBoard(board), forecast, decisions, 0);
}

export function dailyStormReferenceBoard(): Board {
  return dailyStormBoard([
    ...[0, 1, 2, 3, 8, 11].map((cell, index) => ({ pieceId: `flora-${index + 1}`, cell })),
    { pieceId: 'mist_fern-1', cell: 4 }, { pieceId: 'copper_reed-1', cell: 7, redirect: 'W' },
    { pieceId: 'titan-1', cell: 5 },
  ]);
}

export function dailyStormPar(forecast: readonly Storm[]): number {
  return dailyStormDecisionScore(dailyStormReferenceBoard(), forecast);
}

export interface RealizedStorm {
  readonly board: Board;
  readonly events: readonly StormEvent[];
  readonly harvested: readonly CellId[];
  readonly appraisal: number;
  readonly presented: StormDecisions;
}

export function realizeDailyStorm(board: Board, storm: Storm, seed: SeedKey, decisions: StormDecisions,
  final = false): RealizedStorm {
  const presented: StormDecisions = Object.fromEntries(living(board).map(piece => {
    const cell = pieceCell(piece);
    return [cell, decisions[cell] ?? 'hold'];
  }));
  const before = harvestDecisions(board, presented);
  const result = resolveStorm(before.board, storm, {
    nowMs: 0, fixedWeight: true,
    decideShatter: ({ cell, plan }) => dailyStormShatterRoll(seed, cell, plan.depth) < plan.shatterProbability,
  });
  const after = final ? harvestDecisions(result.board, Object.fromEntries(living(result.board)
    .map(piece => [pieceCell(piece), 'harvest']))) : { board: result.board, appraisal: 0, cells: [] };
  return {
    board: summableBoard(after.board), events: result.events, presented,
    harvested: [...before.cells, ...after.cells], appraisal: before.appraisal + after.appraisal,
  };
}

export interface DailyStormAttempt {
  readonly mode: 'ranked' | 'practice';
  readonly day: number;
  readonly seed: SeedKey;
  readonly forecast: readonly Storm[];
  readonly revealedAtMs: number;
  readonly updatedAtMs: number;
  readonly submittedAtMs?: number;
  readonly finishedAtMs?: number;
  readonly placement: Board;
  readonly board: Board;
  readonly pending: StormDecisions;
  readonly storms: readonly RealizedStorm[];
}

export interface RankedStormLedger {
  readonly attemptedDay?: number;
  readonly completedDay?: number;
  readonly streak?: number;
  readonly longestStreak?: number;
}

export function revealDailyStorm(mode: DailyStormAttempt['mode'], day: number, seed: SeedKey, nowMs: number,
  ledger: RankedStormLedger = {}) {
  const today = utcDay(nowMs);
  if (!Number.isSafeInteger(day) || day < 0 ||
      (mode === 'ranked' ? day !== today || day <= (ledger.attemptedDay ?? -1) : day >= today)) {
    throw new EngineError('ATTEMPT_UNAVAILABLE', 'Ranked reveal is once today, and practice is available on past days.');
  }
  const board = dailyStormBoard([]);
  const attempt: DailyStormAttempt = {
    mode, day, seed, forecast: dailyStormForecast(seed), revealedAtMs: nowMs, updatedAtMs: nowMs,
    placement: board, board, pending: {}, storms: [],
  };
  return { attempt, ledger: mode === 'ranked' ? { ...ledger, attemptedDay: day } : ledger };
}

export function advanceDailyStorm(state: DailyStormAttempt, nowMs: number): DailyStormAttempt {
  utcDay(nowMs);
  if (nowMs < state.updatedAtMs) throw new EngineError('TIME_REVERSED', 'Server timestamps must be nondecreasing.');
  if (state.finishedAtMs !== undefined) return state;
  let attempt = { ...state, updatedAtMs: nowMs };
  const placementEnd = attempt.revealedAtMs + placementMs;
  if (attempt.submittedAtMs === undefined) {
    if (nowMs < placementEnd) return attempt;
    attempt = { ...attempt, submittedAtMs: placementEnd };
  }
  while (attempt.storms.length < config.stormCount) {
    const index = attempt.storms.length;
    if (nowMs < placementEnd + index * stormMs + decisionMs) break;
    const result = realizeDailyStorm(attempt.board, attempt.forecast[index]!, attempt.seed,
      attempt.pending);
    attempt = { ...attempt, board: result.board, pending: {}, storms: [...attempt.storms, result] };
  }
  const finishedAtMs = placementEnd + config.stormCount * stormMs;
  if (nowMs >= finishedAtMs) {
    const last = attempt.storms.at(-1)!;
    const harvest = harvestDecisions(last.board, Object.fromEntries(living(last.board)
      .map(piece => [pieceCell(piece), 'harvest'])));
    const finalStorm = { ...last, board: harvest.board, harvested: [...last.harvested, ...harvest.cells],
      appraisal: last.appraisal + harvest.appraisal };
    return { ...attempt, finishedAtMs, board: harvest.board, storms: [...attempt.storms.slice(0, -1), finalStorm] };
  }
  return attempt;
}

export function dailyStormPhase(attempt: DailyStormAttempt, nowMs: number) {
  const placementEnd = attempt.revealedAtMs + placementMs;
  if (nowMs < placementEnd) return attempt.submittedAtMs === undefined ? 'placement' : 'submitted';
  const elapsed = nowMs - placementEnd;
  if (elapsed >= config.stormCount * stormMs) return 'complete';
  return elapsed % stormMs < decisionMs ? 'decision' : 'resolution';
}

/** Reveal the forecast and resolved storms without exposing the server's roll seed. */
export function dailyStormClientView(state: DailyStormAttempt, nowMs: number) {
  const attempt = advanceDailyStorm(state, nowMs);
  const phase = dailyStormPhase(attempt, nowMs);
  const placementEnd = attempt.revealedAtMs + placementMs;
  const elapsed = Math.max(0, nowMs - placementEnd);
  const index = Math.floor(elapsed / stormMs);
  const storm = attempt.forecast[index];
  return {
    day: attempt.day, mode: attempt.mode, forecast: attempt.forecast,
    board: attempt.board, phase, storms: attempt.storms, pending: attempt.pending,
    remainingDecisionMs: phase === 'decision' ? decisionMs - elapsed % stormMs : 0,
    threats: storm && (phase === 'placement' || phase === 'submitted' || phase === 'decision')
      ? dailyStormThreats(attempt.board, storm) : [],
  };
}

export function updateDailyStormPlacement(state: DailyStormAttempt, placements: readonly TrayPlacement[],
  nowMs: number): DailyStormAttempt {
  const attempt = advanceDailyStorm(state, nowMs);
  if (attempt.submittedAtMs !== undefined) throw new EngineError('PLACEMENT_CLOSED', 'The submitted board is immutable.');
  const board = dailyStormBoard(placements);
  return { ...attempt, placement: board, board };
}

export function submitDailyStormPlacement(state: DailyStormAttempt, nowMs: number): DailyStormAttempt {
  const attempt = advanceDailyStorm(state, nowMs);
  return attempt.submittedAtMs === undefined ? { ...attempt, submittedAtMs: nowMs } : attempt;
}

export function decideDailyStorm(state: DailyStormAttempt, cell: CellId, choice: StormDecision, nowMs: number) {
  const attempt = advanceDailyStorm(state, nowMs);
  if (dailyStormPhase(attempt, nowMs) !== 'decision' ||
      !living(attempt.board).some(piece => pieceCell(piece) === cell) ||
      (choice !== 'harvest' && choice !== 'hold')) {
    throw new EngineError('DECISION_UNAVAILABLE', 'Only a live bed can receive a decision during its 8-second window.');
  }
  return { ...attempt, pending: { ...attempt.pending, [cell]: choice } };
}

export function completeDailyStorm(attempt: DailyStormAttempt, ledger: RankedStormLedger = {}) {
  if (attempt.finishedAtMs === undefined) throw new EngineError('ATTEMPT_IN_PROGRESS', 'All five storms must resolve.');
  let ranked = ledger;
  if (attempt.mode === 'ranked') {
    const previous = ledger.completedDay ?? -1;
    if (ledger.attemptedDay !== attempt.day || previous > attempt.day) {
      throw new EngineError('ATTEMPT_UNAVAILABLE', 'Ranked completion requires its locked UTC attempt.');
    }
    if (previous !== attempt.day) {
      const streak = previous >= 0 && previous === attempt.day - 1 ? (ledger.streak ?? 0) + 1 : 1;
      ranked = { ...ledger, completedDay: attempt.day, streak, longestStreak: Math.max(streak, ledger.longestStreak ?? 0) };
    }
  }
  const score = dailyStormDecisionScore(attempt.placement, attempt.forecast, attempt.storms.map(storm => storm.presented));
  return {
    ledger: ranked, score, par: dailyStormPar(attempt.forecast),
    realizedAppraisal: attempt.storms.reduce((sum, storm) => sum + storm.appraisal, 0),
  };
}

function checkShareDay(day: number): void {
  if (!Number.isSafeInteger(day) || day < 1) throw new EngineError('INVALID_SHARE_DAY', 'Expected a positive Daily Storm day.');
}

export function dailyStormWebDemoDay(day: number): number {
  checkShareDay(day);
  return day + config.archivedDayOffset;
}

export function dailyStormWebDemo(day: number, archivedSeed: (day: number) => SeedKey = day => day) {
  const archivedDay = dailyStormWebDemoDay(day);
  const seed = archivedSeed(archivedDay);
  return { day: archivedDay, seed, forecast: dailyStormForecast(seed) };
}

export function dailyStormEmoji(storm: RealizedStorm, counts = false): string {
  const shatters = storm.events.filter(event => event.kind === 'resolution' && event.result.outcome === 'shattered').length;
  const reactions = storm.events.filter(event => event.kind === 'resolution' &&
    event.result.outcome === 'accepted' && event.candidate.plan.reaction.id !== null).length;
  const [emoji, count] = shatters ? ['💥', shatters] : reactions ? ['🟪', reactions] :
    storm.harvested.length ? ['🟨', storm.harvested.length] : ['🟩', 0];
  return counts && Number(count) > 1 ? `${emoji}${count}` : String(emoji);
}

export function dailyStormMedal(score: number, par: number) {
  if (!Number.isFinite(score) || score < 0 || !Number.isFinite(par) || par <= 0) {
    throw new EngineError('INVALID_SCORE', 'Score must be non-negative and Par must be positive.');
  }
  const percent = floorStable(score / par * 100);
  const medal = percent >= config.medals.storm ? 'Storm' : percent >= config.medals.gold ? 'Gold' :
    percent >= config.medals.silver ? 'Silver' : percent >= config.medals.bronze ? 'Bronze' : 'No Medal';
  return { medal, parDelta: percent - 100 };
}

/** UTC day indices are epoch days. Ties receive the same percentile. */
export function dailyStormPercentile(day: number, nowMs: number, score: number, entrantScores: readonly number[]): number | null {
  if (!Number.isSafeInteger(day) || day < 0) throw new EngineError('INVALID_DAY', 'Expected a UTC day index.');
  if (utcDay(nowMs) <= day || entrantScores.length < config.percentileMinEntrants) return null;
  const valid = (value: number) => Number.isFinite(value) && value >= 0;
  if (!valid(score)) throw new EngineError('INVALID_SCORE', 'Percentile scores must be finite and non-negative.');
  let rank = 0;
  for (const value of entrantScores) {
    if (!valid(value)) throw new EngineError('INVALID_SCORE', 'Percentile scores must be finite and non-negative.');
    if (value <= score) rank++;
  }
  return Math.floor(100 * rank / entrantScores.length);
}

export function dailyStormShare(day: number, code: string, storms: readonly RealizedStorm[], score: number, par: number,
  options: { readonly counts?: boolean; readonly leaderboard?: {
    readonly utcDay: number; readonly nowMs: number; readonly entrantScores: readonly number[];
  } } = {}): string {
  checkShareDay(day);
  if (typeof code !== 'string' || code.length < 1 || code.length > 64 ||
      /[^A-Za-z0-9_-]/.test(code) || storms.length !== config.stormCount) {
    throw new EngineError('INVALID_SHARE', 'Expected a URL-safe code and five realized storms.');
  }
  const { medal, parDelta } = dailyStormMedal(score, par);
  const delta = parDelta < 0 ? `−${-parDelta}` : `+${parDelta}`;
  const ladder = options.leaderboard;
  const percentile = ladder ? dailyStormPercentile(ladder.utcDay, ladder.nowMs, score, ladder.entrantScores) : null;
  const rank = percentile == null ? '' : ` · ${percentile}% Percentile`;
  return `Bloomshock Daily Storm #${day} · ${storms.map(storm => dailyStormEmoji(storm, options.counts)).join('')} · ${medal} (Par ${delta}%)${rank} · https://bloomshock.the9grounds.com/d/${day}/${code}`;
}
