import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { register } from 'tsx/cjs/api';

const require = createRequire(import.meta.url);
const skiaRoot = dirname(require.resolve('@shopify/react-native-skia/package.json'));
const skiaRequire = createRequire(join(skiaRoot, 'package.json'));
const kit = await skiaRequire('canvaskit-wasm/bin/full/canvaskit.js')();
const skiaModule = name => require(join(skiaRoot, 'lib/commonjs/skia', name));
const { JsiSkApi } = skiaModule('web/JsiSkia.js');
const { JsiSkCanvas } = skiaModule('web/JsiSkCanvas.js');
const skia = { ...skiaModule('types/index.js'), Skia: JsiSkApi(kit) };
const stop = register();
const originalLoad = Module._load;
Module._load = function (name, parent, ...args) {
  if (name === '@shopify/react-native-skia') return skia;
  if (name === '../theme' && parent?.filename.endsWith('architecture.ts')) return { colors: { brass: '#D4A459' } };
  if (name === '../platform/art' && parent?.filename.endsWith('artwork.ts')) return {};
  return originalLoad.call(this, name, parent, ...args);
};
const renderer = name => require('../src/renderer/' + name + '.ts');
const architecture = renderer('architecture');
const artwork = renderer('artwork');
const scene = renderer('scene');
const glass = renderer('glass-mask');
const rime = renderer('frost-rime');
const storm = renderer('storm-geometry');
const feedback = renderer('resolve-feedback');
const appraisal = renderer('appraisal-layout');
const breakages = renderer('breakage');
const { decodeArtBin } = require('@bloomshock/art-pipeline');
const { planStrike, applyStrike } = require('@bloomshock/engine');
Module._load = originalLoad;
stop();

const dir = process.argv[2] ?? 'dist/mobile-verification/v3/renderer-preview';
await mkdir(dir, { recursive: true });
const paths = decodeArtBin(await readFile(new URL('../../../packages/art-pipeline/generated/art.bin', import.meta.url)));
const fontRoot = dirname(require.resolve('@expo-google-fonts/barlow-semi-condensed/package.json'));
const typeface = kit.Typeface.MakeFreeTypeFaceFromData(await readFile(join(fontRoot, '600SemiBold/BarlowSemiCondensed_600SemiBold.ttf')));

function color(hex) {
  const rgba = hex.replace('#', '');
  return kit.Color(...[0, 2, 4].map(index => parseInt(rgba.slice(index, index + 2), 16)),
    rgba.length === 8 ? parseInt(rgba.slice(6), 16) / 255 : 1);
}
function ink(hex, amount = 1, stroke = 0, blur = 0) {
  const paint = new kit.Paint();
  paint.setAntiAlias(true);
  const value = color(hex);
  value[3] *= amount;
  paint.setColor(value);
  if (stroke) {
    paint.setStyle(kit.PaintStyle.Stroke);
    paint.setStrokeWidth(stroke);
    paint.setStrokeCap(kit.StrokeCap.Round);
  }
  if (blur) {
    const filter = kit.MaskFilter.MakeBlur(kit.BlurStyle.Normal, blur, true);
    paint.setMaskFilter(filter);
    filter.delete();
  }
  return paint;
}
function drawPath(canvas, svg, hex, opacity, stroke, blur) {
  const path = kit.Path.MakeFromSVGString(svg);
  const paint = ink(hex, opacity, stroke, blur);
  paint.setBlendMode(kit.BlendMode.Plus);
  if (path) canvas.drawPath(path, paint);
  path?.delete();
  paint.delete();
}
function weatherFrame(canvas, layout, width, height, weather, wind, time) {
  if (weather === 'frost') rime.drawFrostRime(new JsiSkCanvas(kit, canvas), layout, width, height);
  if (weather === 'aurora') {
    for (const [color, stroke, shift, blur] of storm.auroraInk) {
      canvas.save();
      canvas.translate(0, shift + Math.sin(time * 0.9) * height * 0.045);
      drawPath(canvas, storm.auroraRibbon(width, height), color, 1, stroke, blur);
      canvas.restore();
    }
    return;
  }
  const rain = weather === 'rain';
  const color = rain ? '#8bd0ef' : weather === 'frost' ? '#d3ebff' : '#ff8473';
  for (const near of rain ? [false, true] : [false]) {
    const travel = storm.particleTravel(weather, wind, near);
    const offset = (distance, span) => (distance % span + span) % span;
    canvas.save();
    canvas.translate(offset(time * travel.x, width), offset(time * travel.y, height));
    drawPath(canvas, storm.weatherParticles(weather, wind, width, height, near),
      color, rain ? (near ? 0.65 : 0.33) : 0.42);
    canvas.restore();
  }
  if (rain) drawPath(canvas, storm.tabletopSplashes(layout, Math.floor(time * 30) % 15 / 30), '#cae9f9', 0.52, 0.85);
}
function pill(canvas, bounds, label, fontSize, face, rim, text, radius) {
  const { left, top, width, height } = bounds;
  const rounded = kit.RRectXY(kit.XYWHRect(left, top, width, height), radius, radius);
  const background = ink(face);
  const outline = ink(rim, 1, 1);
  const fill = ink(text);
  const font = new kit.Font(typeface, fontSize);
  const appraisal = label.startsWith('✦ ');
  const value = appraisal ? label.slice(2) : label;
  const glyphs = font.getGlyphIDs(value);
  const span = font.getGlyphWidths(glyphs).reduce((sum, x) => sum + x, 0);
  const centerY = top + height / 2;
  const glyphWidth = appraisal ? fontSize * 0.73 : 0;
  const start = left + (width - span - glyphWidth) / 2;
  canvas.drawRRect(rounded, background);
  canvas.drawRRect(rounded, outline);
  if (appraisal) {
    const x = start + fontSize * 0.26;
    const size = fontSize * 0.29;
    const spark = kit.Path.MakeFromSVGString(`M${x} ${centerY - size}q0 ${size} ${size} ${size}q-${size} 0 -${size} ${size}` +
      `q0 -${size} -${size} -${size}q${size} 0 ${size} -${size}Z`);
    canvas.drawPath(spark, fill);
    spark.delete();
  }
  canvas.drawText(value, start + glyphWidth, centerY + fontSize * 0.34, fill, font);
  for (const obj of [background, outline, fill, font]) obj.delete();
}
function drawResolve(canvas, layout, width, height, reducedMotion) {
  const plant = { id: 'preview', rarity: 'common', baseValue: 120, weightGrams: 1000, strikes: ['rain'],
    checksUsed: 1, goodReactions: 0, glassShell: false, releasedTransfers: 0, overloadUsed: false };
  const plan = planStrike(plant, 'lightning', 0);
  const basicPlan = planStrike(plant, 'blood_moon', 0);
  const resolution = (cell, strikePlan) => ({ kind: 'resolution', candidate: { cell, plan: strikePlan },
    result: applyStrike(plant, strikePlan, { nowMs: 0, fixedWeight: true, failed: false }) });
  const cells = layout.columns === 2 ? [0] : [1, 6, 10];
  const events = cells.map((cell, index) => resolution(cell, index % 2 ? basicPlan : plan));
  const pops = cells.map(cell => {
    const plant = layout.cells[cell];
    return appraisal.appraisalPopLayout('✦ 125,235', { x: plant.heart.x, y: plant.crownTop },
      width, height, layout.columns === 4 ? layout.trays[cell] : undefined);
  });
  const marks = feedback.resolveMarks({ atMs: 0, events }, layout, []);
  const stamps = feedback.stampPositions(marks, layout, width, height, pops);
  assert.equal(stamps.length, cells.length);
  for (const stamp of stamps) {
    const colors = stamp.reaction ? feedback.stampInk.reaction : feedback.stampInk.strike;
    const time = 0.39;
    if (!reducedMotion) for (const p of feedback.burstParticles(stamp.cell)) {
      const pose = feedback.burstPose(stamp.x, stamp.y, p, time, width, height);
      const paint = ink(p.glint ? colors.glint : colors.particle, (1 - time) ** 1.18);
      canvas.save();
      canvas.translate(pose.x, pose.y);
      canvas.rotate(pose.angle * 180 / Math.PI, 0, 0);
      if (stamp.reaction && !p.glint) {
        const s = p.size;
        const petal = kit.Path.MakeFromSVGString(`M${-s} ${s}Q${-s} ${-s * 1.6} ${s} ${-s}Q${s * 1.6} ${s} ${-s} ${s}Z`);
        canvas.drawPath(petal, paint);
        petal.delete();
      } else {
        canvas.drawOval(kit.XYWHRect(-p.size, -p.size * 0.58, p.size * 2, p.size * 1.16), paint);
      }
      canvas.restore();
      paint.delete();
    }
    pill(canvas, stamp, `×${stamp.multiplier}`, Math.min(14, stamp.width * 0.32, stamp.height * 0.72),
      colors.face, colors.rim, colors.text, 5);
  }
  for (const p of pops) pill(canvas, p, p.text, p.fontSize, '#100e0aeb', '#d4a459', '#e5bc74', 12);
}

const plant = (cellId, speciesId, reactions) => ({ id: String(cellId), cellId, rarity: 'common', speciesId, reactions });
const dailyPlants = [plant(1, 'pearlstorm', ['glasswort']), plant(6, 'red_maw'),
  plant(8, 'ferric_lantern'), plant(10, 'stormvein_orchid', ['conducted'])];
const closePlants = [plant(0, 'starfruit_titan', ['conducted']), plant(1, 'brinewick')];
const scenes = [
  { name: 'rain-short-3x4', size: '3x4', width: 336, height: 198, weather: 'rain', unlocked: [0, 1, 3, 4, 5], plants: [plant(4, 'brinewick')] },
  { name: 'rain-tall-ftue-2x2', size: '2x2', width: 360, height: 624, weather: 'rain', unlocked: [0, 1], plants: closePlants },
  { name: 'rain-daily-3x4', size: '3x4', width: 385, height: 464, weather: 'rain', plants: dailyPlants },
  { name: 'frost-short-3x4', size: '3x4', width: 336, height: 238, weather: 'frost' },
  { name: 'frost-tall-4x4', size: '4x4', width: 390, height: 520, weather: 'frost', plants: dailyPlants },
  { name: 'aurora-ftue-2x2', size: '2x2', width: 360, height: 590, weather: 'aurora', plants: [plant(0, 'pearlstorm'), plant(3, 'brinewick')] },
  { name: 'blood-moon-3x4', size: '3x4', width: 385, height: 464, weather: 'blood_moon', plants: dailyPlants },
  { name: 'resolve-stamps-3x4', size: '3x4', width: 385, height: 464, plants: dailyPlants, resolve: true },
  { name: 'resolve-ftue-reduced-motion', size: '2x2', width: 360, height: 590, unlocked: [0, 1], plants: closePlants, resolve: true, reducedMotion: true },
  { name: 'locked-beds-3x4', size: '3x4', width: 390, height: 493, unlocked: [0, 1, 2, 4, 5, 6, 7, 8, 9], plants: dailyPlants.slice(0, 3) },
  { name: 'breakage-ftue-250kg', size: '2x2', width: 360, height: 590, unlocked: [0, 1], weather: 'rain',
    plants: [{ ...closePlants[0], weightBucket: 'kg250' }, closePlants[1]], breakage: [{ cell: 0, bucket: 'kg250', mended: false }] },
  { name: 'breakage-ftue-open', size: '2x2', width: 360, height: 590, unlocked: [0, 1], breakage: [{ cell: 0, bucket: 'kg250', mended: false }] },
  { name: 'breakage-ftue-gold', size: '2x2', width: 360, height: 590, unlocked: [0, 1], breakage: [{ cell: 0, bucket: 'kg250', mended: true }] },
  { name: 'breakage-bands-3x4', size: '3x4', width: 385, height: 464,
    plants: [{ ...plant(8, 'ferric_lantern'), weightBucket: 'kg10' }, { ...plant(5, 'pearlstorm'), weightBucket: 'kg250' }],
    breakage: [{ cell: 8, bucket: 'kg10', mended: false }, { cell: 9, bucket: 'kg50', mended: false }, { cell: 10, bucket: 'kg50', mended: true },
      { cell: 5, bucket: 'kg250', mended: false }, { cell: 2, bucket: 'kg250', mended: true }] },
  { name: 'breakage-bands-4x4', size: '4x4', width: 390, height: 520,
    plants: [plant(1, 'pearlstorm'), plant(2, 'red_maw')],
    breakage: [{ cell: 13, bucket: 'kg50', mended: false }, { cell: 9, bucket: 'kg250', mended: false },
      { cell: 6, bucket: 'kg250', mended: true }] },
];

for (const { name, size, width, height, weather, unlocked, plants = [], resolve, reducedMotion, breakage } of scenes) {
  const surface = kit.MakeSurface(width * 2, height * 2);
  const native = surface.getCanvas();
  native.scale(2, 2);
  const canvas = new JsiSkCanvas(kit, native);
  const sources = scene.spriteSources(plants);
  const layout = scene.boardScene(size, width, height, plants, sources, unlocked, breakage);
  architecture.drawArchitecture(canvas, width, height, layout, paths);
  for (const plant of [...layout.occupants].reverse()) {
    const box = plant.spriteRect;
    canvas.save();
    canvas.translate(box.x, box.y);
    canvas.scale(box.width, box.height);
    artwork.drawSpecimen(canvas, sources.find(source => source.id === plant.id), paths);
    canvas.restore();
  }
  if (weather) {
    const clip = glass.glassWeatherMask(layout, width, height, paths);
    assert(clip.contains(width / 2, height * 0.22), name + ' lost its glass opening');
    assert(!clip.contains(width / 2, height * 0.032), name + ' includes the keystone');
    assert(!clip.contains(width / 2, layout.benches.at(-1).lip + 1), name + ' includes the floor');
    if (size === '2x2') assert(!clip.contains(width * 0.03, height * 0.4), name + ' includes the pillar');
    canvas.save();
    canvas.clipPath(clip, skia.ClipOp.Intersect, false);
    weatherFrame(native, layout, width, height, weather, 'W', 0.59);
    canvas.restore();
    clip.dispose();
  }
  const column = breakage && breakages.roofRain(breakage, layout, width, height);
  if (column) {
    const open = kit.Path.MakeFromSVGString(column);
    native.save();
    native.clipPath(open, kit.ClipOp.Intersect, true);
    weatherFrame(native, layout, width, height, 'rain', 'W', 0.59);
    native.restore();
    open.delete();
  }
  if (resolve) drawResolve(native, layout, width, height, reducedMotion);
  const image = surface.makeImageSnapshot();
  await writeFile(join(dir, name + '.png'), image.encodeToBytes());
  image.delete();
  surface.dispose();
  console.log('Rendered ' + name);
}
typeface.delete();
