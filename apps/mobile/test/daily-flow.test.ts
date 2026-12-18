import { advanceDailyStorm, dailyStormClientView, dailyStormPar, dailyStormPhase, dailyStormEmoji, dailyStormThreats, decideDailyStorm, resolveStorm, utcDay } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { confirmedDailyShare, dailyShareCard, runOutcome, stormOutcome } from '../src/daily/controller';
import { bedDecisionPreviews, beginPracticePlacement, decisionMs, finishPracticeResolution, nextTrayPiece, orderTray, effectiveThreats, forecastThreats, forecastThreatSteps, placementMs, placePractice, putPiece, restorePractice, revealPractice, scorePractice, skipEmptyPractice, startPracticeStorm, stormMs, stormTiming, tray, trayStacks, triggerPracticeStorm } from '../src/daily/controller';

const start = 1_800_000_000_000;
const day = utcDay(start) - 1;
const create = () => revealPractice(day, 41, start);

describe('Daily Storm controller', () => {
  it('records only a share action the native platform confirms', () => {
    expect(confirmedDailyShare('ios', 'sharedAction')).toBe(true);
    expect(confirmedDailyShare('ios', 'dismissedAction')).toBe(false);
    expect(confirmedDailyShare('android', 'sharedAction')).toBe(false);
  });
  it('preserves forecast, shatter previews, and scoring with prepared practice work', () => {
    const prepared = beginPracticePlacement(create(), start + 1000);
    expect(prepared).toEqual(revealPractice(day, 41, start + 1000));
    const planted = placePractice(prepared, [
      { pieceId: 'flora-1', cell: 0 },
      { pieceId: 'flora-2', cell: 1 },
      { pieceId: 'flora-3', cell: 5 },
    ], start + 1500);
    let board = planted.board;
    const expected = prepared.forecast.map(storm => {
      const risks = effectiveThreats(dailyStormThreats(board, storm));
      board = resolveStorm(board, storm, { nowMs: 0, fixedWeight: true, decideShatter: () => false }).board;
      return risks;
    });
    expect([...forecastThreatSteps(planted.board, prepared.forecast)]).toEqual(expected);
    const completed = advanceDailyStorm(planted, start + 1000 + placementMs + 5 * stormMs);
    expect(scorePractice(completed, undefined, { forecast: prepared.forecast, value: dailyStormPar(prepared.forecast) }))
      .toEqual(scorePractice(completed));
  });

  it('shows neutral outcomes for all five storms when no specimens were planted', () => {
    const complete = advanceDailyStorm(create(), start + placementMs + 5 * stormMs);
    expect(complete.storms.map(storm => stormOutcome(storm).mark)).toEqual(Array(5).fill('No specimens'));
    expect(runOutcome(complete.storms)).toEqual({ survived: 0, shattered: 0 });
  });

  it('counts an early harvest as a surviving specimen without counting it in later storms', () => {
    const planted = placePractice(create(), putPiece([], 'flora-1', 0, 'N'), start + 5);
    const harvested = decideDailyStorm(planted, 0, 'harvest', start + placementMs);
    const complete = advanceDailyStorm(harvested, start + placementMs + 5 * stormMs);
    expect(stormOutcome(complete.storms[0])).toEqual({ survived: 0, shattered: 0, mark: 'Harvested' });
    expect(stormOutcome(complete.storms[1]).mark).toBe('No specimens');
    expect(runOutcome(complete.storms)).toEqual({ survived: 1, shattered: 0 });
  });
  it('starts the full practice placement window after the board is ready', () => {
    const ready = start + 2500;
    const attempt = beginPracticePlacement(create(), ready);
    expect(dailyStormPhase(attempt, ready + placementMs - 1)).toBe('placement');
    expect(dailyStormPhase(attempt, ready + placementMs)).toBe('decision');
    const ranked = { ...create(), mode: 'ranked' as const };
    expect(beginPracticePlacement(ranked, ready)).toBe(ranked);
  });

  it('keeps available and placed tray pieces in stable order and selects the first available piece', () => {
    const first = tray[0]!;
    const third = tray[2]!;
    const placed = new Set([third.id, first.id]);
    expect(orderTray(placed)).toEqual([...tray.filter(item => !placed.has(item.id)), first, third]);
    expect(nextTrayPiece([{ pieceId: first.id, cell: 0 }, { pieceId: third.id, cell: 1 }])).toBe(tray[1]!.id);
  });

  it('separates the engine strike odds into effective shatter and Shell intercept', () => {
    const wet = { weather: 'rain' as const, reaction: { id: null, class: 'neutral' as const }, shatterPercent: 18, cell: 2 };
    expect(effectiveThreats([{ ...wet, glassShell: true }, { ...wet, cell: 3, glassShell: false }])).toMatchObject([
      { shatterPercent: 0, interceptPercent: 18 }, { shatterPercent: 18, interceptPercent: 0 },
    ]);
  });
  it('uses all 15 tray pieces, the Titan footprint and Reed direction', () => {
    expect(tray).toHaveLength(15);
    let placements = putPiece([], 'titan-1', 0, 'N');
    placements = putPiece(placements, 'copper_reed-1', 2, 'W');
    const attempt = placePractice(create(), placements, start + 5);
    expect(attempt.placement.pieces).toMatchObject([
      { kind: 'titan', cells: [0, 1, 4, 5] }, { kind: 'copper_reed', cell: 2, redirect: 'W' },
    ]);
    expect(() => placePractice(attempt, putPiece(placements, 'flora-1', 5, 'N'), start + 6)).toThrow();
    expect(forecastThreats(attempt.board, attempt.forecast)).toHaveLength(5);
  });

  it('auto-submits the saved placement on process restart without moving the storm schedule', () => {
    const attempt = placePractice(create(), putPiece([], 'flora-1', 0, 'N'), start + 5);
    const restored = restorePractice(JSON.stringify(attempt), start + 10)!;
    expect(restored.submittedAtMs).toBe(start + 10);
    expect(restored.placement).toEqual(attempt.placement);
    expect(dailyStormPhase(restored, start + placementMs - 1)).toBe('submitted');
    expect(dailyStormPhase(restored, start + placementMs)).toBe('decision');
    expect(() => placePractice(restored, [], start + 11)).toThrow();
  });

  it('skips empty practice only once placement closes and matches the timed result', () => {
    const attempt = create();
    const decision = start + placementMs;
    const finish = decision + 5 * stormMs;
    expect(skipEmptyPractice(attempt, decision - 1)).toBe(attempt);
    const skipped = skipEmptyPractice(attempt, decision);
    expect(skipped).toEqual(advanceDailyStorm(attempt, finish));
    expect(dailyStormClientView(skipped, skipped.updatedAtMs).phase).toBe('complete');
    expect(skipEmptyPractice({ ...attempt, mode: 'ranked' }, decision).finishedAtMs).toBeUndefined();
  });

  it('keeps the decision open for planted specimens and skips only after their harvest resolves', () => {
    const decision = start + placementMs;
    const planted = placePractice(create(), putPiece([], 'flora-1', 0, 'N'), start + 5);
    const held = decideDailyStorm(planted, 0, 'hold', decision);
    expect(dailyStormClientView(held, decision).pending).toMatchObject({ 0: 'hold' });
    expect(skipEmptyPractice(held, decision).finishedAtMs).toBeUndefined();
    const harvest = decideDailyStorm(held, 0, 'harvest', decision + 1);
    expect(skipEmptyPractice(harvest, decision + 1).finishedAtMs).toBeUndefined();
    const skipped = skipEmptyPractice(harvest, decision + decisionMs);
    expect(skipped.storms[0]?.harvested).toEqual([0]);
    const timed = advanceDailyStorm(harvest, decision + 5 * stormMs);
    expect(scorePractice(skipped)).toEqual(scorePractice(timed));
  });

  it('runs five decision and resolution windows and uses the public web origin in the share', () => {
    const decideAt = start + placementMs;
    const attempt = placePractice(create(), putPiece([], 'flora-1', 0, 'N'), start + 5);
    expect(dailyStormPhase(attempt, decideAt - 1)).toBe('placement');
    const selected = decideDailyStorm(attempt, 0, 'hold', decideAt);
    for (let index = 0; index < 5; index++) {
      const at = decideAt + index * stormMs;
      expect(stormTiming(start, at)).toMatchObject({ index, decisionEnds: at + decisionMs, resolutionEnds: at + stormMs });
      expect(dailyStormPhase(selected, at + decisionMs - 1)).toBe('decision');
      expect(dailyStormPhase(selected, at + decisionMs)).toBe('resolution');
    }
    const finished = restorePractice(JSON.stringify(selected), decideAt + 5 * stormMs)!;
    expect(dailyStormClientView(finished, finished.finishedAtMs!).phase).toBe('complete');
    expect(finished.storms).toHaveLength(5);
    const result = scorePractice(finished, { dayNumber: 41, code: 'share-code' });
    const lines = result.share!.split('\n');
    expect(lines).toEqual(['Bloomshock Daily Storm #41', finished.storms.map(storm => dailyStormEmoji(storm)).join(''),
      `${result.medal} · ${100 + result.parDelta}% of Par`, 'https://bloomshock.the9grounds.com/d/41/share-code']);
    const card = (score: number, par = 1_000, code = 'abc') => dailyShareCard({ dayNumber: 41, code, storms: finished.storms, score, par });
    expect(card(1_000)).toContain('\nStorm · 100% of Par\n');
    expect(card(999)).toContain('\nGold · 99% of Par\n');
    expect(card(1_250)).toContain('\nStorm · 125% of Par\n');
    expect(card(0)).toContain('\nNo Medal · 0% of Par\n');
    for (const bad of [card(1, 0), card(1, 1_000, 'practice'), card(1, 1_000, 'a/b')]) expect(bad).toBeNull();
    expect(scorePractice(finished).share).toBeNull();
    expect(result.percentile).toBeNull();
  });

  it('groups tray pieces into five stacks and steps untimed practice turn-by-turn', () => {
    const stacks = trayStacks(new Set(['flora-1', 'titan-1']));
    expect(stacks.map(stack => [stack.kind, stack.remaining, stack.total])).toEqual([
      ['flora', 7, 8], ['titan', 0, 1], ['canopy', 2, 2], ['mist_fern', 2, 2], ['copper_reed', 2, 2],
    ]);
    let attempt = placePractice(create(), putPiece([], 'flora-1', 0, 'N'), start);
    expect(dailyStormPhase(attempt, attempt.updatedAtMs)).toBe('placement');
    attempt = startPracticeStorm(attempt);
    expect(dailyStormPhase(attempt, attempt.updatedAtMs)).toBe('decision');
    const preview = bedDecisionPreviews(attempt.board, attempt.forecast[0]!).get(0)!;
    expect(preview.currentAppraisal).toBeGreaterThan(0);
    expect(preview.nextAppraisal).toBeGreaterThanOrEqual(preview.currentAppraisal);
    for (let index = 0; index < 5; index++) {
      expect(dailyStormPhase(attempt, attempt.updatedAtMs)).toBe('decision');
      attempt = triggerPracticeStorm(attempt);
      expect(dailyStormPhase(attempt, attempt.updatedAtMs)).toBe('resolution');
      attempt = finishPracticeResolution(attempt);
    }
    expect(dailyStormPhase(attempt, attempt.updatedAtMs)).toBe('complete');
    expect(attempt.finishedAtMs).toBeDefined();
    expect(scorePractice(attempt).score).toBeGreaterThan(0);
  });

  it('skips empty untimed practice even when wall-clock time is still inside the original placement window', () => {
    let attempt = placePractice(create(), putPiece([], 'flora-1', 0, 'N'), start + 1_000);
    attempt = startPracticeStorm(attempt);
    attempt = decideDailyStorm(attempt, 0, 'harvest', attempt.updatedAtMs);
    attempt = triggerPracticeStorm(attempt);
    expect(attempt.storms[0]?.harvested).toEqual([0]);
    const skipped = skipEmptyPractice(attempt, start + 5_000);
    expect(skipped.finishedAtMs).toBeDefined();
    expect(dailyStormPhase(skipped, skipped.updatedAtMs)).toBe('complete');
  });

  it('advances a restored submitted practice attempt cleanly into Storm 1 decision', () => {
    const attempt = placePractice(create(), putPiece([], 'flora-1', 0, 'N'), start + 5);
    const restored = restorePractice(JSON.stringify(attempt), start + 10)!;
    expect(dailyStormPhase(restored, restored.updatedAtMs)).toBe('submitted');
    const started = startPracticeStorm(restored);
    expect(dailyStormPhase(started, started.updatedAtMs)).toBe('decision');
  });
});
