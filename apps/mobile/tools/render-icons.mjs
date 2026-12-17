import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tsImport } from 'tsx/esm/api';

const require = createRequire(import.meta.url);
const skia = createRequire(require.resolve('@shopify/react-native-skia/package.json'));
const kit = await skia('canvaskit-wasm/bin/full/canvaskit.js')();
const { decodeArtBin, toSkiaCmds, artRecipes } = await tsImport(
  '../../../packages/art-pipeline/src/index.ts', import.meta.url,
);
const paths = decodeArtBin(await readFile(new URL('../../../packages/art-pipeline/generated/art.bin', import.meta.url)));
const fruit = artRecipes.find(recipe => recipe.id === 'starfruit_titan');
await mkdir(new URL('../assets/', import.meta.url), { recursive: true });
const size = 1024;
const previewDir = process.argv[2];
if (previewDir) await mkdir(previewDir, { recursive: true });

const [left, top, width, height] = fruit.layers[0].bounds;
const center = [left + width / 2, top + height / 2];

function warmGold(argb) {
  const r = argb >>> 16 & 255;
  const g = argb >>> 8 & 255;
  const b = argb & 255;
  if (r < 95 || r < g * 1.15 || g < b * 1.05) return argb;
  return ((argb >>> 24) << 24)
    | (Math.min(255, Math.round(r * 1.13 + 7)) << 16)
    | (Math.min(255, Math.round(g * 1.16 + 9)) << 8)
    | Math.min(255, Math.round(b * 0.98 + 5));
}
const color = argb => kit.Color(argb >>> 16 & 255, argb >>> 8 & 255, argb & 255, (argb >>> 24) / 255);

const pixelBounds = (image, threshold = 8) => {
  const pixels = image.readPixels(0, 0, {
    width: size, height: size, colorType: kit.ColorType.RGBA_8888,
    alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB,
  });
  let left = size, top = size, right = 0, bottom = 0, radius = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (pixels[(y * size + x) * 4 + 3] < threshold) continue;
      left = Math.min(left, x); top = Math.min(top, y);
      right = Math.max(right, x); bottom = Math.max(bottom, y);
      radius = Math.max(radius, Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2));
    }
  }
  return { left, top, right: size - 1 - right, bottom: size - 1 - bottom, radius: Math.round(radius * 10) / 10 };
};

for (const adaptive of [false, true]) {
  const surface = kit.MakeSurface(size, size);
  const subject = kit.MakeSurface(size, size);
  const output = surface.getCanvas();
  const canvas = subject.getCanvas();
  const paint = new kit.Paint();
  paint.setAntiAlias(true);
  const panel = kit.XYWHRect(0, 0, size, size);
  function field(x, y, radius, colors, offsets, blend) {
    const shader = kit.Shader.MakeRadialGradient([x, y], radius, colors.map(color), offsets, kit.TileMode.Clamp);
    paint.setStyle(kit.PaintStyle.Fill);
    paint.setAlphaf(1);
    paint.setBlendMode(blend);
    paint.setShader(shader);
    output.drawRect(panel, paint);
    paint.setShader(null);
    shader.delete();
  }
  if (adaptive) {
    const mask = new kit.Path();
    mask.addCircle(512, 512, size * 0.329);
    output.clipPath(mask, kit.ClipOp.Intersect, true);
    mask.delete();
  } else {
    field(493, 394, 732, [0xff142027, 0xff0c111a, 0xff06080e], [0, 0.53, 1], kit.BlendMode.Src);
  }
  field(adaptive ? 470 : 454, adaptive ? 450 : 406, adaptive ? 245 : 440,
    [0x99226777, 0x63215866, 0x14114653, 0x00114653], [0, 0.44, 0.76, 1], kit.BlendMode.Plus);
  field(adaptive ? 554 : 583, adaptive ? 470 : 459, adaptive ? 224 : 346,
    [0xa6a96a2b, 0x4d8c5929, 0x00704c32], [0, 0.42, 1], kit.BlendMode.Plus);
  field(adaptive ? 530 : 540, adaptive ? 394 : 274, adaptive ? 175 : 250,
    [0x7651aa9d, 0x3243adae, 0x0043adae], [0, 0.53, 1], kit.BlendMode.Plus);
  paint.setBlendMode(kit.BlendMode.SrcOver);

  // Keep the entire silhouette inside the centered 66% adaptive mask.
  const scaleX = adaptive ? 580 : 870;
  const scaleY = adaptive ? 580 : 806;
  canvas.save();
  canvas.translate(size / 2 - center[0] * scaleX, size / 2 - center[1] * scaleY);
  canvas.scale(scaleX, scaleY);
  for (const layer of fruit.layers) {
    for (const op of layer.ops) {
      const path = kit.Path.MakeFromCmds(toSkiaCmds(paths[op.path]));
      const source = op.paint;
      const isVein = layer.id === 'layer-1-veins';
      const isRim = layer.id === 'layer-2-specular';
      const tint = isVein ? (op.opacity < 0.5 ? 0xff2ce0b8 : 0xff54f9cf)
        : isRim ? 0xff98efd2 : undefined;
      let shader;
      paint.setColor(color(source.kind === 'solid' ? (tint ?? warmGold(source.color)) : 0xffffffff));
      if (source.kind !== 'solid') {
        const colors = source.stops.map(stop => color(warmGold(stop.color)));
        const offsets = source.stops.map(stop => stop.offset);
        shader = source.kind === 'linear'
          ? kit.Shader.MakeLinearGradient(source.from, source.to, colors, offsets, kit.TileMode.Clamp)
          : kit.Shader.MakeRadialGradient(source.center, source.radius, colors, offsets, kit.TileMode.Clamp);
        paint.setShader(shader);
      }
      paint.setAlphaf((source.kind === 'solid' ? (source.color >>> 24) / 255 : 1) * op.opacity);
      const blend = { normal: kit.BlendMode.SrcOver, screen: kit.BlendMode.Screen, plus: kit.BlendMode.Plus };
      paint.setBlendMode(adaptive && (isVein || isRim) ? kit.BlendMode.SrcATop : blend[op.blend]);
      path.setFillType(op.fillRule === 'evenodd' ? kit.FillType.EvenOdd : kit.FillType.Winding);
      paint.setStyle(op.stroke ? kit.PaintStyle.Stroke : kit.PaintStyle.Fill);
      if (op.stroke) {
        paint.setStrokeWidth(op.stroke.width);
        paint.setStrokeCap({ butt: kit.StrokeCap.Butt, round: kit.StrokeCap.Round, square: kit.StrokeCap.Square }[op.stroke.cap]);
        paint.setStrokeJoin({ miter: kit.StrokeJoin.Miter, round: kit.StrokeJoin.Round, bevel: kit.StrokeJoin.Bevel }[op.stroke.join]);
        paint.setStrokeMiter(op.stroke.miter);
      }
      if (isVein && op.opacity < 0.5) {
        const bloom = kit.MaskFilter.MakeBlur(kit.BlurStyle.Normal, 0.007, true);
        paint.setMaskFilter(bloom);
        canvas.drawPath(path, paint);
        paint.setMaskFilter(null);
        bloom.delete();
      } else {
        canvas.drawPath(path, paint);
      }
      paint.setShader(null);
      shader?.delete();
      path.delete();
    }
  }
  // Rim discharges follow the crown and wing edges of the source fruit.
  paint.setStyle(kit.PaintStyle.Stroke);
  paint.setStrokeCap(kit.StrokeCap.Round);
  paint.setStrokeJoin(kit.StrokeJoin.Round);
  const rims = [
    ['M397 101Q477 111 551 157Q587 106 641 64M665 205Q747 227 811 275', 0xff75fff2],
    ['M374 115C311 152 263 217 218 296Q182 372 177 447L161 490', 0xff8cfff4],
    ['M666 451L669 477L638 509C588 618 524 692 431 747', 0xffffd17d],
    ['M654 424Q605 362 564 324Q500 326 430 337', 0xff6df9e7],
  ];
  for (const [data, ink] of rims) {
    const rim = kit.Path.MakeFromSVGString(data);
    rim.transform([0.001, 0, 0, 0, 0.001, 0, 0, 0, 1]);
    for (const [weight, opacity, blur] of [[0.022, 0.36, 0.012], [0.011, 0.56, 0.0025], [0.0038, 0.87, 0]]) {
      const filter = blur ? kit.MaskFilter.MakeBlur(kit.BlurStyle.Normal, blur, true) : null;
      paint.setColor(color(ink));
      paint.setAlphaf(opacity);
      paint.setStrokeWidth(weight);
      paint.setMaskFilter(filter);
      paint.setBlendMode(kit.BlendMode.SrcATop);
      canvas.drawPath(rim, paint);
      paint.setMaskFilter(null);
      filter?.delete();
    }
    rim.delete();
  }
  canvas.restore();
  const silhouette = subject.makeImageSnapshot();
  paint.setAlphaf(1);
  paint.setStyle(kit.PaintStyle.Fill);
  paint.setBlendMode(kit.BlendMode.SrcOver);
  output.drawImage(silhouette, 0, 0, paint);
  const subjectBounds = pixelBounds(silhouette);
  console.log(adaptive ? 'Adaptive subject' : 'Standard subject', subjectBounds);
  if (!adaptive) {
    const { left, top, right, bottom } = subjectBounds;
    assert([left, top, right, bottom].every(margin => margin / size >= 0.12 && margin / size <= 0.15));
  }
  silhouette.delete();
  subject.dispose();
  const image = surface.makeImageSnapshot();
  if (adaptive) {
    const foreground = pixelBounds(image, 1);
    assert(foreground.radius < size * 0.33);
    console.log('Adaptive foreground including halo', foreground);
  }
  const name = adaptive ? 'adaptive-icon' : 'icon';
  const bytes = image.encodeToBytes();
  await writeFile(new URL(`../assets/${name}.png`, import.meta.url), bytes);
  if (previewDir) {
    await writeFile(join(previewDir, `${name}-1024.png`), bytes);
    let thumbnail = image;
    let sourceSize = size;
    for (const previewSize of [512, 256, 128, 64, 48]) {
      const thumb = kit.MakeSurface(previewSize, previewSize);
      thumb.getCanvas().drawImageRectOptions(thumbnail, kit.XYWHRect(0, 0, sourceSize, sourceSize),
        kit.XYWHRect(0, 0, previewSize, previewSize), kit.FilterMode.Linear, kit.MipmapMode.None, paint);
      if (thumbnail !== image) thumbnail.delete();
      thumbnail = thumb.makeImageSnapshot();
      sourceSize = previewSize;
      thumb.dispose();
    }
    await writeFile(join(previewDir, `${name}-48.png`), thumbnail.encodeToBytes());
    thumbnail.delete();
  }
  image.delete();
  paint.delete();
  surface.dispose();
}
