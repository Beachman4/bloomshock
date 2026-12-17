import type { SkCanvas } from '@shopify/react-native-skia';
import { archTransform } from './glass-mask';
import { scenery } from './scenery';
import { wingIronwork, type WingId } from './wing-ironwork';

const roofGlass = 'M52 980V610C52 359 241 211 540 54C838 211 1028 359 1028 610V980Z';
const innerEdge = 'M52 1920V610C52 359 241 211 540 54C838 211 1028 359 1028 610V1920';
const metal = {
  brass_skylight: { shade: '#1a110a', body: '#b6854a', shine: '#f6d898' },
  gilded_filigree: { shade: '#241707', body: '#d8a448', shine: '#fff0bd' },
  astral_vault: { shade: '#0b0a1e', body: '#8682c8', shine: '#eae6ff' },
} as const satisfies Record<WingId, object>;

const star = (x: number, y: number, r: number) => {
  const waist = r * 0.2;
  return `M${x} ${y - r}L${x + waist} ${y - waist}L${x + r} ${y}L${x + waist} ${y + waist}L${x} ${y + r}L${x - waist} ${y + waist}L${x - r} ${y}L${x - waist} ${y - waist}Z`;
};
const stars = [[205, 520, 20], [282, 408, 15], [352, 470, 12], [396, 330, 22], [470, 236, 14], [628, 214, 18], [706, 322, 13], [786, 300, 21],
  [842, 432, 14], [902, 560, 19], [744, 566, 12], [318, 640, 14], [164, 672, 12], [820, 690, 15], [930, 712, 11]] as const;

function onArch(canvas: SkCanvas, width: number, height: number, archScale: number, draw: Parameters<typeof scenery>[1]) {
  const { left, sx, sy } = archTransform(width, height, archScale);
  canvas.save();
  canvas.translate(left, 0);
  canvas.scale(sx, sy);
  try { scenery(canvas, draw); } finally { canvas.restore(); }
}

/** Stands behind the benches. Looks only: a wing never changes a bed, a roll or a payout. */
export function drawWing(canvas: SkCanvas, width: number, height: number, archScale: number, wing: WingId) {
  onArch(canvas, width, height, archScale, ({ path, oval }) => {
    const { shade, body, shine } = metal[wing];
    if (wing === 'brass_skylight') {
      path(roofGlass, '#fff', 0, [54, 980, ['#ffd98f52', '#f5ae4f26', '#f5ae4f00']]);
      path('M452 560L250 1500H520L528 580ZM552 580L560 1500H830L628 560Z', '#fff', 0, [560, 1500, ['#ffe3a640', '#ffe3a600']]);
      oval(540, 430, 250, 250, ['#ffe7b070', '#ffc66a24', '#ffc66a00']);
    } else if (wing === 'gilded_filigree') {
      path(roofGlass, '#fff', 0, [54, 980, ['#d9a44830', '#7c8a5a1c', '#7c8a5a00']]);
      oval(540, 330, 210, 210, ['#ffe2964a', '#ffd06a18', '#ffd06a00']);
    } else {
      path(roofGlass, '#fff', 0, [54, 980, ['#231d5cf0', '#2a2468b8', '#1b275200']]);
      oval(380, 420, 330, 210, ['#7a5fd04a', '#4f8fd01c', '#4f8fd000']);
      oval(760, 520, 260, 180, ['#3fb6b836', '#3fb6b800']);
      path('M205 520L282 408L352 470L396 330L470 236M628 214L706 322L786 300L842 432L902 560M842 432L744 566M318 640L352 470', '#b9b4f07a', 3);
    }
    for (const [data, weight] of wingIronwork[wing]) {
      path(data, shade, weight + 7);
      path(data, body, weight);
      path(data, shine, Math.max(1.5, weight * 0.26));
    }
    if (wing === 'astral_vault') {
      for (const [x, y, r] of stars) {
        oval(x, y, r * 2.2, r * 2.2, ['#cfc8ff70', '#cfc8ff00']);
        path(star(x, y, r), '#fbf8ff');
      }
      path('M560 292A72 72 0 1 0 606 408A58 58 0 1 1 560 292Z', '#fff', 0, [290, 424, ['#fffdf2', '#c9b8f2']]);
    } else if (wing === 'gilded_filigree') {
      const leaf = 'M0 0C18-34 54-44 84-30C64-2 34 14 0 0Z';
      for (const [x, y, turn] of [[112, 520, -52], [206, 372, -28], [334, 262, -14], [86, 900, -70], [86, 1160, -70]] as const) {
        for (const side of [1, -1]) {
          canvas.save();
          canvas.translate(side === 1 ? x : 1080 - x, y);
          canvas.scale(side, 1);
          canvas.rotate(turn, 0, 0);
          path(leaf, shade, 8);
          path(leaf, '#fff', 0, [-40, 10, ['#f7d88c', '#a9742c']]);
          path('M4-2Q40-22 76-28', shine, 2);
          canvas.restore();
        }
      }
      path('M540 262C582 306 582 352 540 400C498 352 498 306 540 262Z', '#fff', 0, [262, 400, ['#a8e0c4', '#2f7a64', '#123a33']]);
      path('M540 276C558 304 560 330 552 352', '#e9fff4a8', 4);
    } else {
      path('M540 372a58 58 0 1 0 0.1 0Z', '#fff', 0, [372, 488, ['#6b4a2acc', '#2a1c12cc']]);
      path('M540 380L556 414L592 430L556 446L540 480L524 446L488 430L524 414Z', '#fff', 0, [380, 480, ['#fff4d0', '#f0b45a', '#a8642a']]);
    }
  });
}

/** Runs over the arch, so the frame itself carries the wing's metal. */
export function drawWingTrim(canvas: SkCanvas, width: number, height: number, archScale: number, wing: WingId) {
  onArch(canvas, width, height, archScale, ({ path }) => {
    const { shade, body, shine } = metal[wing];
    path(innerEdge, shade, 20);
    path(innerEdge, body, 12);
    path(innerEdge, shine, 3);
  });
}
