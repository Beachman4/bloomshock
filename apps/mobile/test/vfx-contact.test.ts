import { describe, expect, it } from 'vitest';
import { boardScene, spriteSway } from '../src/renderer/scene';
import { captureShatterOrigins, elapsedImpactMs, lightningEnergy, occupiedShatterOrigins, shatterOrigin,
  strikeCoordinates } from '../src/renderer/storm-geometry';
import type { CanvasStrike } from '../src/renderer/types';

describe('storm contact geometry', () => {
  it('keeps a lost Titan’s committed crown and radius after the board removes it', () => {
    const occupied = boardScene('3x4', 336, 194, [{ id: 'titan', cellId: 1, speciesId: 'titan', kind: 'titan', rarity: 'mythic' }]);
    const empty = boardScene('3x4', 336, 194, []);
    const strike: CanvasStrike = { atMs: 0, events: [], beats: [
      { kind: 'resolution', phase: 7, cell: 1, weather: 'frost', depth: 5, reaction: null, outcome: 'shattered' },
    ] };
    const previous = occupiedShatterOrigins(occupied);
    const retained = captureShatterOrigins(empty, strike, previous).get(1);
    expect(retained).toEqual(shatterOrigin(occupied, 1));
    expect(retained).not.toEqual(shatterOrigin(empty, 1));
    expect(retained).not.toBe(previous.get(1));
    expect(captureShatterOrigins(empty, strike).get(1)).toEqual(shatterOrigin(empty, 1));
  });

  it('recovers elapsed time from the out-quad clock and places the return stroke at 83 ms', () => {
    for (const [ms, energy] of [[0, 1], [50, 0.38], [83, 0.68], [183, 0.12], [260, 0], [620, 0]] as const) {
      expect(lightningEnergy(elapsedImpactMs(1 - (1 - ms / 620) ** 2, 620))).toBeCloseTo(energy);
    }
  });

  it('resolves a successful reed redirect without pulsing the target for fizzle or absorption', () => {
    const layout = boardScene('2x2', 250, 250, []);
    for (const outcome of ['fizzle', 'absorbed', 'hit'] as const) {
      const strike: CanvasStrike = { atMs: 0, weather: 'lightning', targetCell: 1,
        events: [{ phase: 3, kind: 'bolt', cell: 0, redirect: 1, outcome }] };
      expect(strikeCoordinates(layout, strike, 'N', 250, 250)?.cell).toBe(outcome === 'hit' ? 1 : undefined);
    }
  });

  it('keeps cell phases distinct and attenuates the rear plant sway', () => {
    expect(spriteSway(1, 4, 0, 1)).not.toBe(spriteSway(1, 5, 0, 1));
    expect(spriteSway(1, 4, 3, -1)).toBeCloseTo(-0.76 * spriteSway(1, 4, 0, 1));
  });
});
