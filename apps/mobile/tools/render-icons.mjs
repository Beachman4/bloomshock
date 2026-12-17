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

for (const adaptive of [false, true]) {
  const surface = kit.MakeSurface(size, size);
  const canvas = surface.getCanvas();
  const paint = new kit.Paint();
  paint.setAntiAlias(true);
  if (!adaptive) {
    const glass = kit.Shader.MakeRadialGradient([493, 394], 700,
      [color(0xff286f60), color(0xff17463d), color(0xff0a2327)], [0, 0.53, 1], kit.TileMode.Clamp);
    paint.setShader(glass);
    canvas.drawRect(kit.XYWHRect(0, 0, size, size), paint);
    paint.setShader(null);
    glass.delete();

    const arch = kit.Path.MakeFromSVGString('M187 883V486C187 319 313 205 512 127C711 205 837 319 837 486V883');
    paint.setColor(color(0x32aab28d));
    paint.setStyle(kit.PaintStyle.Stroke);
    paint.setStrokeWidth(2);
    canvas.drawPath(arch, paint);
    arch.delete();
  }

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
  canvas.restore();
  const image = surface.makeImageSnapshot();
  await writeFile(new URL(adaptive ? '../assets/adaptive-icon.png' : '../assets/icon.png', import.meta.url), image.encodeToBytes());
  if (previewDir) {
    let source = image;
    let sourceSize = size;
    paint.setAlphaf(1);
    paint.setStyle(kit.PaintStyle.Fill);
    paint.setBlendMode(kit.BlendMode.SrcOver);
    for (const previewSize of [512, 256, 128, 60]) {
      const preview = kit.MakeSurface(previewSize, previewSize);
      preview.getCanvas().drawImageRectOptions(source, kit.XYWHRect(0, 0, sourceSize, sourceSize),
        kit.XYWHRect(0, 0, previewSize, previewSize), kit.FilterMode.Linear, kit.MipmapMode.None, paint);
      if (source !== image) source.delete();
      source = preview.makeImageSnapshot();
      sourceSize = previewSize;
      preview.dispose();
    }
    await writeFile(join(previewDir, adaptive ? 'adaptive-60.png' : 'icon-60.png'), source.encodeToBytes());
    source.delete();
  }
  image.delete();
  paint.delete();
  surface.dispose();
}
