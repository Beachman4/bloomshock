import type { BoardScene } from './scene';
import { noise, type Point } from './storm-geometry';

/** Artwork only ever sees a band. An exact weight in a cache key or a sprite would leak it. */
export type WeightBucket = 'under10' | 'kg10' | 'kg50' | 'kg250';
export type BreakingBucket = Exclude<WeightBucket, 'under10'>;

const floors = [['kg250', 250_000], ['kg50', 50_000], ['kg10', 10_000]] as const;
const order: Record<WeightBucket, number> = { under10: 0, kg10: 1, kg50: 2, kg250: 3 };
const heft: Record<WeightBucket, { size: number; girth: number }> = {
  under10: { size: 1, girth: 0 }, kg10: { size: 1.06, girth: 0.04 }, kg50: { size: 1.14, girth: 0.08 }, kg250: { size: 1.24, girth: 0.14 },
};

export function weightBucket(weightGrams: number): WeightBucket {
  return floors.find(([, grams]) => weightGrams >= grams)?.[0] ?? 'under10';
}

/** Weight stays secret until the second strike, so a lighter-looking plant can still be a giant. */
export function revealedBucket(strikes: number, weightGrams: number | undefined): WeightBucket {
  return strikes >= 2 && weightGrams !== undefined ? weightBucket(weightGrams) : 'under10';
}

export function bucketSize(bucket: WeightBucket = 'under10') {
  return heft[bucket].size;
}

/** Widens the art around its stem, as far as its tile allows, and presses it down into the soil. */
export function bucketGirth(bounds: readonly (readonly [number, number, number, number])[], bucket: WeightBucket = 'under10') {
  const { girth } = heft[bucket];
  if (!girth || !bounds.length) return { sx: 1, sy: 1 };
  const left = Math.min(...bounds.map(([x]) => x));
  const right = Math.max(...bounds.map(([x, , width]) => x + width));
  const room = Math.min(0.5 / Math.max(0.001, 0.5 - left), 0.5 / Math.max(0.001, right - 0.5));
  return { sx: Math.max(1, Math.min(1 + girth, room)), sy: 1 - girth / 3 };
}

/** Bed number to the heaviest plant it has ever carried. */
export type Seams = Readonly<Record<string, BreakingBucket>>;

export function parseSeams(raw: string | undefined): Seams {
  try {
    const value: unknown = JSON.parse(raw ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([bed, bucket]) => /^\d{1,2}$/.test(bed) &&
      typeof bucket === 'string' && bucket !== 'under10' && Object.hasOwn(order, bucket)));
  } catch { return {}; }
}

/** Returns the same object when nothing heavier has landed. */
export function recordSeams(seams: Seams, living: Seams): Seams {
  const heavier = Object.entries(living).filter(([bed, bucket]) => order[bucket] > order[seams[bed] ?? 'under10']);
  return heavier.length ? { ...seams, ...Object.fromEntries(heavier) } : seams;
}

export interface Breakage {
  readonly cell: number;
  readonly bucket: BreakingBucket;
  /** The plant is gone and gold fills the cracks it left. */
  readonly mended: boolean;
}

export function breakageScene(seams: Seams, living: Seams, beds: readonly { number: number; cell: number }[]): readonly Breakage[] {
  return beds.flatMap(({ number, cell }): Breakage[] => {
    const now = living[number];
    const past = seams[number];
    return [
      ...(past && order[past] > order[now ?? 'under10'] ? [{ cell, bucket: past, mended: true }] : []),
      ...(now ? [{ cell, bucket: now, mended: false }] : []),
    ];
  });
}

/** Two or three characters per bed. It becomes part of a file name, which has to stay under 255. */
export function breakageKey(breakage: readonly Breakage[]): string {
  return breakage.map(({ cell, bucket, mended }) => cell + (mended ? ' xyz' : ' abc')[order[bucket]]!).sort().join('');
}

function crack(from: Point, to: Point, seed: number, sway: number, joints = 6) {
  const points = Array.from({ length: joints + 1 }, (_, index) => {
    const t = index / joints;
    const offset = index === 0 || index === joints ? 0 : (noise(seed + index) - 0.5) * 2 * sway;
    const length = Math.max(1, Math.hypot(to.x - from.x, to.y - from.y));
    return { x: from.x + (to.x - from.x) * t - (to.y - from.y) / length * offset,
      y: from.y + (to.y - from.y) * t + (to.x - from.x) / length * offset };
  });
  return points.map(({ x, y }, index) => (index ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2)).join('');
}

/** Each weight band keeps the damage of the lighter bands below it. The same lines turn gold once mended. */
export function breakageArt({ cell, bucket }: Breakage, layout: Pick<BoardScene, 'trays' | 'benches'>, width: number, height: number) {
  const tray = layout.trays[cell];
  const bench = layout.benches.find(item => item.cells.includes(cell));
  if (!tray || !bench) return undefined;
  const s = tray.width;
  const seed = cell * 17 + 3;
  const front = { x: tray.x + s * 0.60, y: tray.y + s * 0.88 };
  const fork = { x: tray.x + s * 0.50, y: tray.y + s * 0.68 };
  const trayCracks = crack({ x: tray.x + s * 0.36, y: tray.y + s * 0.42 }, fork, seed, s * 0.05) +
    crack(fork, front, seed + 9, s * 0.04) + crack(fork, { x: tray.x + s * 0.84, y: tray.y + s * 0.62 }, seed + 21, s * 0.05);
  if (bucket === 'kg10') return { tray: trayCracks };

  const half = s * 0.055;
  const split = {
    cracks: crack({ x: tray.x + s * 0.58, y: bench.lip - s * 0.2 }, { x: front.x, y: bench.lip }, seed + 31, s * 0.03) +
      crack({ x: front.x, y: bench.lip }, { x: front.x - s * 0.05, y: bench.lip + s * 0.14 }, seed + 37, s * 0.03) +
      crack({ x: front.x, y: bench.lip }, { x: front.x - s * 0.42, y: bench.lip + s * 0.06 }, seed + 43, s * 0.03),
    gap: `M${front.x - half} ${bench.lip}L${front.x + half} ${bench.lip}L${front.x - s * 0.05} ${bench.lip + s * 0.14}Z`,
  };
  if (bucket === 'kg50') return { tray: trayCracks, bench: split };

  const x = Math.max(width * 0.32, Math.min(width * 0.68, tray.x + s / 2));
  const y = height * 0.22;
  const radius = Math.min(width * 0.1, height * 0.08);
  const rim = Array.from({ length: 9 }, (_, index) => {
    const angle = index / 9 * Math.PI * 2;
    const reach = radius * (0.62 + noise(seed + 50 + index) * 0.5);
    return { x: x + Math.cos(angle) * reach, y: y + Math.sin(angle) * reach };
  });
  return { tray: trayCracks, bench: split, roof: {
    x, y, radius,
    hole: rim.map((point, index) => (index ? 'L' : 'M') + point.x.toFixed(2) + ' ' + point.y.toFixed(2)).join('') + 'Z',
    cracks: rim.filter((_, index) => index % 2 === 0).map((point, index) => crack(point,
      { x: x + (point.x - x) * 1.9, y: y + (point.y - y) * 1.9 }, seed + 70 + index * 11, radius * 0.12, 4)).join(''),
  } };
}

/** The column of rain that falls in through an open roof. */
export function roofRain(breakage: readonly Breakage[], layout: Pick<BoardScene, 'trays' | 'benches'>, width: number, height: number) {
  return breakage.flatMap(item => {
    const roof = item.mended ? undefined : breakageArt(item, layout, width, height)?.roof;
    const tray = layout.trays[item.cell];
    if (!roof || !tray) return [];
    const bottom = tray.y + tray.height * 0.6;
    return [`M${roof.x - roof.radius * 0.7} ${roof.y}H${roof.x + roof.radius * 0.7}L${tray.x + tray.width * 0.9} ${bottom}H${tray.x + tray.width * 0.1}Z`];
  }).join('');
}
