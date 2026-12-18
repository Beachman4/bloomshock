import type { Weather } from '@bloomshock/engine';
import { Raster, type Color } from './raster.js';
import type { ReplayTimeline } from './replay-timeline.js';

export const artWidth = 720;
export const artHeight = 1280;
const brass = [150, 120, 72] as const;
const storms: Record<Weather, Color> = {
  clear: [174, 200, 180], rain: [101, 195, 255], lightning: [212, 184, 255],
  frost: [167, 234, 251], blood_moon: [250, 87, 122], aurora: [97, 255, 178],
};

function drawFrame(timeline: ReplayTimeline, index: number, elapsed: number) {
  const state = timeline.states[index]!;
  const previous = timeline.states[Math.max(0, index - 1)]!;
  const weather = timeline.cues[index - 1]?.weather ?? 'clear';
  const tint = storms[weather];
  const flash = index && weather !== 'clear' ? Math.max(0, 1 - elapsed / 8) : 0;
  const frame = new Raster(artWidth, artHeight);
  for (let y = 0; y < artHeight; y++) for (let x = 0; x < artWidth; x++) {
    const halo = Math.max(0, 1 - ((x - 360) / 324) ** 2 - ((y - 535) / 335) ** 2);
    const p = (y * artWidth + x) * 3;
    frame.pixels[p] = 9 + (11 + tint[0] * 0.13) * halo + tint[0] * flash * 0.22;
    frame.pixels[p + 1] = 13 + (21 + tint[1] * 0.15) * halo + tint[1] * flash * 0.22;
    frame.pixels[p + 2] = 17 + (14 + tint[2] * 0.12) * halo + tint[2] * flash * 0.22;
  }
  frame.rect(29, 29, 662, 2, brass);
  frame.rect(29, 1248, 662, 2, brass);
  frame.rect(29, 29, 2, 1221, brass);
  frame.rect(689, 29, 2, 1221, brass);
  frame.rect(112, 778, 496, 2, brass);
  frame.rect(112, 1148, 496, 2, brass);

  const gene = timeline.gene ? { gene: timeline.gene, ...(timeline.genePattern === undefined ? {} : { genePattern: timeline.genePattern }) } : {};
  const depth = previous.stacks + (state.stacks - previous.stacks) * Math.min(1, elapsed / 12);
  const size = Math.round(495 + 24 * depth);
  const left = Math.round((artWidth - size) / 2);
  const top = 695 - Math.round(size * 0.81);
  if (state.shattered) {
    const scatter = previous.shattered ? 17 : Math.min(17, elapsed);
    frame.sprite(timeline.artId, left, top, size, {
      disperse: 4 + scatter * 4, opacity: 1 - scatter / 25, tint: [255, 124, 144], ...gene,
    });
    for (let i = 0; i < 25; i++) {
      const angle = i * 2.4;
      const distance = (18 + i % 7 * 12) + scatter * (1 + i % 5 / 2);
      const x = 360 + Math.round(Math.cos(angle) * distance);
      const y = 495 + Math.round(Math.sin(angle) * distance + scatter * 1.4);
      const color = [250, 160 + i % 5 * 15, 166] as const;
      frame.rect(x - 3, y, 7, 2, color);
      frame.rect(x, y - 3, 2, 7, color);
    }
    return frame.pixels;
  }

  frame.sprite(timeline.artId, left, top, size, { ...(flash ? { tint } : {}), ...gene });
  const activeReaction = state.latest?.reaction;
  if (activeReaction) frame.sprite('reaction:' + activeReaction, left, top, size, {
    opacity: state.latest?.outcome === 'intercepted' ? 1 : 0.72,
  });
  return frame.pixels;
}

export function* replayFrames(timeline: ReplayTimeline, signal: AbortSignal) {
  let index = 0;
  let start = -20;
  let frame: Buffer | undefined;
  for (let n = 0; n < timeline.frames; n++) {
    signal.throwIfAborted();
    if (timeline.cues[index]?.frame === n) {
      index++;
      start = n;
    }
    const elapsed = n - start;
    if (!frame || elapsed <= (timeline.states[index]!.shattered ? 17 : 12)) frame = drawFrame(timeline, index, elapsed);
    yield frame;
  }
}
