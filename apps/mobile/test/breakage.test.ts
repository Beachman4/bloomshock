import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { breakageArt, breakageKey, breakageScene, bucketGirth, parseSeams, recordSeams, revealedBucket, roofRain,
  weightBucket, type Breakage } from '../src/renderer/breakage';
import { boardScene, spriteSources } from '../src/renderer/scene';
import type { ConservatoryOccupant } from '../src/renderer/types';

const beds = [{ number: 1, cell: 0 }, { number: 2, cell: 1 }];
const heavy = (weightBucket: ConservatoryOccupant['weightBucket']): ConservatoryOccupant =>
  ({ id: 'plant', cellId: 5, speciesId: 'brinewick', rarity: 'common', ...(weightBucket ? { weightBucket } : {}) });

describe('weight bands', () => {
  it('splits at 10, 50 and 250 kg and stays hidden until the second strike', () => {
    expect([1_000, 9_999, 10_000, 49_999, 50_000, 249_999, 250_000, 4_500_000].map(weightBucket)).toEqual(
      ['under10', 'under10', 'kg10', 'kg10', 'kg50', 'kg50', 'kg250', 'kg250']);
    expect(revealedBucket(1, 300_000)).toBe('under10');
    expect(revealedBucket(2, undefined)).toBe('under10');
    expect(revealedBucket(2, 300_000)).toBe('kg250');
  });

  it('puts only the band in sprite keys and leaves light plants on their existing cache entries', () => {
    expect(spriteSources([heavy(undefined), heavy('under10'), heavy('kg250')]).map(source => source.key))
      .toEqual(['brinewick', 'brinewick', 'brinewick-kg250']);
  });

  it('draws heavier plants larger without leaving the headroom or the art tile', () => {
    const height = (bucket: ConservatoryOccupant['weightBucket']) => {
      const { spriteRect } = boardScene('2x2', 387, 590, [{ ...heavy(bucket), cellId: 0 }], undefined, [0, 1]).occupants[0]!;
      const tall = boardScene('3x4', 387, 690, [heavy(bucket)]).occupants[0]!;
      expect(tall.spriteRect.y).toBeGreaterThan(0);
      expect(spriteRect.y).toBeGreaterThan(0);
      return spriteRect.height;
    };
    expect(height('kg250')).toBeGreaterThan(height('kg10'));
    expect(height('kg10')).toBeGreaterThan(height('under10'));
    expect(bucketGirth([[0.2, 0, 0.6, 1]], 'kg250').sx).toBeCloseTo(1.14);
    expect(bucketGirth([[0.02, 0, 0.96, 1]], 'kg250').sx).toBeCloseTo(0.5 / 0.48);
    expect(bucketGirth([[0, 0, 1, 1]], 'kg250').sx).toBe(1);
  });
});

describe('breakage and gold seams', () => {
  it('breaks under a living giant, then leaves gold for good', () => {
    const seams = recordSeams({}, { 1: 'kg250' });
    expect(breakageScene(seams, { 1: 'kg250' }, beds)).toEqual([{ cell: 0, bucket: 'kg250', mended: false }]);
    expect(breakageScene(seams, {}, beds)).toEqual([{ cell: 0, bucket: 'kg250', mended: true }]);
    expect(breakageScene(seams, { 1: 'kg10' }, beds)).toEqual([
      { cell: 0, bucket: 'kg250', mended: true }, { cell: 0, bucket: 'kg10', mended: false }]);
    expect(recordSeams(seams, { 1: 'kg10' })).toBe(seams);
    expect(parseSeams(JSON.stringify(seams))).toEqual(seams);
    expect(parseSeams('{"1":"constructor","x":"kg10","2":"under10","3":"kg50"}')).toEqual({ 3: 'kg50' });
    expect(parseSeams('{')).toEqual({});
  });

  it('cracks the tray, then the bench, then the roof, and rains only through an open roof', () => {
    const [width, height] = [387, 590];
    const layout = boardScene('2x2', width, height, [], [], [0, 1]);
    const art = (bucket: Breakage['bucket']) => breakageArt({ cell: 0, bucket, mended: false }, layout, width, height)!;
    // Roof-Breaker bands: 10 kg cracked bench tray, 50 kg popped pane, 250 kg burst roof, each with rising brass light.
    expect(Object.keys(art('kg10'))).toEqual(['tray', 'burst']);
    expect(Object.keys(art('kg50'))).toEqual(['tray', 'bench', 'burst', 'pane']);
    expect(Object.keys(art('kg250'))).toEqual(['tray', 'bench', 'burst', 'roof']);
    const strength = (['kg10', 'kg50', 'kg250'] as const).map(bucket => art(bucket).burst.strength);
    expect(strength).toEqual([...strength].sort((a, b) => a - b));
    for (const bucket of ['kg10', 'kg50', 'kg250'] as const) {
      const { burst } = art(bucket);
      // The light bursts upward: its top sits above the tray it rises from.
      expect(burst.top).toBeLessThan(burst.bottom);
      expect(burst.path).toMatch(/^M.*Z$/);
    }
    expect(art('kg250').burst.bottom - art('kg250').burst.top).toBeGreaterThan(art('kg10').burst.bottom - art('kg10').burst.top);
    expect(art('kg250')).toEqual(art('kg250'));
    expect(JSON.stringify(art('kg250'))).not.toContain('NaN');
    const rain = (bucket: Breakage['bucket'], mended: boolean) => roofRain([{ cell: 0, bucket, mended }], layout, width, height);
    expect(rain('kg250', false)).toMatch(/^M.*Z$/);
    expect([rain('kg250', true), rain('kg50', false)]).toEqual(['', '']);
  });

  it.each([
    ['2x2', 360, 590], ['3x4', 385, 464], ['4x4', 390, 520], ['4x4', 336, 238],
  ] as const)('keeps every %s fracture within the apron or above the top tray', (size, width, height) => {
    const layout = boardScene(size, width, height, []);
    const points = (path: string) => Array.from(path.matchAll(/[ML]([\d.-]+) ([\d.-]+)/g),
      match => ({ x: Number(match[1]), y: Number(match[2]) }));
    const topTray = Math.min(...layout.trays.map(tray => tray.y));
    for (const bench of layout.benches) {
      for (const cell of bench.cells) {
        const open = breakageArt({ cell, bucket: 'kg250', mended: false }, layout, width, height)!;
        const mended = breakageArt({ cell, bucket: 'kg250', mended: true }, layout, width, height);
        expect(mended).toEqual(open);
        const slab = open.bench!;
        expect(slab.bounds).toEqual({ x: bench.x, y: bench.lip, width: bench.right - bench.x, height: bench.apron });
        for (const { x, y } of points(slab.gap + slab.cracks)) {
          expect(x).toBeGreaterThan(bench.x);
          expect(x).toBeLessThan(bench.right);
          expect(y).toBeGreaterThan(bench.lip);
          expect(y).toBeLessThan(bench.lip + bench.apron);
        }
        const roof = open.roof!;
        expect(roof).toBeDefined();
        expect(roof.opening.split('Z')).toHaveLength(3);
        expect(roof.shards).toHaveLength(4);
        for (const { x, y } of points(roof.opening + roof.edges + roof.seams + roof.shards.join(''))) {
          expect(x).toBeGreaterThan(0);
          expect(x).toBeLessThan(width);
          expect(y).toBeGreaterThan(0);
          expect(y).toBeLessThan(topTray);
        }
      }
    }
  });

  it('gives each state its own short cache key', () => {
    const item = { cell: 1, bucket: 'kg250', mended: false } as const;
    expect(breakageKey([])).toBe('');
    expect(breakageKey([item])).not.toBe(breakageKey([{ ...item, mended: true }]));
    const full = Array.from({ length: 16 }, (_, cell) => [{ ...item, cell }, { ...item, cell, mended: true }]).flat();
    expect(breakageKey(full).length).toBeLessThan(100);
  });

  it('stays inside the two live shader budget', () => {
    const folder = new URL('../src/', import.meta.url);
    const source = readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter(file => /\.tsx?$/.test(file))
      .map(file => readFileSync(new URL(file.replaceAll('\\', '/'), folder), 'utf8')).join('\n');
    expect(source.match(/RuntimeEffect\.Make\(/g)).toHaveLength(2);
  });
});
