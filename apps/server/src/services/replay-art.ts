import type { Weather } from '@bloomshock/engine';
import type { ReplayTimeline } from './replay-timeline.js';

const resolution = 2;
export const artWidth = 360 * resolution;
export const artHeight = 640 * resolution;
type Color = readonly [number, number, number];
const brass: Color = [150, 120, 72];

const storms: Record<Weather, Color> = {
  clear: [174, 200, 180], rain: [101, 195, 255], lightning: [212, 184, 255],
  frost: [167, 234, 251], blood_moon: [250, 87, 122], aurora: [97, 255, 178],
};

function ellipse(frame: Buffer, x: number, y: number, rx: number, ry: number, angle: number, color: Color) {
  x *= resolution;
  y *= resolution;
  rx *= resolution;
  ry *= resolution;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const edge = 1 / Math.min(rx, ry);
  const extentX = Math.hypot(rx * cos, ry * sin) + 1;
  const extentY = Math.hypot(rx * sin, ry * cos) + 1;
  for (let row = Math.max(0, Math.floor(y - extentY)); row <= Math.min(artHeight - 1, y + extentY); row++) {
    for (let col = Math.max(0, Math.floor(x - extentX)); col <= Math.min(artWidth - 1, x + extentX); col++) {
      const dx = col + 0.5 - x;
      const dy = row + 0.5 - y;
      const u = (dx * cos + dy * sin) / rx;
      const v = (dy * cos - dx * sin) / ry;
      const radius = u * u + v * v;
      // Estimate edge coverage from the ellipse gradient over one output pixel.
      if (radius > (1 + edge) ** 2) continue;
      const coverage = radius < (1 - edge) ** 2 ? 1
        : Math.max(0, Math.min(1, 0.5 + (1 - radius) / (2 * Math.hypot(u / rx, v / ry))));
      if (!coverage) continue;
      const offset = (row * artWidth + col) * 3;
      for (let channel = 0; channel < 3; channel++) {
        const shaded = color[channel]! * (1 - Math.min(1, radius) * 0.24);
        frame[offset + channel] = shaded * coverage + frame[offset + channel]! * (1 - coverage);
      }
    }
  }
}

function rule(frame: Buffer, x: number, y: number, w: number, h: number) {
  for (let row = y * resolution; row < (y + h) * resolution; row++) {
    for (let col = x * resolution; col < (x + w) * resolution; col++) frame.set(brass, (row * artWidth + col) * 3);
  }
}

function drawFrame(timeline: ReplayTimeline, index: number, elapsed: number) {
  const state = timeline.states[index]!;
  const previous = timeline.states[Math.max(0, index - 1)]!;
  const weather = timeline.cues[index - 1]?.weather ?? 'clear';
  const tint = storms[weather];
  const flash = index && weather !== 'clear' ? Math.max(0, 1 - elapsed / 7) : 0;
  const frame = Buffer.allocUnsafe(artWidth * artHeight * 3);
  for (let y = 0; y < artHeight; y++) for (let x = 0; x < artWidth; x++) {
    const halo = Math.max(0, 1 - ((x / resolution - 180) / 160) ** 2 - ((y / resolution - 265) / 155) ** 2);
    const offset = (y * artWidth + x) * 3;
    frame[offset] = 10 + 8 * halo + tint[0] * flash * 0.42;
    frame[offset + 1] = 13 + 20 * halo + tint[1] * flash * 0.42;
    frame[offset + 2] = 16 + 16 * halo + tint[2] * flash * 0.42;
  }
  rule(frame, 15, 15, 330, 1);
  rule(frame, 15, 624, 330, 1);
  rule(frame, 15, 15, 1, 610);
  rule(frame, 344, 15, 1, 610);
  rule(frame, 56, 391, 248, 1);
  rule(frame, 56, 575, 248, 1);
  ellipse(frame, 180, 366, 79, 7, 0, [37, 48, 42]);
  if (state.shattered) {
    const spread = Math.min(34, elapsed * 2);
    for (let i = 0; i < 19; i++) {
      const angle = i * 2.4;
      const radius = 18 + i * 4 + spread;
      ellipse(frame, 180 + Math.cos(angle) * radius, 271 + Math.sin(angle) * radius + spread / 2,
        4 + i % 5, 12 - i % 4, angle, [187, 94 + i * 3, 123]);
    }
    return frame;
  }
  const progress = Math.min(1, elapsed / 12);
  const depth = previous.stacks + (state.stacks - previous.stacks) * progress;
  const top = 263 - 8 * depth;
  ellipse(frame, 180, (top + 360) / 2, 6 + depth, (360 - top) / 2, 0, [95, 151, 99]);
  for (let i = 0; i < 4; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const y = 337 - 22 * i;
    const size = 27 + depth * 3;
    ellipse(frame, 180 + side * size * 0.65, y, size, 10 + depth, side * -0.47, [45, 122 + i * 10, 89]);
    ellipse(frame, 180 + side * size * 0.65, y, size * 0.8, 1.2, side * -0.47, [131, 205, 128]);
  }
  const petalLength = 33 + depth * 7;
  const petalWidth = 13 + depth * 2;
  for (let i = 0; i < 7 + Math.round(depth); i++) {
    const angle = i * 2 * Math.PI / (7 + Math.round(depth));
    const x = 180 + Math.cos(angle) * petalLength * 0.71;
    const y = top + Math.sin(angle) * petalLength * 0.71;
    ellipse(frame, x, y, petalLength, petalWidth, angle,
      [64 + tint[0] * 0.4, 112 + tint[1] * 0.35, 91 + tint[2] * 0.46]);
    ellipse(frame, x, y, petalLength * 0.83, 1.5, angle, tint);
  }
  ellipse(frame, 180, top, 18 + depth * 2, 17 + depth * 2, 0, [192, 142, 76]);
  ellipse(frame, 178, top - 2, 7 + depth, 7 + depth, 0, [249, 215, 133]);
  return frame;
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
