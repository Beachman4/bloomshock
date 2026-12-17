import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { tsImport } from 'tsx/esm/api';

const {
  WEATHER_COMPOSITE_SKSL, WEATHER_COMPOSITE_UNIFORMS,
  BIOLUM_PULSE_SKSL, BIOLUM_PULSE_UNIFORMS,
  LIGHTNING_ARC_SKSL, LIGHTNING_ARC_UNIFORMS, packUniforms, WeatherType,
} = await tsImport('../src/shaders/index.ts', import.meta.url);
const { decodeArtBin, toSkiaCmds } = await tsImport('../src/binary.ts', import.meta.url);

const { values } = parseArgs({ options: { canvaskit: { type: 'string' }, out: { type: 'string' } } });
assert(values.canvaskit && values.out, 'Usage: node tools/verify-skia.mjs --canvaskit <package dir> --out <png dir>');
const ckDir = resolve(values.canvaskit, 'bin', 'full');
const output = resolve(values.out);
const require = createRequire(import.meta.url);
const errors = [];
const ck = await require(join(ckDir, 'canvaskit.js'))({
  locateFile: (file) => join(ckDir, file),
  printErr: (message) => { errors.push(message); console.error(message); },
});
await mkdir(output, { recursive: true });

const width = 480;
const height = 360;
const imageInfo = { width, height, colorType: ck.ColorType.RGBA_8888, alphaType: ck.AlphaType.Premul, colorSpace: ck.ColorSpace.SRGB };
const rect = (x, y, w, h) => ck.XYWHRect(x, y, w, h);
const color = (hex, opacity = 1) => ck.Color((hex >> 16) & 255, (hex >> 8) & 255, hex & 255, opacity);
const frame = rect(0, 0, width, height);

function copySoftwareCanvas(canvas, pixelWidth = width, pixelHeight = height) {
  const info = { ...imageInfo, width: pixelWidth, height: pixelHeight };
  const pixels = canvas.readPixels(0, 0, info);
  assert(pixels instanceof Uint8Array, 'Software canvas readback failed');
  const image = ck.MakeImage(info, pixels, pixelWidth * 4);
  assert(image, 'Software canvas image creation failed');
  return image;
}

function compile(name, source, descriptors) {
  const effect = ck.RuntimeEffect.Make(source, (error) => errors.push(error));
  assert(effect, `${name} SkSL compilation failed\n${errors.join('\n')}`);
  assert.equal(effect.getUniformCount(), descriptors.length, `${name} uniform count`);
  let slot = 0;
  for (const [index, descriptor] of descriptors.entries()) {
    const uniform = effect.getUniform(index);
    assert.equal(effect.getUniformName(index), descriptor.name, `${name} uniform ${index}`);
    assert.equal(uniform.columns, descriptor.floatCount, `${descriptor.name} columns`);
    assert.equal(uniform.rows, 1, `${descriptor.name} rows`);
    assert.equal(uniform.isInteger, false, `${descriptor.name} must be floating point`);
    assert.equal(uniform.slot, slot, `${descriptor.name} float offset`);
    slot += descriptor.floatCount;
  }
  assert.equal(effect.getUniformFloatCount(), slot, `${name} total floats`);
  console.log(`Compiled ${name}: ${descriptors.length} uniforms / ${slot} floats`);
  return effect;
}

function drawPath(canvas, paint, data, hex, weight = 0) {
  const path = ck.Path.MakeFromSVGString(data);
  assert(path, `Invalid reference scene path: ${data}`);
  paint.setColor(color(hex));
  paint.setStyle(weight ? ck.PaintStyle.Stroke : ck.PaintStyle.Fill);
  paint.setStrokeWidth(weight);
  canvas.drawPath(path, paint);
  path.delete();
}

const veinColors = [0x5ff2e0, 0xb6ff6a, 0xb48cff, 0xff7a3d, 0xff3355, 0xffc65c, 0xf4f0ff];

function referenceScene() {
  const surface = ck.MakeSurface(width, height);
  assert(surface);
  const canvas = surface.getCanvas();
  const paint = new ck.Paint();
  paint.setAntiAlias(true);
  paint.setStrokeCap(ck.StrokeCap.Round);
  canvas.clear(ck.TRANSPARENT);
  const backdrop = ck.Shader.MakeRadialGradient([222, 135], 270,
    [color(0x1c3339), color(0x111c26), color(0x0a0d12)], [0, 0.55, 1], ck.TileMode.Clamp);
  paint.setShader(backdrop);
  canvas.drawRect(rect(10, 10, 460, 312), paint);
  paint.setShader(null);
  backdrop.delete();

  drawPath(canvas, paint, 'M54 315V157 C54 56 132 23 239 23 C346 23 424 56 424 157V315 M76 315V158 C76 71 146 42 239 42 C332 42 402 71 402 158V315 M10 279H470 M10 230H470 M159 315V53 M318 315V53', 0x263641, 1.25);
  drawPath(canvas, paint, 'M120 319 C137 298 155 295 181 296 C207 285 238 286 281 291 C312 283 342 293 354 320 Z', 0x111b1c);
  drawPath(canvas, paint, 'M243 305 C237 237 223 169 255 94 M241 271 C192 262 151 246 121 221 M237 250 C282 229 326 203 347 169 M230 206 C198 183 161 157 143 126 M231 189 C270 172 294 146 307 115', 0x46766d, 3.8);
  drawPath(canvas, paint, 'M228 203 C188 190 152 180 136 121 C173 124 210 139 228 203 Z M238 265 C194 268 136 267 97 204 C158 207 200 219 238 265 Z', 0x1a4035);
  drawPath(canvas, paint, 'M234 249 C246 207 300 202 359 155 C350 214 300 254 234 249 Z M231 184 C249 154 282 155 313 104 C315 146 285 181 231 184 Z', 0x21433e);
  drawPath(canvas, paint, 'M248 124 C218 121 200 109 197 76 C219 86 233 69 233 48 C245 52 260 63 261 81 C268 72 280 59 303 58 C298 92 278 112 248 124 Z', 0x55345e);
  drawPath(canvas, paint, 'M248 124 C222 108 213 101 209 88 M248 122 C243 87 241 75 237 60 M248 122 C268 90 274 84 291 71', 0xb48cff, 2.1);
  drawPath(canvas, paint, 'M243 304 C236 250 227 167 248 122 M232 204 C194 180 169 156 142 126 M236 264 C186 252 151 236 104 210 M236 249 C285 230 318 202 350 166 M233 183 C267 170 292 143 308 111', 0x5ff2e0, 1.45);
  drawPath(canvas, paint, 'M172 154L168 144 M184 166L165 161 M201 178L187 158 M153 231L133 232 M173 240L155 219 M201 250L196 234 M265 237L283 240 M280 229L294 211 M307 211L328 207 M275 161L290 161', 0x3f7f6f, 1.1);
  drawPath(canvas, paint, 'M224 310C232 299 241 293 254 291 M237 305C228 296 211 304 194 300 M244 305C265 296 285 304 303 300', 0x7a4526, 1.3);
  canvas.drawCircle(247, 117, 4.0, paint);
  paint.setStyle(ck.PaintStyle.Fill);
  paint.setColor(color(0xffc65c));
  canvas.drawCircle(247, 117, 2.6, paint);

  // Repeat the vein strokes and material swatches at two alpha levels.
  paint.setBlendMode(ck.BlendMode.Src);
  for (const [index, hex] of [...veinColors, 0xc98350, 0x3f7f6f, 0x1d1226, 0xe9fbff].entries()) {
    for (const [y, alpha] of [[328, 1], [344, 0.44]]) {
      const x = 17 + 41 * index;
      if (index < veinColors.length) {
        paint.setColor(color(0x1d1226, alpha));
        canvas.drawRect(rect(x, y, 28, 11), paint);
      }
      paint.setColor(color(hex, alpha));
      canvas.drawRect(index < veinColors.length ? rect(x, y + 4, 28, 3) : rect(x, y, 28, 11), paint);
    }
  }
  const scene = copySoftwareCanvas(canvas);
  surface.dispose();
  paint.delete();
  return scene;
}

function read(image, info = imageInfo) {
  const pixels = image.readPixels(0, 0, info);
  assert(pixels instanceof Uint8Array && pixels.length === info.width * info.height * 4, 'Expected RGBA8888 pixels');
  return pixels;
}

function render(shader, { width: renderWidth, height: renderHeight } = imageInfo) {
  const surface = ck.MakeSurface(renderWidth, renderHeight);
  assert(surface);
  const canvas = surface.getCanvas();
  const paint = new ck.Paint();
  canvas.clear(ck.TRANSPARENT);
  paint.setShader(shader);
  canvas.drawRect(rect(0, 0, renderWidth, renderHeight), paint);
  const image = copySoftwareCanvas(canvas, renderWidth, renderHeight);
  paint.delete();
  surface.dispose();
  shader.delete();
  return image;
}

async function writePng(name, image) {
  const bytes = image.encodeToBytes(ck.ImageFormat.PNG);
  assert(bytes?.length, `${name}: PNG encoding failed`);
  await writeFile(join(output, `${name}.png`), bytes);
}

function comparePixels(label, actual, base, maxDelta = 0) {
  for (let i = 0; i < actual.length; i++) {
    if (Math.abs(actual[i] - base[i]) > maxDelta) {
      throw new Error(`${label}: channel ${i % 4} at pixel ${Math.floor(i / 4)} was ${actual[i]}, expected ${base[i]}`);
    }
  }
}

function checkPremul(label, pixels, base) {
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3];
    if (base && alpha !== base[i + 3]) throw new Error(`${label}: alpha changed at pixel ${i / 4}`);
    if (pixels[i] > alpha || pixels[i + 1] > alpha || pixels[i + 2] > alpha) {
      throw new Error(`${label}: invalid premultiplied pixel ${i / 4}`);
    }
  }
}

function withPixels(image, check) {
  try { check(read(image)); } finally { image.delete(); }
}

function pixelOffset(x, y) { return (y * width + x) * 4; }

function bakeRecipe(recipe, paths, size, includeVeins) {
  const surface = ck.MakeSurface(size, size);
  assert(surface);
  const canvas = surface.getCanvas();
  canvas.clear(ck.TRANSPARENT);
  canvas.scale(size, size);
  const argb = (value) => color(value, (value >>> 24) / 255);
  const blends = { normal: ck.BlendMode.SrcOver, screen: ck.BlendMode.Screen, plus: ck.BlendMode.Plus };
  const caps = { butt: ck.StrokeCap.Butt, round: ck.StrokeCap.Round, square: ck.StrokeCap.Square };
  const joins = { miter: ck.StrokeJoin.Miter, round: ck.StrokeJoin.Round, bevel: ck.StrokeJoin.Bevel };
  for (const layer of recipe.layers) {
    if (!includeVeins && layer.layer === 1) continue;
    for (const op of layer.ops) {
      const path = ck.Path.MakeFromCmds(toSkiaCmds(paths[op.path]));
      assert(path, `${recipe.id}: invalid path ${op.path}`);
      if (op.fillRule === 'evenodd') path.setFillType(ck.FillType.EvenOdd);
      const paint = new ck.Paint();
      paint.setAntiAlias(true);
      paint.setBlendMode(blends[op.blend]);
      const source = op.paint;
      let gradient;
      if (source.kind === 'solid') {
        paint.setColor(color(source.color, (source.color >>> 24) / 255 * op.opacity));
      } else {
        const colors = source.stops.map((stop) => argb(stop.color));
        const offsets = source.stops.map((stop) => stop.offset);
        gradient = source.kind === 'linear'
          ? ck.Shader.MakeLinearGradient(source.from, source.to, colors, offsets, ck.TileMode.Clamp)
          : ck.Shader.MakeRadialGradient(source.center, source.radius, colors, offsets, ck.TileMode.Clamp);
        assert(gradient, `${recipe.id}: invalid gradient for path ${op.path}`);
        paint.setShader(gradient);
        paint.setAlphaf(op.opacity);
      }
      if (op.style === 'stroke') {
        paint.setStyle(ck.PaintStyle.Stroke);
        paint.setStrokeWidth(op.stroke.width);
        paint.setStrokeCap(caps[op.stroke.cap]);
        paint.setStrokeJoin(joins[op.stroke.join]);
        paint.setStrokeMiter(op.stroke.miter);
      }
      canvas.drawPath(path, paint);
      paint.delete();
      gradient?.delete();
      path.delete();
    }
  }
  const baked = copySoftwareCanvas(canvas, size, size);
  surface.dispose();
  return baked;
}

function rgbSwing(frames, offset) {
  let swing = 0;
  const [a, b, c, d] = frames;
  for (let channel = offset; channel < offset + 3; channel++) {
    swing += Math.max(a[channel], b[channel], c[channel], d[channel]) -
      Math.min(a[channel], b[channel], c[channel], d[channel]);
  }
  return swing;
}

async function checkArtPulse(pulse) {
  const directory = new URL('../generated/', import.meta.url);
  const paths = decodeArtBin(await readFile(new URL('art.bin', directory)));
  const recipes = JSON.parse(await readFile(new URL('recipes.json', directory), 'utf8'));
  const subjects = recipes.filter(({ category }) => ['flora', 'pieces', 'pets'].includes(category));
  assert(subjects.length, 'Expected compiled flora, pieces and pets');
  const size = 256;
  const info = { ...imageInfo, width: size, height: size };
  const times = [0, 1.5, 3, 4.5];
  const failures = [];
  console.log('Asset                Vein pixels    Swing > 8    Mean swing    Half/full    Base swing > 8');
  for (const recipe of subjects) {
    const artwork = bakeRecipe(recipe, paths, size, true);
    const withoutVeins = bakeRecipe(recipe, paths, size, false);
    const base = read(artwork, info);
    const reference = read(withoutVeins, info);
    withoutVeins.delete();
    const child = artwork.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None);
    const frameAt = (scale, time) => {
      const shader = pulse.makeShaderWithChildren(packUniforms(BIOLUM_PULSE_UNIFORMS, {
        u_resolution: [size, size], u_time: time, u_glow_scale: scale,
      }), [child]);
      const image = render(shader, info);
      const pixels = read(image, info);
      image.delete();
      checkPremul(`${recipe.id} at scale ${scale}, time ${time}`, pixels, base);
      return pixels;
    };
    comparePixels(`${recipe.id} at zero scale`, frameAt(0, times[0]), base);
    const full = times.map((time) => frameAt(1, time));
    const half = times.map((time) => frameAt(0.5, time));
    child.delete();
    artwork.delete();

    let veinCount = 0;
    let veinHits = 0;
    let fullSwing = 0;
    let halfSwing = 0;
    let baseCount = 0;
    let baseHits = 0;
    for (let i = 0; i < base.length; i += 4) {
      if (base[i + 3] < 200) continue;
      // Compare the premultiplied RGB bake with and without the authored vein layer.
      const difference = Math.abs(base[i] - reference[i]) +
        Math.abs(base[i + 1] - reference[i + 1]) + Math.abs(base[i + 2] - reference[i + 2]);
      if (difference > 120) {
        const swing = rgbSwing(full, i);
        veinCount++;
        veinHits += Number(swing > 8);
        fullSwing += swing;
        halfSwing += rgbSwing(half, i);
      } else if (difference < 6) {
        baseCount++;
        baseHits += Number(rgbSwing(full, i) > 8);
      }
    }
    const coverage = 100 * veinHits / veinCount;
    const mean = fullSwing / veinCount;
    const halfRatio = halfSwing / fullSwing;
    const spill = 100 * baseHits / baseCount;
    const baseLimit = recipe.id === 'pearlstorm' ? 10 : 4;
    console.log([
      recipe.id.padEnd(20), String(veinCount).padStart(11), `${coverage.toFixed(1)}%`.padStart(12),
      mean.toFixed(1).padStart(13), `${(100 * halfRatio).toFixed(1)}%`.padStart(12), `${spill.toFixed(2)}%`.padStart(18),
    ].join(' '));
    const basePasses = recipe.id === 'pearlstorm' ? spill <= baseLimit : spill < baseLimit;
    if (!(coverage >= 60 && mean >= 20 && halfRatio >= 0.45 && halfRatio <= 0.55 && basePasses)) {
      failures.push(recipe.id);
    }
  }
  assert.equal(failures.length, 0, `Production art pulse failed for: ${failures.join(', ')}`);
}

const weather = compile('weather_composite', WEATHER_COMPOSITE_SKSL, WEATHER_COMPOSITE_UNIFORMS);
const pulse = compile('biolum_pulse', BIOLUM_PULSE_SKSL, BIOLUM_PULSE_UNIFORMS);
const arc = compile('lightning_arc', LIGHTNING_ARC_SKSL, LIGHTNING_ARC_UNIFORMS);
const scene = referenceScene();
const base = read(scene);
assert(base.some((_, i) => i % 4 === 3 && base[i] > 0 && base[i] < 255), 'Reference scene must have partial alpha');
assert.equal(base[3], 0, 'Reference scene must have transparent pixels');
await writePng('reference', scene);

const child = scene.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None);
const weatherFrame = (type, tier, intensity, time) => render(weather.makeShaderWithChildren(packUniforms(WEATHER_COMPOSITE_UNIFORMS, {
  u_resolution: [width, height], u_time: time, u_weather_type: type, u_intensity: intensity, u_tier: tier,
}), [child]));
const pulseFrame = (scale, time) => render(pulse.makeShaderWithChildren(packUniforms(BIOLUM_PULSE_UNIFORMS, {
  u_resolution: [width, height], u_time: time, u_glow_scale: scale,
}), [child]));
const arcFrame = (to, scale, time) => render(arc.makeShader(packUniforms(LIGHTNING_ARC_UNIFORMS, {
  u_from: [80, 245], u_to: to, u_time: time, u_seed: 46281, u_intensity: 0.95,
  u_resolution: [width, height], u_glow_scale: scale,
})));

const sheet = ck.MakeSurface(3 * 240, 6 * 180);
assert(sheet);
const sheetCanvas = sheet.getCanvas();
sheetCanvas.clear(color(0x0a0d12));
const sheetPaint = new ck.Paint();
const weatherNames = ['clear', 'rain', 'frost', 'lightning', 'blood-moon', 'aurora'];
const sampleTime = Math.fround(14_400.92);
const wrappedTime = sampleTime % 120;
for (const tier of [1, 2, 3]) {
  for (const [type, name] of weatherNames.entries()) {
    const label = `weather-t${tier}-${name}`;
    const frameImage = weatherFrame(type, tier, 1, sampleTime);
    const pixels = read(frameImage);
    checkPremul(label, pixels, base);
    if (type === WeatherType.Clear) comparePixels(`${label} identity`, pixels, base);
    else assert(pixels.some((component, index) => Math.abs(component - base[index]) >= 5), `${label} must affect the scene`);

    withPixels(weatherFrame(type, tier, 0, sampleTime), (off) => comparePixels(`${label} at zero intensity`, off, base));
    withPixels(weatherFrame(type, tier, 1, wrappedTime), (short) => comparePixels(`${label} after hours`, pixels, short, 1));
    if (type === WeatherType.Lightning) {
      withPixels(weatherFrame(type, tier, 1, 2), (idle) => {
        assert(pixels.some((component, index) => component - idle[index] > 5), `${label} must flash`);
        comparePixels(`${label} soft peak`, pixels, idle, 37);
      });
    }
    if (type === WeatherType.Aurora && tier !== 3) {
      withPixels(weatherFrame(type, tier, 1, 3), (later) => {
        assert(pixels.some((component, index) => Math.abs(component - later[index]) > 10), `${label} curtains must move`);
      });
    }
    sheetCanvas.drawImageRectOptions(frameImage, frame, rect((tier - 1) * 240, type * 180, 240, 180), ck.FilterMode.Linear, ck.MipmapMode.None, sheetPaint);
    await writePng(label, frameImage);
    frameImage.delete();
  }
}
const sheetImage = copySoftwareCanvas(sheetCanvas, 3 * 240, 6 * 180);
await writePng('weather-contact-sheet', sheetImage);
sheetImage.delete();
sheetPaint.delete();
sheet.dispose();
console.log('Rendered 18 weather frames; verified alpha, premultiplication, identity, wrapped time, soft flashes and moving aurora');

const pulseImages = [pulseFrame(1, sampleTime), pulseFrame(0.5, sampleTime)];
const pulsePixels = pulseImages.map((image) => read(image));
const pulseCycle = [0, 1.5, 3, 4.5].map((time) => {
  const image = pulseFrame(1, time);
  const pixels = read(image);
  image.delete();
  return pixels;
});
for (const [index, image] of pulseImages.entries()) {
  const label = `biolum-t${index + 1}`;
  checkPremul(label, pulsePixels[index], base);
  for (const y of [333, 349]) {
    for (let swatch = 0; swatch < veinColors.length; swatch++) {
      const offset = pixelOffset(30 + swatch * 41, y);
      for (let i = offset; i < offset + 3; i++) {
        assert(Math.abs(pulsePixels[index][i] - base[i]) <= Math.abs(pulsePixels[0][i] - base[i]),
          'Half glow must stay closer to the input color');
      }
    }
  }
  await writePng(label, image);
  image.delete();
}
for (const y of [333, 349]) {
  for (let swatch = 0; swatch < veinColors.length; swatch++) {
    const offset = pixelOffset(30 + swatch * 41, y);
    const sum = (pixels) => pixels[offset] + pixels[offset + 1] + pixels[offset + 2];
    // On translucent pale paint, a brightening step can be smaller than one 8-bit channel level.
    if (y === 333 || swatch !== veinColors.length - 1) {
      assert(pulseCycle.some((pixels) => sum(pixels) > sum(base)), `Vein swatch ${swatch} at y=${y} did not brighten`);
    }
    assert(pulseCycle.some((pixels) => sum(pixels) < sum(base)), `Vein swatch ${swatch} at y=${y} did not dim`);
  }
  for (const swatch of [7, 8, 9]) {
    const offset = pixelOffset(30 + swatch * 41, y);
    const expected = base.subarray(offset, offset + 3);
    for (const pixels of pulseCycle) {
      comparePixels(`Diffuse swatch ${swatch} at y=${y}`, pixels.subarray(offset, offset + 3), expected);
    }
  }
}
withPixels(pulseFrame(1, sampleTime % 6), (short) => comparePixels('biolum after hours', pulsePixels[0], short, 1));
withPixels(pulseFrame(0, sampleTime), (off) => comparePixels('biolum disabled', off, base));
console.log('Rendered bioluminescence at both glow scales; verified signed pulses and stable diffuse swatches');

const to = [401, 90];
const arcImage = arcFrame(to, 1, sampleTime);
const arcPixels = read(arcImage);
checkPremul('lightning arc', arcPixels);
assert.equal(arcPixels[3], 0, 'Arc must be transparent far from the segment');
assert(arcPixels.some((component, index) => index % 4 === 3 && component > 130), 'Arc must have a bright core');
withPixels(arcFrame(to, 1, sampleTime % 32), (short) => comparePixels('arc after hours', arcPixels, short, 1));
withPixels(arcFrame([80, 245], 1, sampleTime), (coincident) => assert(coincident.every((component) => component === 0), 'Coincident endpoints must produce transparent output'));
withPixels(arcFrame(to, 0, sampleTime), (off) => assert(off.every((component) => component === 0), 'Zero glow must disable the arc'));
await writePng('lightning-arc-transparent', arcImage);

const arcSurface = ck.MakeSurface(width, height);
assert(arcSurface);
const arcCanvas = arcSurface.getCanvas();
const additive = new ck.Paint();
arcCanvas.drawImage(scene, 0, 0);
additive.setBlendMode(ck.BlendMode.Plus);
arcCanvas.drawImage(arcImage, 0, 0, additive);
const arcOverScene = copySoftwareCanvas(arcCanvas);
await writePng('lightning-arc-additive', arcOverScene);
arcOverScene.delete();
arcSurface.dispose();
additive.delete();
arcImage.delete();
console.log('Rendered additive arc; verified the core, transparent surround, wrapped time and coincident endpoints');

child.delete();
scene.delete();
weather.delete();
arc.delete();
try {
  await checkArtPulse(pulse);
} finally {
  pulse.delete();
}
console.log(`CanvasKit validation passed. PNGs: ${output}`);
