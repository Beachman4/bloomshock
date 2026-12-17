import { describe, expect, it } from 'vitest';
import { bakePath, parsePath, parseTransform, pathBounds } from '../src/path.js';

describe('SVG path data', () => {
  it('handles compact numbers, implicit lines, and the current point after close', () => {
    expect(parsePath('m1.5.5-3e-2-.5h2v3z l2 4')).toEqual([
      [0, 1.5, 0.5], [1, 1.47, 0], [1, 3.4699999999999998, 0], [1, 3.4699999999999998, 3],
      [5], [1, 3.5, 4.5],
    ]);
  });

  it('reflects each smooth curve only after a curve of its own type', () => {
    expect(parsePath('M0 0 C1 2 3 4 5 6 s1 2 3 4 q2 3 4 5 t5 6 S20 21 22 23 T30 31')).toEqual([
      [0, 0, 0], [4, 1, 2, 3, 4, 5, 6], [4, 7, 8, 6, 8, 8, 10],
      [2, 10, 13, 12, 15], [2, 14, 17, 17, 21],
      [4, 17, 21, 20, 21, 22, 23], [2, 22, 23, 30, 31],
    ]);
    expect(parsePath('M0 0A8 8 0 0 1 8 8S10 12 16 16').at(-1)).toEqual([4, 8, 8, 10, 12, 16, 16]);
  });

  it('reads packed flags and corrects radii to span the endpoints', () => {
    const packed = parsePath('M0 0a1 1 0 01.5.5');
    expect(packed).toHaveLength(2);
    expect(packed[1]?.slice(-2)).toEqual([0.5, 0.5]);
    const arc = parsePath('M-4 0 A1 1 0 0 1 4 0');
    expect(arc).toHaveLength(3);
    expect(arc[1]?.at(-2)).toBeCloseTo(0, 12);
    expect(arc[1]?.at(-1)).toBeCloseTo(-4, 12);
    expect(parsePath('M0 0A0 1 0 0 1 2 3 A4 5 0 1 0 2 3')).toEqual([[0, 0, 0], [1, 2, 3]]);
  });

  it('approximates an independently parameterized rotated ellipse', () => {
    const angle = Math.PI / 6;
    const point = (theta: number) => [
      12 + 8 * Math.cos(theta) * Math.cos(angle) - 3 * Math.sin(theta) * Math.sin(angle),
      18 + 8 * Math.cos(theta) * Math.sin(angle) + 3 * Math.sin(theta) * Math.cos(angle),
    ];
    const from = point(0.3);
    const to = point(2.9);
    const [, ...curves] = parsePath(`M${from.join(' ')} A8 3 30 0 1 ${to.join(' ')}`);
    expect(curves).toHaveLength(2);
    let start = from;
    for (const [index, curve] of curves.entries()) {
      if (curve[0] !== 4) throw new Error('Expected a cubic');
      const [, x1, y1, x2, y2, x3, y3] = curve;
      for (let i = 0; i <= 10; i++) {
        const t = i / 10;
        const u = 1 - t;
        const expected = point(0.3 + 1.3 * (index + t));
        for (const [axis, c1, c2, end] of [[0, x1, x2, x3], [1, y1, y2, y3]] as const) {
          const actual = u ** 3 * start[axis]! + 3 * u ** 2 * t * c1 + 3 * u * t ** 2 * c2 + t ** 3 * end;
          expect(Math.abs(actual - expected[axis]!)).toBeLessThan(0.064);
        }
      }
      start = [x3, y3];
    }
  });

  it('computes tight Bézier bounds and separately preserves control points', () => {
    const path = parsePath('M100 100 Q400 -40 700 100 C800 140 900 140 1000 100');
    expect(pathBounds(path)).toEqual([100, 30, 900, 100]);
    expect(pathBounds(path, true)).toEqual([100, -40, 900, 180]);
  });

  it('bakes transform lists in SVG order', () => {
    const matrix = parseTransform('translate(10, 20) rotate(90 2 2) scale(-2 2)');
    const [[, x, y] = []] = bakePath(parsePath('M2 3'), matrix);
    expect(x).toBeCloseTo(8, 12);
    expect(y).toBeCloseTo(16, 12);
    expect(() => parseTransform('scale(2 1)')).toThrow(/similarity/);
    expect(() => parseTransform('translate(1,)')).toThrow();
    expect(() => parseTransform('translate(1.5.5)')).toThrow(/comma or whitespace/);
  });

  it.each(['L1 2', 'M,1 2', 'M1 2,', 'M1 2,L3 4', 'M1 2 3', 'M0 0 A1 1 0 2 1 2 2', 'M0 0Z 2 3'])(
    'rejects malformed data %s',
    (source) => expect(() => parsePath(source)).toThrow(),
  );
});
