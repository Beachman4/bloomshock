import { BlurStyle, PaintStyle, Skia, TileMode, type SkCanvas } from '@shopify/react-native-skia';
import { tierMounts, type BoardScene } from './scene';

export function scenery(canvas: SkCanvas, draw: (ink: ReturnType<typeof painter>) => void) {
  const ink = painter(canvas);
  try { draw(ink); } finally { ink.dispose(); }
}

function painter(canvas: SkCanvas) {
  const paint = Skia.Paint();
  const setup = (color: string, stroke = 0) => {
    paint.reset();
    paint.setAntiAlias(true);
    paint.setColor(Skia.Color(color));
    if (stroke) {
      paint.setStyle(PaintStyle.Stroke);
      paint.setStrokeWidth(stroke);
    }
  };
  const path = (data: string, color: string, stroke = 0, gradient?: readonly [number, number, string[]], blur = 0) => {
    const shape = Skia.Path.MakeFromSVGString(data);
    if (!shape) return;
    setup(color, stroke);
    if (gradient) {
      const [top, bottom, colors] = gradient;
      const shader = Skia.Shader.MakeLinearGradient(Skia.Point(0, top), Skia.Point(0, bottom),
        colors.map(value => Skia.Color(value)), null, TileMode.Clamp);
      paint.setShader(shader);
      shader.dispose();
    }
    if (blur) {
      const filter = Skia.MaskFilter.MakeBlur(BlurStyle.Normal, blur, true);
      paint.setMaskFilter(filter);
      // Skia 2.2.12 exposes disposal on web, but the native mask-filter host
      // object releases its reference when collected. The paint retains its own.
      filter.dispose?.();
    }
    canvas.drawPath(shape, paint);
    shape.dispose();
  };
  return {
    path,
    oval(x: number, y: number, rx: number, ry: number, colors: string[]) {
      setup('#ffffff');
      const shader = Skia.Shader.MakeRadialGradient(Skia.Point(0, 0), 1,
        colors.map(value => Skia.Color(value)), null, TileMode.Clamp);
      paint.setShader(shader);
      shader.dispose();
      canvas.save();
      canvas.translate(x, y);
      canvas.scale(rx, ry);
      canvas.drawRect(Skia.XYWHRect(-1, -1, 2, 2), paint);
      canvas.restore();
    },
    dispose: () => paint.dispose(),
  };
}

export function drawIvy(canvas: SkCanvas, x: number, y: number, length: number, direction: number) {
  canvas.save();
  canvas.translate(x, y);
  canvas.scale(direction * length / 100, length / 100);
  try {
    scenery(canvas, ({ path }) => {
      path('M0 0C-14 27 24 38 14 64S19 92 28 100', '#71805b', 1.6);
      for (const [lx, ly, sign] of [[0, 12, 1], [3, 25, -1], [13, 36, 1], [17, 48, -1],
        [15, 61, 1], [13, 73, -1], [19, 89, 1]] as const) {
        const tip = lx + sign * (ly < 55 ? 24 : 16);
        path(`M${lx} ${ly}Q${lx + sign * 11} ${ly - 12} ${tip} ${ly + 7}Q${lx + sign * 7} ${ly + 12} ${lx} ${ly}Z`,
          '#fff', 0, [ly - 6, ly + 10, ['#526849', '#21392e']]);
        path(`M${lx} ${ly}L${tip} ${ly + 7}`, '#8d9a635e', 0.9);
      }
    });
  } finally { canvas.restore(); }
}

export function drawTierSupports(canvas: SkCanvas, benches: BoardScene['benches']) {
  scenery(canvas, ({ oval, path }) => {
    for (const { x, y, bottom, foot, gauge, lip, rail, bracket, shoe } of tierMounts(benches)) {
      oval(foot, bottom, gauge * 2.8, gauge * 0.72, ['#000000ca', '#00000000']);
      path(rail, '#fff', 0, [y, bottom, ['#b2834e', '#72624c', '#504437', '#a17b51']]);
      path(`M${x - gauge * 0.48} ${y + 1}L${foot - gauge * 0.22} ${bottom - 1}`, '#dbb17d9e', 0.8);
      path(bracket, '#fff', 0, [lip, lip + gauge * 4.3, ['#ca9861', '#594333', '#252524']]);
      path(shoe, '#a58355');
    }
  });
}

export function drawClosedBed(canvas: SkCanvas, x: number, y: number, width: number, height: number) {
  canvas.save();
  canvas.translate(x, y);
  canvas.scale(width / 100, height / 100);
  try {
    scenery(canvas, ({ path }) => {
      const gasket = 'M19 32Q20 29 25 28L76 24Q80 24 82 28L91 60Q93 64 89 67L83 71Q81 73 76 73L19 77Q15 77 12 73L8 67Q6 64 8 60Z';
      const lid = 'M18 30Q20 26 25 25L75 21Q80 21 81 25L90 57Q92 62 88 64L82 68Q80 70 76 70L19 74Q16 74 13 70L9 64Q8 62 10 57Z';
      path(gasket, '#07110f');
      path(lid, '#fff', 0, [21, 74, ['#506d65', '#213b38', '#102520', '#0a1414']]);
      path(lid, '#879584', 0.9);
      path('M13 56L22 31L77 26L80 34L18 49ZM16 64L84 43L87 52L19 69Z', '#b5d7bb17');
      path('M22 31L75 27Q77 27 78 30L86 58L79 65L20 70L13 62Z', '#749d876d', 0.7);
      path('M19 73L77 69Q82 69 87 65M25 26L75 22M12 60L19 36', '#d0cba8a0', 1.2);
      path('M41 65L58 64L57 78L42 79Z', '#0d1515');
      path('M44 63L55 62Q57 62 57 65L56 74Q56 76 54 76L45 77Q43 77 43 75L42 66Q42 64 44 63Z',
        '#fff', 0, [62, 77, ['#ddbd7b', '#a06e41', '#6e472d']]);
      path('M45 64L54 63M45 76L54 75', '#ead196a0', 0.8);
      path('M49.7 66.2a1.6 1.6 0 1 0 1.1 2.8l1 3.5-3.3 0.2 0.7-3.6a1.6 1.6 0 0 0 0.5-2.9Z', '#212120');
    });
  } finally { canvas.restore(); }
}

export function drawShelf(canvas: SkCanvas, left: number, right: number, lip: number, floor: number) {
  const width = right - left;
  const y = lip + (floor - lip) * 0.68;
  const scale = Math.min(width / 220, (y - lip) / 60);
  canvas.save();
  canvas.translate(left, y);
  canvas.scale(width / 220, scale);
  try {
    scenery(canvas, ({ oval, path }) => {
      path('M0 0L14-11H206L220 0V8H0Z', '#fff', 0, [-11, 8, ['#58574b', '#696554', '#303731']]);
      path('M1 0H219', '#a38558', 1);
      for (const [x, size] of [[37, 15], [63, 11]] as const) {
        oval(x, -2, size * 1.4, 4, ['#090e0dce', '#090e0d00']);
        path(`M${x - size} ${-size * 1.3}h${size * 2}l${-size * 0.33} ${size * 1.2}h${-size * 1.34}Z`,
          '#fff', 0, [-size * 1.3, 0, ['#bd815a', '#694032']]);
        path(`M${x - size - 1} ${-size * 1.45}h${size * 2 + 2}v4h${-size * 2 - 2}Z`, '#a66548');
        path(`M${x - size + 1} ${-size * 1.46}h${size * 2 - 2}`, '#dfa67a', 1);
      }
      oval(112, -2, 30, 5, ['#090e0de0', '#090e0d00']);
      path('M102-24C99-38 125-42 128-24M125-14L144-30L148-26L128-7M103-18C82-32 79-8 100-9',
        '#9d814c', 3);
      path('M98-26H129L126-6Q113 1 100-6Z', '#fff', 0, [-26, -3, ['#a29262', '#4f5541', '#353c31']]);
      for (const [x, s] of [[166, 14], [190, 10]] as const) {
        oval(x, -2, s * 1.3, 4, ['#090e0dd0', '#090e0d00']);
        const glass = `M${x - s} -4Q${x - s} ${-s * 2.4} ${x} ${-s * 2.4}T${x + s} -4Z`;
        path(glass, '#7ab1b41c');
        path(glass, '#a3c6bd86', 1.1);
        path(`M${x - s * 0.56} -8q0 ${-s * 1.2} ${s * 0.48} ${-s * 1.55}M${x - 2} ${-s * 2.55}h4`, '#d0e6cdad', 1.2);
      }
    });
  } finally { canvas.restore(); }
  drawIvy(canvas, left + width * 0.18, y - 13 * scale, 34 * scale, -1);
}
