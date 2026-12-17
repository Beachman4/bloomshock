import { REACTION_CLASSES, STRIKE_MATH, applyStrike, planStrike, type Plant, type StormEvent } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { resolveMarks, stampPositions } from '../src/renderer/resolve-feedback';
import { boardScene, visibleGridLabel } from '../src/renderer/scene';

const specimen: Plant = { id: 'wet', rarity: 'common', baseValue: 120, weightGrams: 1000,
  strikes: ['frost', 'blood_moon', 'rain'], checksUsed: 3, goodReactions: 0,
  glassShell: false, releasedTransfers: 0, overloadUsed: false };

function resolveEvent(cell: number, weather: 'lightning' | 'aurora', failed = false): StormEvent {
  const plan = planStrike(specimen, weather, 0)!;
  const result = applyStrike(specimen, plan, { failed, nowMs: 0, fixedWeight: true });
  return { phase: 7, kind: 'resolution', candidate: { plant: specimen, cell, plan, source: 'weather' }, result };
}

describe('Renderer strikes and visible beds', () => {
  it('reports only rendered tiers and counts open beds in the logical unlock mask', () => {
    const unlocked = [0, 1, 4, 5, 6];
    const scene = boardScene('3x4', 336, 194, [], [], unlocked);
    const summary = visibleGridLabel('3x4', unlocked, new Set([0, 11]));
    expect(summary).toEqual({ grid: `${scene.benches.length} × ${scene.columns}`, openBeds: 4 });
    expect(visibleGridLabel('4x4')).toEqual({ grid: '4 × 4', openBeds: 16 });
  });

  it('uses engine gain and successful reaction class, and suppresses shattered strikes', () => {
    const scene = boardScene('3x4', 336, 194, []);
    const events = [resolveEvent(1, 'lightning'), resolveEvent(2, 'aurora'), resolveEvent(3, 'aurora', true)];
    expect(resolveMarks({ atMs: 0, events }, scene, [])).toEqual([
      { cell: 1, multiplier: REACTION_CLASSES.good.appraisalMultiplier, reaction: true },
      { cell: 2, multiplier: STRIKE_MATH.g[4], reaction: false },
    ]);
  });

  it('derives the accepted live gain before and after the plant update', () => {
    const strike = { atMs: 0, events: [], targetCell: 0, weather: 'lightning' as const };
    const pop = { id: 'live', cell: 0, text: 'Conducted', tone: 'gold' as const };
    for (const strikes of [specimen.strikes, [...specimen.strikes, 'lightning']]) {
      const layout = boardScene('2x2', 340, 510, [{ id: 'wet', cellId: 0, speciesId: 'brinewick', rarity: 'common', strikes }]);
      expect(resolveMarks(strike, layout, [pop])).toEqual([{ cell: 0, multiplier: STRIKE_MATH.g[4], reaction: false }]);
      expect(resolveMarks(strike, layout, [{ ...pop, tone: 'teal', text: 'Saved by shell' }])).toEqual([]);
    }
  });

  it('moves a stamp clear of an appraisal pill and keeps it on the short canvas', () => {
    const width = 336;
    const height = 160;
    const layout = boardScene('3x4', width, height, []);
    const tray = layout.trays[10]!;
    const pill = { left: tray.x, top: tray.y + tray.height * 0.58, width: tray.width, height: 25 };
    const [stamp] = stampPositions([{ cell: 10, multiplier: STRIKE_MATH.g[3], reaction: false }], layout, width, height, [pill]);
    expect(stamp).toBeDefined();
    expect(stamp!.left).toBeGreaterThanOrEqual(0);
    expect(stamp!.left + stamp!.width).toBeLessThanOrEqual(width);
    expect(stamp!.top).toBeGreaterThanOrEqual(0);
    expect(stamp!.top + stamp!.height).toBeLessThanOrEqual(height);
    expect(stamp!.top + stamp!.height < pill.top || stamp!.top > pill.top + pill.height).toBe(true);
  });
});
