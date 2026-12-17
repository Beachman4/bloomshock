import type { RaidTellKind } from '@bloomshock/art-pipeline';
import type { SkCanvas } from '@shopify/react-native-skia';
import { scenery } from './scenery';

const specimens = [
  { stem: 'M51 87C83 74 77 62 49 57S21 24 47 17Q62 11 65 19',
    leaves: [[62, 74, 1], [45, 55, -1], [39, 38, 1], [42, 24, -1]], bud: [65, 19] },
  { stem: 'M50 87C25 73 26 40 48 29C72 17 87 40 69 52C55 61 42 50 47 40C51 32 62 34 64 40',
    leaves: [[38, 74, -1], [34, 58, 1], [37, 44, -1], [76, 43, 1]], bud: [64, 40] },
  { stem: 'M48 87Q70 73 57 57Q48 45 53 31L64 16M54 51Q43 43 34 36L28 24M59 61Q73 56 77 43',
    leaves: [[54, 72, -1], [70, 54, 1], [43, 43, -1], [52, 33, 1]], bud: [64, 16] },
  { stem: 'M41 87C29 70 32 58 39 41C49 18 76 16 78 34Q80 45 70 46',
    leaves: [[36, 74, 1], [37, 57, -1], [46, 33, -1], [62, 24, 1]], bud: [70, 46] },
  { stem: 'M39 86C24 62 29 37 39 26C51 10 76 27 71 43C67 55 76 65 79 69M53 22Q54 46 47 55',
    leaves: [[33, 72, -1], [34, 50, 1], [44, 24, -1], [71, 49, 1]], bud: [79, 69] },
  { stem: 'M49 88L65 76L43 64L56 52L36 40L55 33L47 22L61 16',
    leaves: [[58, 78, 1], [45, 65, -1], [55, 52, 1], [37, 40, -1]], bud: [61, 16] },
] as const;

export function drawVine(canvas: SkCanvas, size: number, slot: number, tell: RaidTellKind, layer: 'cell' | 'plant' | 'tell') {
  canvas.save();
  canvas.scale(size / 100, size / 100);
  const cell = 'M6 97V43C6 19 25 4 50 4C75 4 94 19 94 43V97Z';
  const edge = tell === 'trap' ? '#b86960' : tell === 'decoy' ? '#82827a' : '#a88956';
  const leaf = tell === 'trap' ? '#6a7770' : tell === 'decoy' ? '#7b8274' : '#659e77';
  const glow = tell === 'trap' ? '#f47985' : tell === 'decoy' ? '#e2d7ae' : '#a3ebc2';
  const { stem, leaves, bud } = specimens[slot % specimens.length]!;
  scenery(canvas, ({ path, oval }) => {
    if (layer === 'cell') {
      path(cell, '#ffffff', 0, [4, 97, ['#243632', '#142421', '#0f1818']]);
      path(cell, edge, 1.1);
      path('M10 92V43C10 22 28 8 50 8C72 8 90 22 90 43V92Z', '#c7a66945', 0.7);
      path('M14 40Q15 25 31 16M69 15Q82 23 85 38M50 11V21M14 47V86M86 47V86', '#b1d1c34f', 0.65);
      oval(50, 58, 37, 40, tell === 'real' ? ['#61957946', '#61957912', '#61957900']
        : tell === 'trap' ? ['#b8595d43', '#b8595d0a', '#b8595d00'] : ['#8e846a28', '#8e846a0a', '#8e846a00']);
      oval(50, 88, 31, 6, ['#030706d4', '#03070655', '#03070600']);
      path('M24 85H76L83 89H17Z M17 89H83V92H17Z', '#ffffff', 0, [85, 93, ['#62553d', '#282824', '#141b1a']]);
      path('M18 89H82', edge, 0.65);
      return;
    }
    if (layer === 'plant') {
      path(stem, '#090f0c', 5);
      path(stem, leaf, 3.2);
      path(stem, '#d0d4a68a', 0.85);
      for (const [index, [x, y, dir]] of leaves.entries()) {
        const tipX = x + (slot % 3 === 1 ? 19 : 13) * dir;
        const tipY = y - (slot % 3 === 2 ? 16 : 9);
        path(`M${x} ${y}Q${x + 3 * dir} ${y - 13} ${tipX} ${tipY}Q${tipX + dir * 3} ${y + 3} ${x} ${y}Z`, leaf);
        path(`M${x} ${y}L${tipX} ${tipY}`, '#d4d1a77d', 0.7);
        if ((index + slot) % 3 === 0) oval(tipX, tipY, 3.4, 3.4, [glow, '#a2bf8420', '#a2bf8400']);
      }
      const [x, y] = bud;
      path(`M${x - 4} ${y}q4 -11 8 -2q3 5 -4 8Z`, glow);
      path(`M${x - 1} ${y + 2}l2 -5`, '#ffefd0', 0.7);
      return;
    }
    if (tell === 'trap') {
      for (const [x, y, dir] of leaves) {
        path(`M${x} ${y + 2}l${dir * -14} -8l${dir * 11} 2Z`, '#b7475c');
        path(`M${x - dir * 14} ${y - 6}l${dir * 5} 1`, '#ffc0b5', 1.2);
      }
      path('M19 65l-4 3 4 4M81 65l4 3-4 4', '#f47985', 0.9);
    } else {
      if (tell === 'real') oval(50, 48, 29, 35, ['#82bf8c30', '#82bf8c10', '#82bf8c00']);
      const lights = tell === 'real' ? [[24, 50], [75, 24], [70, 71], [24, 32]] : [[22, 40], [78, 64]];
      for (const [x, y] of lights) {
        oval(x!, y!, 6, 6, [glow, '#aebb8c32', '#aebb8c00']);
        path(tell === 'real' ? `M${x} ${y! - 3}v6m-3 -3h6` : `M${x} ${y}l2 -2m2 -1l1 -1`, glow, 0.85);
      }
      if (tell === 'decoy') path('M17 69v6m0 3v4M80 45v5m0 3v2', '#ada896', 0.8);
    }
  });
  canvas.restore();
}
