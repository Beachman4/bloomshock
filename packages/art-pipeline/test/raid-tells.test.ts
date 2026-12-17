import { describe, expect, it } from 'vitest';
import { AUTO_TRAP_RAID_COUNTS, RAID_DURATION_MS, sampleRaidTell, STANDARD_RAID_COUNTS } from '../src/raid-tells.js';

describe('raid tells', () => {
  it('exports the locked duration and both six-vine layouts', () => {
    expect(RAID_DURATION_MS).toBe(20000);
    expect(STANDARD_RAID_COUNTS).toEqual({ real: 4, decoy: 1, trap: 1 });
    expect(AUTO_TRAP_RAID_COUNTS).toEqual({ real: 3, decoy: 1, trap: 2 });
  });

  it('is deterministic with bounded results throughout the mini-game', () => {
    for (const kind of ['trap', 'real', 'decoy'] as const) {
      for (let time = 0; time <= RAID_DURATION_MS; time += 53) {
        const sample = sampleRaidTell(kind, time, -123);
        expect(sample).toEqual(sampleRaidTell(kind, time, -123));
        expect(Object.values(sample).every(Number.isFinite)).toBe(true);
        expect(sample.opacity).toBeGreaterThanOrEqual(0);
        expect(sample.opacity).toBeLessThanOrEqual(1);
        expect(sample.scale).toBeGreaterThan(0);
      }
      expect(sampleRaidTell(kind, -1, 1)).toEqual(sampleRaidTell(kind, 0, 1));
      expect(sampleRaidTell(kind, RAID_DURATION_MS + 1, 1)).toEqual(sampleRaidTell(kind, RAID_DURATION_MS, 1));
      expect(sampleRaidTell(kind, 250, 12)).not.toEqual(sampleRaidTell(kind, 250, 18));
    }
  });

  it('distinguishes steady sparkle, irregular stutter and thorn movement without shaders', () => {
    const times = Array.from({ length: 80 }, (_, i) => i * 125);
    const real = times.map((time) => sampleRaidTell('real', time, 1));
    const decoy = times.map((time) => sampleRaidTell('decoy', time, 1));
    const trap = times.map((time) => sampleRaidTell('trap', time, 1));
    expect(real.every(({ opacity, rotation }) => opacity >= 0.55 && rotation === 0)).toBe(true);
    expect(decoy.some(({ opacity }) => opacity < 0.1)).toBe(true);
    expect(decoy.some(({ opacity }) => opacity > 0.55)).toBe(true);
    expect(trap.some(({ rotation }) => rotation > 0.025)).toBe(true);
    expect(trap.some(({ rotation }) => rotation < -0.025)).toBe(true);
  });

  it('preserves the tell ranges at 30 fps and keeps trap jitter at or below 10 Hz', () => {
    for (const seed of [0, 1, 12, 18, -123, 0x7fffffff]) {
      for (const kind of ['trap', 'real', 'decoy'] as const) {
        const samples = (fps: number) => Array.from(
          { length: RAID_DURATION_MS * fps / 1000 + 1 },
          (_, frame) => sampleRaidTell(kind, frame * 1000 / fps, seed),
        );
        const tier3 = samples(30);
        const tier2 = samples(60);
        for (const field of ['translateX', 'translateY', 'rotation', 'scale', 'opacity'] as const) {
          const range = (frames: typeof tier3) => {
            const values = frames.map((frame) => frame[field]);
            return Math.max(...values) - Math.min(...values);
          };
          expect(range(tier3), `${kind} ${field} (seed ${seed})`).toBeGreaterThanOrEqual(range(tier2) * 0.97);
        }
        if (kind === 'trap') {
          for (const axis of ['translateX', 'translateY'] as const) {
            const crossings = tier2.slice(1).filter((sample, index) =>
              (sample[axis] >= 0) !== (tier2[index]![axis] >= 0)).length;
            expect(crossings / (2 * RAID_DURATION_MS / 1000), axis).toBeLessThanOrEqual(10);
          }
        }
      }
    }
  });

  it('keeps each decoy flicker and afterglint visible for a full 30 fps frame interval', () => {
    for (let seed = -16; seed < 16; seed++) {
      for (const [threshold, expectedCount] of [[0.55, 46], [0.25, 93]] as const) {
        let visibleSince = -1;
        let count = 0;
        for (let time = 0; time <= RAID_DURATION_MS; time++) {
          const { opacity } = sampleRaidTell('decoy', time, seed);
          if (opacity > threshold) {
            if (visibleSince < 0) visibleSince = time;
          } else if (visibleSince >= 0) {
            if (visibleSince > 0) {
              expect(time - visibleSince, `seed ${seed}, t=${visibleSince}, opacity > ${threshold}`).toBeGreaterThanOrEqual(34);
              count++;
            }
            visibleSince = -1;
          }
        }
        expect(count).toBeGreaterThanOrEqual(expectedCount);
      }
    }
  });
});
