import { expect, it } from 'vitest';
import {
  advanceDailyStorm, completeDailyStorm, dailyStormBoard, dailyStormClientView, dailyStormDecisionScore, dailyStormEmoji, dailyStormForecast,
  dailyStormMedal, dailyStormPar, dailyStormPercentile, dailyStormPhase, dailyStormReferenceBoard, dailyStormShare,
  dailyStormThreats, dailyStormTray, dailyStormWebDemo, dailyStormWebDemoDay, decideDailyStorm, realizeDailyStorm, revealDailyStorm,
  isFlora, pieceCell, plantAppraisal, resolveStorm, submitDailyStormPlacement, updateDailyStormPlacement,
} from '../src/index.js';
import type { Board, RealizedStorm, Storm, StormDecisions } from '../src/index.js';

const forecast = [
  { weather: 'lightning', wind: 'W' }, { weather: 'rain', wind: 'N' }, { weather: 'aurora', wind: 'N' },
  { weather: 'blood_moon', wind: 'N' }, { weather: 'frost', wind: 'N' },
] as const satisfies readonly Storm[];
const placements = [{ pieceId: 'flora-1', cell: 0 }, { pieceId: 'flora-2', cell: 1 }];
const dayMs = 86_400_000;

it('draws five distinct non-Clear storms deterministically and validates the entire virtual tray', () => {
  expect(dailyStormForecast(41)).toEqual([
    { weather: 'blood_moon', wind: 'N' }, { weather: 'lightning', wind: 'N' }, { weather: 'rain', wind: 'E' },
    { weather: 'frost', wind: 'S' }, { weather: 'aurora', wind: 'N' },
  ]);
  expect(new Set(dailyStormForecast(41).map(storm => storm.weather)).size).toBe(5);
  expect(dailyStormTray()).toHaveLength(15);
  expect(dailyStormReferenceBoard().pieces).toHaveLength(9);
  expect(() => dailyStormBoard([...placements, { pieceId: 'flora-1', cell: 2 }])).toThrow();
  expect(() => dailyStormBoard([{ pieceId: 'flora-9', cell: 2 }])).toThrow();
  expect(() => dailyStormBoard([{ pieceId: 'titan-1', cell: 3 }])).toThrow();
});

it('matches independent exact enumeration for two beds with distinct decision paths', () => {
  // At cell 0 all weather targets. At cell 1 Lightning misses and every later
  // weather targets. Both have neutral growth multipliers for each lived strike.
  const rawByStacks = [1, 4, 14, 42, 105, 262.5];
  const value = (depth: number) => {
    const raw = rawByStacks[depth]!;
    return Math.floor(120 * (1 + 9999 * (raw - 1) / (9999 + raw - 1)));
  };
  const odds = [[0, .15, .25, .45, .60], [0, 0, 0, .25, .45]];
  const decisions = [{}, {}, {}, { 1: 'harvest' }, {}] as const satisfies readonly StormDecisions[];
  function enumerate(storm: number, a: number, b: number): number {
    if (storm === 5) return (a < 0 ? 0 : value(a)) + (b < 0 ? 0 : value(b));
    let harvested = 0;
    // Cell 1's submitted harvest precedes Storm 4. Cell 0's missing
    // decision at Storm 5 uses Reference (the fifth neutral hold EV < 1).
    if (storm === 3 && b >= 0) { harvested += value(b); b = -1; }
    if (storm === 4 && a >= 0) { harvested += value(a); a = -1; }
    const branch = (depth: number, bed: number) => {
      const p = odds[bed]![storm]!;
      if (depth < 0 || (bed === 1 && storm === 0)) return [[depth, 1]];
      return [[depth + 1, 1 - p], [-1, p]];
    };
    for (const [nextA, pA] of branch(a, 0)) {
      for (const [nextB, pB] of branch(b, 1)) {
        if (pA! && pB!) harvested += pA! * pB! * enumerate(storm + 1, nextA!, nextB!);
      }
    }
    return harvested;
  }
  const score = dailyStormDecisionScore(dailyStormBoard(placements), forecast, decisions);
  expect(score).toBeCloseTo(enumerate(0, 0, 0), 9);
  expect(score).toBeCloseTo(.85 * .75 * .55 * value(4) + value(2), 9);
});

it('does not score realized luck when submitted decisions are identical', () => {
  const start = dailyStormBoard(placements);
  const values: { score: number; realized: number }[] = [];
  for (let seed = 0; seed < 100; seed++) {
    let board = start;
    const rounds: RealizedStorm[] = [];
    for (const [index, storm] of forecast.entries()) {
      const result = realizeDailyStorm(board, storm, seed, { 0: 'hold', 1: 'hold' }, index === 4);
      board = result.board;
      rounds.push(result);
    }
    // Compare runs where the same two beds stayed available for all five choices.
    if (rounds.some(round => Object.keys(round.presented).length !== 2)) continue;
    values.push({
      score: dailyStormDecisionScore(start, forecast, rounds.map(round => round.presented)),
      realized: rounds.reduce((sum, round) => sum + round.appraisal, 0),
    });
  }
  expect(new Set(values.map(value => value.realized)).size).toBeGreaterThan(1);
  expect(new Set(values.map(value => value.score)).size).toBe(1);
});

it('agrees with exhaustive roll trees on boards with shells, Reed lanes, and arcs', () => {
  const layout = dailyStormBoard([
    ...placements, { pieceId: 'flora-3', cell: 5 }, { pieceId: 'flora-4', cell: 10 },
    { pieceId: 'copper_reed-1', cell: 2, redirect: 'W' }, { pieceId: 'mist_fern-1', cell: 4 },
  ]);
  const hold = Array.from({ length: 5 }, () => ({ 0: 'hold', 1: 'hold', 5: 'hold', 10: 'hold' } as const));
  function exhaustive(board: Board, storms: readonly Storm[], outcomes: readonly boolean[] = []): number {
    const [storm, ...remaining] = storms;
    if (!storm) return board.pieces.filter(isFlora).reduce((sum, piece) =>
      sum + (piece.plant.terminal ? 0 : plantAppraisal(piece.plant)), 0);
    let cursor = 0;
    const needsRoll = {};
    let p = 0;
    try {
      const result = resolveStorm(board, storm, {
        nowMs: 0, fixedWeight: true,
        decideShatter: ({ plan }) => {
          const outcome = outcomes[cursor++];
          if (outcome !== undefined) return outcome;
          p = plan.shatterProbability;
          throw needsRoll;
        },
      });
      return exhaustive(result.board, remaining);
    } catch (error) {
      if (error !== needsRoll) throw error;
      return (1 - p) * exhaustive(board, storms, [...outcomes, false]) + p * exhaustive(board, storms, [...outcomes, true]);
    }
  }
  for (const seed of [2, 3, 41, 52, 105]) {
    const storms = dailyStormForecast(seed);
    expect(dailyStormDecisionScore(layout, storms, hold)).toBeCloseTo(exhaustive(layout, storms), 8);
  }
  expect(layout.pieces.filter(isFlora).map(pieceCell)).toEqual([0, 1, 5, 10]);
});

it('locks ranked at reveal, freezes the submitted placement, and advances from server timestamps', () => {
  const today = dayMs * 41;
  let { attempt, ledger } = revealDailyStorm('ranked', 41, 41, today);
  expect(() => revealDailyStorm('ranked', 41, 41, today, ledger)).toThrow();
  expect(() => revealDailyStorm('practice', 41, 41, today, ledger)).toThrow();
  expect(revealDailyStorm('practice', 40, 40, today, ledger).ledger).toEqual(ledger);
  attempt = updateDailyStormPlacement(attempt, placements, today + 19_000);
  const timed = advanceDailyStorm(attempt, today + 30_000);
  expect(timed.submittedAtMs).toBe(today + 30_000);
  attempt = submitDailyStormPlacement(attempt, today + 20_000); // App kill after reveal.
  expect(attempt.submittedAtMs).toBe(today + 20_000);
  expect(() => updateDailyStormPlacement(attempt, [], today + 20_001)).toThrow();
  expect(dailyStormPhase(attempt, today + 30_000)).toBe('decision');
  expect(dailyStormPhase(attempt, today + 38_000)).toBe('resolution');
  const view = dailyStormClientView(attempt, today + 30_000);
  expect(view).not.toHaveProperty('seed');
  expect(view).toMatchObject({ phase: 'decision', remainingDecisionMs: 8000, forecast: attempt.forecast });
  expect(dailyStormPhase(attempt, today + 42_000)).toBe('decision');
  expect(dailyStormThreats(attempt.board, attempt.forecast[0]!)).toEqual([
    expect.objectContaining({ cell: 0, shatterPercent: 0 }), expect.objectContaining({ cell: 1, shatterPercent: 0 }),
  ]);
  attempt = decideDailyStorm(attempt, 0, 'harvest', today + 37_999);
  expect(() => decideDailyStorm(attempt, 1, 'hold', today + 38_000)).toThrow();
  attempt = advanceDailyStorm(attempt, today + 38_000);
  expect(attempt.storms[0]?.presented).toEqual({ 0: 'harvest', 1: 'hold' });
  expect(attempt.storms[0]?.appraisal).toBe(120);
  const resolving = advanceDailyStorm(attempt, today + 89_999);
  expect(resolving.storms).toHaveLength(5);
  expect(() => completeDailyStorm(resolving, ledger)).toThrow();
  attempt = advanceDailyStorm(resolving, today + 90_000);
  expect(attempt.board.pieces).toEqual([]);
  const result = completeDailyStorm(attempt, ledger);
  expect(result.ledger).toMatchObject({ completedDay: 41, streak: 1, longestStreak: 1 });
  expect(completeDailyStorm(attempt, result.ledger).ledger).toEqual(result.ledger);
  const nextDay = revealDailyStorm('ranked', 42, 42, today + dayMs, result.ledger);
  const next = completeDailyStorm(advanceDailyStorm(nextDay.attempt, today + dayMs + 90_000), nextDay.ledger);
  expect(next.ledger).toMatchObject({ streak: 2, longestStreak: 2 });
  expect(dailyStormPar(forecast)).toBeGreaterThan(0);
});

it('uses emoji precedence, thresholds, exact share punctuation, and closed-day percentiles', () => {
  const empty: Board = dailyStormBoard([]);
  const held: RealizedStorm = { board: empty, events: [], harvested: [], appraisal: 0, presented: {} };
  const harvested = { ...held, harvested: [0, 1] };
  const firstBoard = dailyStormBoard(placements);
  const rain = realizeDailyStorm(firstBoard, { weather: 'rain', wind: 'N' }, 0, {});
  const glasswort = realizeDailyStorm(rain.board, { weather: 'frost', wind: 'N' }, 0, {});
  const shock = realizeDailyStorm(firstBoard, { weather: 'lightning', wind: 'N' }, 0, {});
  const shatter = Array.from({ length: 100 }, (_, seed) =>
    realizeDailyStorm(shock.board, { weather: 'rain', wind: 'N' }, seed, {})).find(storm => dailyStormEmoji(storm) === '💥')!;
  expect(dailyStormEmoji(glasswort, true)).toBe('🟪2');
  expect(dailyStormEmoji(harvested, true)).toBe('🟨2');
  const storms = [held, held, harvested, shatter, glasswort];
  expect(dailyStormShare(41, 'replay_1', storms, 112, 100))
    .toBe('Bloomshock Daily Storm #41 · 🟩🟩🟨💥🟪 · Storm (+12% vs par) · https://bloomshock.the9grounds.com/d/41/replay_1');
  expect(dailyStormMedal(99.6, 100)).toEqual({ medal: 'Gold', parDelta: -1 });
  expect([39, 40, 65, 85, 100].map(score => dailyStormMedal(score, 100).medal))
    .toEqual(['No Medal', 'Bronze', 'Silver', 'Gold', 'Storm']);
  expect(() => dailyStormShare(41, 'bad\n', storms, 1, 1)).toThrow();
  expect(() => dailyStormShare(-1, 'valid', storms, 1, 1)).toThrow();
  expect(dailyStormWebDemoDay(41)).toBe(40);
  expect(dailyStormWebDemo(41)).toEqual({ day: 40, seed: 40, forecast: dailyStormForecast(40) });
  const entrants = Array.from({ length: 200 }, (_, index) => index);
  expect(dailyStormPercentile(41, 42 * dayMs - 1, 99, entrants)).toBeNull();
  expect(dailyStormPercentile(41, 42 * dayMs, 99, entrants.slice(1))).toBeNull();
  expect(dailyStormPercentile(41, 42 * dayMs, 99, entrants)).toBe(50);
});

it('awards Storm when floating-point noise puts exact Par just below 100%', () => {
  const par = 8_192;
  expect(dailyStormMedal(par - 2 ** -40, par)).toMatchObject({ medal: 'Storm', parDelta: 0 });
  for (let seed = 1; seed <= 64; seed++) {
    const forecast = dailyStormForecast(seed);
    const score = dailyStormDecisionScore(dailyStormReferenceBoard(), forecast);
    expect(dailyStormMedal(score, dailyStormPar(forecast))).toMatchObject({ medal: 'Storm', parDelta: 0 });
  }
}, 30_000);
