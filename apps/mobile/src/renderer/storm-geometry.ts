import type { Weather, Wind } from '@bloomshock/engine';
import type { BoardScene } from './scene';
import type { CanvasStrike } from './types';

export interface Point { x: number; y: number }

export function bedPoint(layout: BoardScene, cell: number): Point | undefined {
  const tray = layout.trays[cell];
  if (!tray || !layout.active[cell]) return undefined;
  const occupant = layout.cells[cell];
  return { x: tray.x + tray.width * 0.5, y: tray.y + tray.height * (occupant ? 0.25 : 0.54) };
}

export function strikePoint(layout: BoardScene, cell: number): Point | undefined {
  const bed = bedPoint(layout, cell);
  return bed && (layout.cells[cell]?.heart ?? bed);
}

export interface ShatterOrigin extends Point { radius: number }

export function shatterOrigin(layout: BoardScene, cell: number): ShatterOrigin | undefined {
  const at = strikePoint(layout, cell);
  return at && { x: at.x, y: at.y, radius: (layout.trays[cell]?.width ?? 0) * 0.5 };
}

export function occupiedShatterOrigins(layout: BoardScene) {
  const origins = new Map<number, ShatterOrigin>();
  layout.cells.forEach((plant, cell) => {
    const origin = plant && shatterOrigin(layout, cell);
    if (origin) origins.set(cell, origin);
  });
  return origins;
}

export function captureShatterOrigins(layout: BoardScene, strike: CanvasStrike, previous?: ReadonlyMap<number, ShatterOrigin>) {
  const origins = new Map<number, ShatterOrigin>();
  for (const beat of strike.beats ?? []) {
    if (beat.kind !== 'resolution' || beat.outcome === 'accepted') continue;
    const at = (beat.outcome === 'shattered' ? previous?.get(beat.cell) : undefined) ?? shatterOrigin(layout, beat.cell);
    if (at) origins.set(beat.cell, { ...at });
  }
  return origins;
}

export function elapsedImpactMs(progress: number, duration: number) {
  'worklet';
  return duration * (1 - Math.sqrt(Math.max(0, 1 - progress)));
}

export function lightningEnergy(ms: number) {
  'worklet';
  if (ms < 50) return 1 - 0.62 * ms / 50;
  if (ms < 83) return 0.38 + 0.30 * (ms - 50) / 33;
  if (ms < 183) return 0.68 - 0.56 * (ms - 83) / 100;
  return 0.12 * Math.max(0, (260 - ms) / 77);
}

export const windVector: Record<Wind, Point> = {
  N: { x: 0, y: 1 }, S: { x: 0, y: -1 }, E: { x: -1, y: 0 }, W: { x: 1, y: 0 },
};

export function conduction(strike: CanvasStrike | undefined) {
  for (const event of strike?.events ?? []) {
    if (event.kind === 'strike' && event.candidate.plan.weather === 'lightning' && event.candidate.from !== undefined) {
      return { fromCell: event.candidate.from, toCell: event.candidate.cell };
    }
  }
}

export function strikeCoordinates(layout: BoardScene, strike: CanvasStrike, wind: Wind, width: number, height: number) {
  const conducted = conduction(strike);
  const bolt = strike.events.find(event => event.kind === 'bolt' && event.outcome === 'hit');
  const hit = strike.events.find(event => event.kind === 'resolution');
  if (!conducted && !bolt && !hit && strike.events.some(event => event.kind === 'bolt')) return undefined;
  const redirected = bolt?.kind === 'bolt' && bolt.redirect !== undefined ? { fromCell: bolt.cell, toCell: bolt.redirect } : undefined;
  const target = conducted?.toCell ?? redirected?.toCell ?? (bolt?.kind === 'bolt' ? bolt.cell : undefined) ?? hit?.candidate.cell ?? strike.targetCell;
  if (target === undefined) return undefined;
  const to = strikePoint(layout, target);
  if (!to) return undefined;
  const source = conducted?.fromCell ?? redirected?.fromCell;
  const from = source === undefined ? undefined : strikePoint(layout, source);
  return { cell: target, from: from ?? { x: wind === 'W' ? 3 : wind === 'E' ? width - 3 : to.x - 15,
    y: wind === 'S' ? height - 3 : wind === 'N' ? 3 : to.y - 24 }, to };
}

export function noise(seed: number) {
  'worklet';
  const n = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return n - Math.floor(n);
}

export function impactStar({ x, y }: Point) {
  return `M${x} ${y - 9}l1.3 7.7 5.7 1.3-5.7 1.3-1.3 7.7-1.3-7.7-5.7-1.3 5.7-1.3Z`;
}

/** A star of cracks around the heart of a plant that is about to break. */
export function fractureStar({ x, y }: Point, radius: number, seed: number) {
  let path = '';
  for (let i = 0; i < 7; i++) {
    const angle = (i + noise(seed + i) * 0.7) / 7 * Math.PI * 2;
    const bend = angle + (noise(seed + i + 9) - 0.5) * 0.8;
    const mid = radius * (0.35 + noise(seed + i + 17) * 0.2);
    const reach = radius * (0.75 + noise(seed + i + 29) * 0.35);
    path += `M${x} ${y}L${x + Math.cos(bend) * mid} ${y + Math.sin(bend) * mid}L${x + Math.cos(angle) * reach} ${y + Math.sin(angle) * reach}`;
  }
  return path;
}

/** Triangular shards flying out from a broken plant or shell. */
export function shardPath({ x, y }: Point, radius: number, seed: number, time: number, fall = time, accent = false) {
  'worklet';
  let path = '';
  for (let i = 0; i < (accent ? 1 : 8); i++) {
    const angle = (i + noise(seed + i)) / 8 * Math.PI * 2;
    const distance = radius * (0.12 + time * (0.7 + noise(seed + i + 31) * 0.9));
    const size = radius * (0.09 + noise(seed + i + 53) * 0.11);
    const spin = angle + time * (noise(seed + i + 71) - 0.5) * 7;
    const cx = x + Math.cos(angle) * distance;
    const cy = y + Math.sin(angle) * distance + radius * 0.55 * fall * fall;
    path += 'M' + (cx + Math.cos(spin) * size) + ' ' + (cy + Math.sin(spin) * size) +
      'L' + (cx + Math.cos(spin + 2.2) * size) + ' ' + (cy + Math.sin(spin + 2.2) * size) +
      'L' + (cx + Math.cos(spin + 3.9) * size * 0.8) + ' ' + (cy + Math.sin(spin + 3.9) * size * 0.8) + 'Z';
  }
  return path;
}

export const arcInk = [
  ['main', '#565fff', 17, 7],
  ['main', '#59dcff', 6, 2.5],
  ['branches', '#83aafa', 3, 2],
  ['branches', '#ceecff', 1, 0],
  ['main', '#f4fbff', 2.5, 0],
] as const;

export function arcPath(from: Point, to: Point, seed: number, lift = 0) {
  'worklet';
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.max(1, Math.hypot(dx, dy));
  const amplitude = Math.min(19, length * 0.16);
  const nx = -dy / length;
  const ny = dx / length;
  let main = 'M' + from.x + ' ' + from.y;
  let branches = '';
  for (let i = 1; i < 11; i++) {
    const t = i / 11;
    const bend = (noise(seed + i) - 0.5) * amplitude + Math.sin(Math.PI * t) * amplitude * 0.55;
    const curve = Math.sin(Math.PI * t);
    const x = from.x + dx * t + nx * bend + (lift ? -Math.sign(dx || 1) * Math.sin(2 * Math.PI * t) * Math.min(19, lift * 0.28) : 0);
    const y = from.y + dy * t + ny * bend - lift * curve;
    main += 'L' + x + ' ' + y;
    if (i === 3 || i === 5 || i === 8) {
      const sign = i === 5 ? -1 : 1;
      const reach = amplitude * (0.8 + noise(seed + i * 9));
      branches += 'M' + x + ' ' + y +
        'l' + (dx * 0.09 + nx * reach * sign * 0.34) + ' ' + (dy * 0.09 + ny * reach * sign * 0.34) +
        'l' + (dx * 0.025 + nx * reach * sign) + ' ' + (dy * 0.025 + ny * reach * sign);
    }
  }
  return { main: main + 'L' + to.x + ' ' + to.y, branches };
}

export function incomingEdge(layout: BoardScene, wind: Wind) {
  const horizontal = wind === 'N' || wind === 'S';
  const edge = wind === 'N' || wind === 'W' ? -1 : 1;
  const active = layout.hitRects.flatMap((rect, cell) => layout.active[cell] ? [{ rect, cell }] : []);
  const axis = (cell: number) => horizontal ? Math.floor(cell / layout.columns) : cell % layout.columns;
  const indices = active.map(({ cell }) => axis(cell));
  const end = edge > 0 ? Math.max(...indices) : Math.min(...indices);
  return active.filter(({ cell }) => axis(cell) === end).map(({ rect }) => {
    const { x, y, width, height } = rect;
    const half = (horizontal ? width : height) * 0.42;
    const cx = horizontal ? x + width / 2 : x + (edge > 0 ? width : 0);
    const cy = horizontal ? y + (edge > 0 ? height : 0) : y + height / 2;
    const dx = horizontal ? 1 : 0;
    const dy = horizontal ? 0 : 1;
    const v = windVector[wind];
    return `M${cx - dx * half} ${cy - dy * half}L${cx + dx * half} ${cy + dy * half}` +
      `M${cx - dx * 5 - v.x * 7} ${cy - dy * 5 - v.y * 7}L${cx - v.x * 3} ${cy - v.y * 3}` +
      `L${cx + dx * 5 - v.x * 7} ${cy + dy * 5 - v.y * 7}`;
  }).join('');
}


export function particleTravel(weather: Weather, wind: Wind, near: boolean): Point {
  const { x: dx, y: dy } = windVector[wind];
  const rain = weather === 'rain' || weather === 'lightning';
  const speed = rain ? (near ? 270 : 145) : 21;
  return { x: speed * (dx * 0.68 + 0.20), y: speed * (rain ? 0.75 + dy * 0.21 : -0.58) };
}

export function weatherParticles(weather: Weather, wind: Wind, width: number, height: number, near: boolean) {
  const { x: dx, y: dy } = windVector[wind];
  const rain = weather === 'rain' || weather === 'lightning';
  const count = rain ? Math.round(Math.min(105, height * (near ? 0.13 : 0.22))) : 28;
  let path = '';
  for (let i = 0; i < count; i++) {
    const seed = i + (near ? 200 : 0);
    const len = (near ? 13 : 6) + noise(seed + 2) * (near ? 20 : 12);
    const vx = (dx * 0.68 + 0.20) * len;
    const vy = (0.75 + dy * 0.21) * len;
    const weight = (near ? 0.63 : 0.37) * (0.62 + noise(seed + 14) * 0.55);
    const size = 0.45 + noise(seed + 9) * 1.4;
    // One static path covers the tiles traversed by a positive modulo transform.
    for (const col of [-1, 0, 1]) {
      for (const row of [-1, 0, 1]) {
        const x = (noise(seed) + col) * width;
        const y = (noise(seed + 57) + row) * height;
        if (rain) {
          path += `M${x} ${y}Q${x + vx * 0.8 + weight} ${y + vy * 0.8} ${x + vx} ${y + vy}` +
            `Q${x + vx * 0.86 - weight} ${y + vy * 0.95} ${x} ${y}Z`;
        } else if (weather === 'frost') {
          path += `M${x - size} ${y}q${size} ${-size * 1.7} ${size * 2} 0q${-size} ${size * 1.7} ${-size * 2} 0Z`;
        } else {
          path += `M${x - size} ${y - size}q${size * 3} ${-size * 0.4} ${size * 2} ${size * 2}` +
            `q${-size * 2} ${-size * 0.45} ${-size * 2} ${-size * 2}Z`;
        }
      }
    }
  }
  return path;
}

export function tabletopSplashes(layout: BoardScene, time: number) {
  let path = '';
  for (const bench of layout.benches) {
    for (const cell of bench.cells) {
      if (!layout.active[cell]) continue;
      const { x, y, width: s } = layout.trays[cell]!;
      for (let i = 0; i < 4; i++) {
        const seed = cell * 11 + i;
        const phase = (noise(seed + 33) + time * 2) % 1;
        if (phase > 0.46) continue;
        const center = x + s * (0.27 + noise(seed + 21) * 0.45);
        const top = y + s * (0.49 + noise(seed + 49) * 0.15);
        const radius = Math.min(s * 0.065, 0.8 + phase * 6);
        path += `M${center - radius} ${top}q${radius} -1 ${2 * radius} 0m${-radius} -2h0.35`;
      }
    }
  }
  return path;
}

export const auroraInk = [
  ['#8479cb45', 22, 0, 11],
  ['#49d19c52', 9, 7, 5],
  ['#a9e5c692', 1.15, 11, 0.9],
] as const;

export function auroraRibbon(width: number, height: number) {
  const y = height * 0.25;
  const rise = Math.min(76, height * 0.18);
  return `M-20 ${y}Q${width * 0.23} ${y + rise} ${width * 0.54} ${y + rise * 0.25}T${width + 25} ${y + rise * 0.32}`;
}

export function windTravelIcon(wind: Wind) {
  const { x, y } = windVector[wind];
  return x < 0 ? 'arrow_w' : x > 0 ? 'arrow_e' : y < 0 ? 'arrow_n' : 'arrow_s';
}
