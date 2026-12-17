import { REACTIONS, REACTION_CLASSES, STRIKE_MATH } from '@bloomshock/engine';
import type { BoardScene } from './scene';
import { noise } from './storm-geometry';
import type { CanvasPop, CanvasStrike } from './types';

export interface ResolveMark { cell: number; multiplier: number; reaction: boolean }
export interface Bounds { left: number; top: number; width: number; height: number }

export function resolveMarks(strike: CanvasStrike, layout: BoardScene, pops: readonly CanvasPop[]) {
  const marks = new Map<number, ResolveMark>();
  for (const event of strike.events) {
    if (event.kind !== 'resolution' || event.result.outcome !== 'accepted') continue;
    const { cell, plan } = event.candidate;
    const reaction = plan.reaction.class === 'good';
    const multiplier = reaction ? REACTION_CLASSES[plan.reaction.class].appraisalMultiplier : STRIKE_MATH.g[plan.depth];
    if (multiplier !== undefined && (!marks.get(cell)?.reaction || reaction)) marks.set(cell, { cell, multiplier, reaction });
  }
  for (const beat of strike.beats ?? []) {
    if (beat.kind !== 'resolution' || beat.outcome !== 'accepted') continue;
    const reaction = beat.reaction !== null && REACTIONS[beat.reaction].class === 'good';
    const multiplier = reaction ? REACTION_CLASSES.good.appraisalMultiplier : STRIKE_MATH.g[beat.depth];
    if (multiplier !== undefined) marks.set(beat.cell, { cell: beat.cell, multiplier, reaction });
  }
  // The live event can arrive just before the updated specimen. Weather is unique in a plant's strike history.
  if (!strike.events.length && strike.targetCell !== undefined) {
    const cell = strike.targetCell;
    const strikes = layout.cells[cell]?.strikes;
    const index = strikes?.indexOf(strike.weather);
    const depth = index !== undefined && index >= 0 ? index + 1 : (strikes?.length ?? 0) + 1;
    const multiplier = strikes ? STRIKE_MATH.g[depth] : undefined;
    if (multiplier !== undefined && pops.some(pop => pop.cell === cell && pop.tone === 'gold')) {
      marks.set(cell, { cell, multiplier, reaction: false });
    }
  }
  return [...marks.values()].filter(({ cell }) => layout.active[cell]);
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function stampPositions(marks: readonly ResolveMark[], layout: BoardScene, width: number, height: number,
  obstructed: readonly Bounds[]) {
  const occupied = [...obstructed];
  return marks.flatMap(mark => {
    const tray = layout.trays[mark.cell]!;
    const stampWidth = Math.min(44, tray.width * 0.78, width - 8);
    const stampHeight = Math.min(21, Math.max(14, tray.height * 0.46), height - 8);
    if (stampWidth < 18 || stampHeight < 12) return [];
    const x = tray.x + tray.width / 2;
    const preferredTop = tray.y + tray.height * 0.78 - stampHeight / 2;
    const left = clamp(x - stampWidth / 2, 4, width - stampWidth - 4);
    const neighbors = occupied.filter(rect => left < rect.left + rect.width + 2 && left + stampWidth + 2 > rect.left);
    const candidates = [preferredTop, ...neighbors.flatMap(rect => [rect.top - stampHeight - 3, rect.top + rect.height + 3])];
    const top = candidates.map(y => clamp(y, 4, height - stampHeight - 4))
      .sort((a, b) => Math.abs(a - preferredTop) - Math.abs(b - preferredTop))
      .find(y => !neighbors.some(rect => y < rect.top + rect.height + 2 && y + stampHeight + 2 > rect.top));
    if (top === undefined) return [];
    const bounds = { left, top, width: stampWidth, height: stampHeight };
    occupied.push(bounds);
    return [{ ...mark, ...bounds, x: left + stampWidth / 2, y: top + stampHeight / 2 }];
  });
}

export const stampInk = {
  strike: { face: '#16150ff5', rim: '#c99b52', text: '#f6d996', glint: '#ffe6aa', particle: '#db9a4e' },
  reaction: { face: '#10211ff5', rim: '#7bc4b7', text: '#c5f5df', glint: '#e2ffe7', particle: '#92d5bf' },
};

export function burstParticles(cell: number) {
  return Array.from({ length: 7 }, (_, index) => {
    const seed = cell * 29 + index;
    return { vx: (index - 3) * 13 + (noise(seed) - 0.5) * 11, vy: -23 - noise(seed + 13) * 46,
      size: 1.5 + noise(seed + 7) * 2, spin: (noise(seed + 3) - 0.5) * 5, glint: index % 3 === 0 };
  });
}

export function burstPose(x: number, y: number, particle: ReturnType<typeof burstParticles>[number], time: number,
  width: number, height: number) {
  'worklet';
  const margin = particle.size * 2;
  return { x: Math.max(margin, Math.min(width - margin, x + particle.vx * time)),
    y: Math.max(margin, Math.min(height - margin, y + particle.vy * time + 22 * time * time)),
    angle: particle.spin * time };
}
