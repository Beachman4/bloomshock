import type { SkCanvas } from '@shopify/react-native-skia';
import { archTransform } from './glass-mask';
import { scenery } from './scenery';
import type { BoardScene } from './scene';
import { noise } from './storm-geometry';

function fern(seed: number) {
  const lean = (noise(seed + 91) - 0.5) * 27;
  let crystal = `M-1.8 0Q${lean * 0.38 - 1} 54 ${lean} 100Q${lean * 0.38 + 1} 52 1.8 0Z`;
  for (let i = 1; i <= 7; i++) {
    const y = i * 11.2 + noise(seed + i) * 7;
    const x = lean * (y / 100) ** 1.5;
    for (const side of [-1, 1]) {
      const spread = side * (26 - i * 2.5) * (0.53 + noise(seed + i * 3 + side) * 0.64);
      const tip = y + Math.abs(spread) * 0.9;
      crystal += `M${x} ${y}Q${x + spread * 0.70} ${y + 3} ${x + spread} ${tip}` +
        `Q${x + spread * 0.50} ${y + 6} ${x} ${y + 1.45}Z`;
      for (const fraction of [0.31, 0.58, 0.79]) {
        const xx = x + spread * fraction;
        const yy = y + (tip - y) * fraction ** 1.45;
        crystal += `M${xx} ${yy}q${spread * 0.17} -0.8 ${spread * 0.29} -4.7q${-spread * 0.10} 4 ${-spread * 0.29} 5.8Z`;
      }
    }
  }
  return crystal;
}

function frostGrain(seed: number) {
  let dots = '';
  for (let i = 0; i < 78; i++) {
    const y = 82 * noise(seed + i * 13) ** 2;
    const x = (noise(seed + i * 17) - 0.5) * (49 - y * 0.29);
    const r = 0.74 + noise(seed + i * 11) * 1.58;
    dots += `M${x - r} ${y}q${r} ${-r * 1.55} ${r * 2} 0q${-r} ${r * 1.55} ${-r * 2} 0Z`;
  }
  return dots;
}

export function drawFrostRime(canvas: SkCanvas, layout: BoardScene, width: number, height: number) {
  const { sx, sy, left } = archTransform(width, height, layout.archScale);
  const base = Math.min(width * 0.18, height * 0.24);
  scenery(canvas, ({ oval, path }) => {
    const grow = (x: number, y: number, length: number, angle: number, seed: number, onGlass: boolean) => {
      canvas.save();
      canvas.translate(x, y);
      canvas.rotate(angle, 0, 0);
      canvas.scale(length / 100, length / 100);
      oval(0, 6, 35, 55, onGlass ? ['#bedee664', '#a4c7d829', '#a4c7d800'] : ['#c5e7f547', '#a4c7d817', '#a4c7d800']);
      const branches = fern(seed);
      path(branches, '#fff', 0, [0, 92, ['#dcf1f1dc', '#bce5eb8a', '#bce5eb24', '#bce5eb00']], 1.1);
      path(frostGrain(seed), '#fff', 0, [0, 82, ['#e4f4f2a1', '#bce5eb4c', '#bce5eb00']], 0.82);
      canvas.restore();
    };
    const end = layout.benches.at(-1)?.lip ?? height * 0.86;
    for (const side of [-1, 1]) {
      const x = left + sx * (side < 0 ? 56 : 1024);
      for (let i = 0; i < 9; i++) {
        const seed = i * 7 + side;
        const y = height * 0.35 + (end - height * 0.35) * ((i + noise(seed) * 0.8) / 9);
        // Wide grids crop the posts, so the first visible crystal starts at the viewport's glass edge.
        grow(Math.max(0, Math.min(width, x)) + side * noise(seed + 8) * base * 0.14, y,
          base * (0.29 + noise(seed + 17) * 0.59), side * (51 + noise(seed + 31) * 66), seed, true);
      }
      grow(left + sx * (side < 0 ? 197 : 883), sy * 296, base * 0.72, side * 31, side + 53, true);
      grow(left + sx * (side < 0 ? 363 : 717), sy * 165, base * 0.47, side * 18, side + 68, true);
    }
    for (const bench of layout.benches) {
      for (const cell of bench.cells) {
        const { x, y, width: s } = layout.trays[cell]!;
        const side = cell % 2 ? 1 : -1;
        grow(x + s * (side > 0 ? 0.77 : 0.22), y + s * 0.70,
          s * (0.19 + noise(cell + 11) * 0.15), side * 32 + 180, cell + 149, false);
      }
    }
  });
}
