import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
const require = createRequire(new URL('../../package.json', import.meta.url));
import { tsImport } from 'tsx/esm/api';
const skia = createRequire(require.resolve('@shopify/react-native-skia/package.json'));
const kit = await skia('canvaskit-wasm/bin/full/canvaskit.js')();
const { decodeArtBin, toSkiaCmds, artRecipes, composeBedRecipe } = await tsImport('../../../../../packages/art-pipeline/src/index.ts', import.meta.url);
const paths = decodeArtBin(await readFile(new URL('../../../../../packages/art-pipeline/generated/art.bin', import.meta.url)));
const recipe = id => artRecipes.find(item => item.id === id);
const color = argb => kit.Color(argb >>> 16 & 255, argb >>> 8 & 255, argb & 255, (argb >>> 24) / 255);
const blends = { normal: kit.BlendMode.SrcOver, screen: kit.BlendMode.Screen, plus: kit.BlendMode.Plus };
const caps = { butt: kit.StrokeCap.Butt, round: kit.StrokeCap.Round, square: kit.StrokeCap.Square };
const joins = { miter: kit.StrokeJoin.Miter, round: kit.StrokeJoin.Round, bevel: kit.StrokeJoin.Bevel };

async function render(name, layers) {
  const size = 160;
  const surface = kit.MakeSurface(size, size);
  const canvas = surface.getCanvas();
  canvas.scale(size, size);
  const paint = new kit.Paint();
  paint.setAntiAlias(true);
  for (const { layer, transform } of layers) {
    canvas.save();
    canvas.translate(transform.tx, transform.ty);
    canvas.scale(transform.sx, transform.sy);
    for (const op of layer.ops) {
      const path = kit.Path.MakeFromCmds(toSkiaCmds(paths[op.path]));
      const source = op.paint;
      paint.setColor(source.kind === 'solid' ? color(source.color) : kit.WHITE);
      let shader;
      if (source.kind !== 'solid') {
        const colors = source.stops.map(stop => color(stop.color));
        const offsets = source.stops.map(stop => stop.offset);
        shader = source.kind === 'linear'
          ? kit.Shader.MakeLinearGradient(source.from, source.to, colors, offsets, kit.TileMode.Clamp)
          : kit.Shader.MakeRadialGradient(source.center, source.radius, colors, offsets, kit.TileMode.Clamp);
        paint.setShader(shader);
      }
      paint.setAlphaf((source.kind === 'solid' ? (source.color >>> 24) / 255 : 1) * op.opacity);
      paint.setBlendMode(blends[op.blend]);
      paint.setStyle(op.stroke ? kit.PaintStyle.Stroke : kit.PaintStyle.Fill);
      if (op.stroke) {
        paint.setStrokeWidth(op.stroke.width);
        paint.setStrokeCap(caps[op.stroke.cap]);
        paint.setStrokeJoin(joins[op.stroke.join]);
        paint.setStrokeMiter(op.stroke.miter);
      }
      path.setFillType(op.fillRule === 'evenodd' ? kit.FillType.EvenOdd : kit.FillType.Winding);
      canvas.drawPath(path, paint);
      paint.setShader(null);
      shader?.delete();
      path.delete();
    }
    canvas.restore();
  }
  const image = surface.makeImageSnapshot();
  await writeFile(new URL(name + '.png', import.meta.url), image.encodeToBytes());
  image.delete();
  paint.delete();
  surface.dispose();
}

const specimens = ['brinewick', 'pearlstorm', 'red_maw', 'stormvein_orchid', 'ferric_lantern',
  'undertow_bell', 'night_sail', 'blackglass_thistle', 'starfruit_titan', 'copper_reed', 'mist_fern', 'canopy'];
for (const id of specimens) await render(id, composeBedRecipe(recipe(id), []));
await render('bed', ['bed_frame', 'soil_bed'].flatMap(id => recipe(id).layers.map(layer => ({
  layer, transform: { tx: 0, ty: 0, sx: 1, sy: 1 },
}))));
