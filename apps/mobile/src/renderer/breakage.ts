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
  return fracturePath(points);
}

function fracturePath(points: readonly Point[]) {
  return points.map(({ x, y }, index) => (index ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2)).join('');
}

// The five roof mullions in conservatory_backdrop.svg, in its 1080 × 1920 view box.
const roofRibs = [
  [[109, 68], [223, 406], [384, 527]],
  [[222, 0], [305, 303], [438, 481]],
  [[540, 4], [540, 242.5], [540, 481]],
  [[850, 0], [776, 312], [651, 486]],
  [[968, 68], [848, 422], [689, 529]],
] as const;

function ribX(index: number, y: number, width: number, height: number) {
  const [[x0, y0], [x1, y1], [x2, y2]] = roofRibs[index]!;
  const delta = Math.max(0, Math.min(y2 - y0, y * 1920 / height - y0));
  const linear = 2 * (y1 - y0);
  const quadratic = y0 - 2 * y1 + y2;
  const t = 2 * delta / (linear + Math.sqrt(linear * linear + 4 * quadratic * delta));
  return ((1 - t) ** 2 * x0 + 2 * t * (1 - t) * x1 + t * t * x2) * width / 1080;
}

type BreakageLayout = Pick<BoardScene, 'trays' | 'benches' | 'columns'>;
interface BreakageArt {
  readonly tray: string;
  readonly bench?: {
    readonly bounds: { x: number; y: number; width: number; height: number };
    readonly cracks: string;
    readonly gap: string;
  };
  readonly roof?: NonNullable<ReturnType<typeof makeRoof>>;
  /** 50 kg: a single roof pane popped out of its glazing bars. */
  readonly pane?: { readonly shard: string; readonly x: number; readonly y: number };
  /** Roof-Breaker light: warm brass glow bursting upward from the bed, stronger per band. */
  readonly burst: { readonly path: string; readonly top: number; readonly bottom: number; readonly strength: number };
}

const burstReach: Record<BreakingBucket, number> = { kg10: 1.1, kg50: 2.1, kg250: 3.6 };
const burstStrength: Record<BreakingBucket, number> = { kg10: 0.45, kg50: 0.7, kg250: 1 };

/** A tapered shaft of warm light rising from the tray towards the roof. */
function burstArt(tray: { x: number; y: number; width: number }, bucket: BreakingBucket, roofBottom?: number) {
  const s = tray.width;
  const bottom = tray.y + s * 0.42;
  const reach = s * burstReach[bucket];
  const top = Math.max(roofBottom ?? 0, bottom - reach);
  const flare = s * (0.22 + 0.16 * burstStrength[bucket]);
  const cx = tray.x + s / 2;
  const path = `M${(cx - s * 0.18).toFixed(2)} ${bottom.toFixed(2)}L${(cx - flare).toFixed(2)} ${top.toFixed(2)}` +
    `H${(cx + flare).toFixed(2)}L${(cx + s * 0.18).toFixed(2)} ${bottom.toFixed(2)}Z`;
  return { path, top, bottom, strength: burstStrength[bucket] };
}

type PanePoint = readonly [across: number, down: number];
const upperEdge: readonly PanePoint[] = [[0, .24], [.16, .18], [.28, .31], [.43, .08], [.62, .18], [.75, .04], [.89, .16], [1, .28]];
const lowerEdge: readonly PanePoint[] = [[0, .68], [.18, .78], [.33, .54], [.49, .89], [.65, .73], [.82, .93], [1, .67]];

function makeRoof(cell: number, layout: BreakageLayout, width: number, height: number) {
  const topTray = Math.min(...layout.benches.map(bench => layout.trays[bench.cells[0]!]!.y));
  const bottom = Math.min(height * 0.26, topTray - 3);
  if (bottom < 5) return;
  const column = cell % layout.columns;
  const left = column < layout.columns / 2;
  const inner = layout.columns === 2 || column === 1 || column === 2;
  // Use the pane next to the affected column and the one across its nearest rib.
  const centerRib = 2;
  const middleRib = left ? 1 : 3;
  const outerRib = left ? 0 : 4;
  const start = inner ? centerRib : outerRib;
  const shared = middleRib;
  const neighbor = inner ? outerRib : centerRib;
  const top = Math.min(height * (inner ? 0.085 : 0.13), bottom * 0.5);
  const span = bottom - top;
  const inset = Math.max(0.7, width * 5 / 1080);
  const pane = (from: number, to: number, gap = inset) => ([across, down]: PanePoint): Point => {
    const y = top + down * span;
    const direction = Math.sign(to - from);
    const a = ribX(from, y, width, height) + direction * gap;
    const b = ribX(to, y, width, height) - direction * gap;
    return { x: a + across * (b - a), y };
  };
  const main = pane(start, shared);
  const side = pane(shared, neighbor);
  const jagged = (points: readonly PanePoint[], seed: number) => points.map(([across, down], i): PanePoint =>
    [across, across === 0 || across === 1 ? down : down + (noise(seed + i) - .5) * .07]);
  const upperPoints = jagged(upperEdge, column * 23);
  const lowerPoints = jagged(lowerEdge, column * 23 + 11);
  const wingPoints = [[0, .32], [.10, .27], [.24, .39], [.49, .23], [.39, .52], [.62, .62], [.33, .69], [.21, .56],
    [.09, .74], [0, .69]] as const;
  const upper = upperPoints.map(main);
  const lower = lowerPoints.map(main);
  const wingEdge = wingPoints.map(side);
  const joinRib = pane(start, shared, 0);
  const sideShard = ([[0, .42], [.12, .44], [.34, .31], [.17, .62], [0, .53]] as const).map(side);
  const shards = [
    ([[0, .40], [.15, .36], [.28, .31], [.22, .59], [.10, .49], [0, .63]] as const).map(main),
    ([[1, .35], [.87, .34], [.73, .42], [.85, .47], [.80, .64], [1, .54]] as const).map(main),
    ([[.37, .66], [.49, .78], [.56, .67], [.55, .57]] as const).map(main),
    sideShard,
  ];
  const a = main([.28, .49]);
  const b = main([.70, .49]);
  const mouth = { left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), y: a.y };
  return {
    top, bottom, mouth,
    opening: fracturePath([...upper, main([1, .47]), ...[...lower].reverse(), main([0, .47])]) + 'Z' +
      fracturePath([...wingEdge, side([0, .51])]) + 'Z',
    edges: fracturePath(upper) + fracturePath(lower) + fracturePath(wingEdge),
    seams: fracturePath(upperPoints.map(joinRib)) + fracturePath(lowerPoints.slice(2).map(joinRib)) +
      fracturePath(wingPoints.map(pane(shared, neighbor, 0))),
    shards: shards.map(points => fracturePath(points) + 'Z'),
  };
}

/** Each weight band keeps the damage of the lighter bands below it. The same lines turn gold once mended. */
export function breakageArt({ cell, bucket }: Breakage, layout: BreakageLayout, width: number, height: number): BreakageArt | undefined {
  const tray = layout.trays[cell];
  const bench = layout.benches.find(item => item.cells.includes(cell));
  if (!tray || !bench) return undefined;
  const s = tray.width;
  const seed = cell * 17 + 3;
  const front = { x: tray.x + s * 0.60, y: tray.y + s * 0.88 };
  const fork = { x: tray.x + s * 0.50, y: tray.y + s * 0.68 };
  const trayCracks = crack({ x: tray.x + s * 0.36, y: tray.y + s * 0.42 }, fork, seed, s * 0.05) +
    crack(fork, front, seed + 9, s * 0.04) + crack(fork, { x: tray.x + s * 0.84, y: tray.y + s * 0.62 }, seed + 21, s * 0.05);
  if (bucket === 'kg10') return { tray: trayCracks, burst: burstArt(tray, bucket) };

  const { x, right, lip, apron } = bench;
  const root = { x: front.x, y: lip + apron * 0.12 };
  const joint = { x: front.x - s * 0.05, y: lip + apron * 0.53 };
  const tip = { x: front.x - s * 0.09, y: lip + apron * 0.93 };
  const split = {
    bounds: { x, y: lip, width: right - x, height: apron },
    cracks: crack(root, joint, seed + 31, apron * 0.08, 3) +
      crack(joint, tip, seed + 37, apron * 0.08, 3) +
      crack(joint, { x: front.x - s * 0.36, y: lip + apron * 0.68 }, seed + 43, apron * 0.1),
    gap: fracturePath([{ x: root.x - s * 0.03, y: root.y }, { x: root.x + s * 0.035, y: root.y },
      { x: joint.x + s * 0.019, y: joint.y }, tip, joint]) + 'Z',
  };
  const roof = makeRoof(cell, layout, width, height);
  if (bucket === 'kg50') {
    const shard = roof?.shards[0];
    const mid = roof && { x: (roof.mouth.left + roof.mouth.right) / 2, y: roof.top + (roof.bottom - roof.top) * 0.45 };
    return { tray: trayCracks, bench: split, burst: burstArt(tray, bucket, roof?.bottom),
      ...(shard && mid ? { pane: { shard, ...mid } } : {}) };
  }
  return { tray: trayCracks, bench: split, burst: burstArt(tray, bucket, roof ? roof.mouth.y : undefined), ...(roof ? { roof } : {}) };
}

/** The column of rain that falls in through an open roof. */
export function roofRain(breakage: readonly Breakage[], layout: BreakageLayout, width: number, height: number) {
  return breakage.flatMap(item => {
    const roof = item.mended ? undefined : breakageArt(item, layout, width, height)?.roof;
    const tray = layout.trays[item.cell];
    if (!roof || !tray) return [];
    const { left, right, y } = roof.mouth;
    const bottom = tray.y + tray.height * 0.6;
    return [`M${left} ${y}H${right}L${tray.x + tray.width * 0.9} ${bottom}H${tray.x + tray.width * 0.1}Z`];
  }).join('');
}
