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
  const redirected = bolt?.kind === 'bolt' && bolt.redirect !== undefined ? { fromCell: bolt.cell, toCell: bolt.redirect } : undefined;
  const target = conducted?.toCell ?? redirected?.toCell ?? (bolt?.kind === 'bolt' ? bolt.cell : undefined) ?? hit?.candidate.cell ?? strike.targetCell;
  const to = target === undefined ? undefined : strikePoint(layout, target);
  if (!to) return undefined;
  const source = conducted?.fromCell ?? redirected?.fromCell;
  const from = source === undefined ? undefined : strikePoint(layout, source);
  return { from: from ?? { x: wind === 'W' ? 3 : wind === 'E' ? width - 3 : to.x - 15,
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

export const arcInk = [
  ['main', '#565fff', 17, 7],
  ['main', '#71cfff', 6, 2.5],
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
  const count = rain ? Math.round(Math.min(96, height * (near ? 0.12 : 0.17))) : 30;
  let path = '';
  for (let i = 0; i < count; i++) {
    const seed = i + (near ? 200 : 0);
    const x = noise(seed) * width;
    const y = noise(seed + 57) * height;
    const len = (near ? 29 : 14) + noise(seed + 2) * (near ? 29 : 17);
    if (rain) path += `M${x} ${y}l${(dx * 0.65 + 0.22) * len} ${(0.75 + dy * 0.22) * len}`;
    else if (weather === 'frost') path += `M${x - 2} ${y}h4M${x} ${y - 2}v4`;
    else path += `M${x} ${y - 2}l1.4 2-1.4 2-1.4-2Z`;
  }
  return path;
}

export function tabletopSplashes(benches: readonly Pick<BoardScene['benches'][number], 'x' | 'right' | 'lip'>[], time: number) {
  return benches.map(({ x, right, lip }, row) => {
    let path = '';
    for (let i = 0; i < 16; i++) {
      const phase = (noise(i + 33 * row) + time * 2) % 1;
      if (phase > 0.58) continue;
      const left = x + (right - x) * (0.08 + noise(i + 21 * row) * 0.84);
      const top = lip - 3 - noise(i + 49) * 10;
      const radius = 1 + phase * 5;
      path += `M${left - radius} ${top}q${radius} -2 ${2 * radius} 0m-1 -3h0.4`;
    }
    return path;
  }).join('');
}

export function windTravelIcon(wind: Wind) {
  const { x, y } = windVector[wind];
  return x < 0 ? 'arrow_w' : x > 0 ? 'arrow_e' : y < 0 ? 'arrow_n' : 'arrow_s';
}
