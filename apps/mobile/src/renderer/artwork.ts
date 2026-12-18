import { useEffect, useState } from 'react';
﻿import {
  BlendMode, ClipOp, FillType, PaintStyle, PathVerb, Skia, StrokeCap, StrokeJoin, TileMode,
  type PathCommand, type SkCanvas, type SkPaint, type SkPath, type SkPicture,
} from '@shopify/react-native-skia';
import { composeBedRecipe, geneRecipe, type ArtRecipe, type DrawOp, type PathDescriptor, type RecipeLayer } from '@bloomshock/art-pipeline';
import { loadArtPaths } from '../platform/art';
import { bucketGirth } from './breakage';
import { artRecipe, speciesArtId } from './species';
import type { SpriteSource } from './scene';

const blends = { normal: BlendMode.SrcOver, screen: BlendMode.Screen, plus: BlendMode.Plus };
const caps = { butt: StrokeCap.Butt, round: StrokeCap.Round, square: StrokeCap.Square };
const joins = { miter: StrokeJoin.Miter, round: StrokeJoin.Round, bevel: StrokeJoin.Bevel };
const paths = new Map<number, SkPath>();
const layers = new Map<RecipeLayer, SkPicture>();

function color(argb: number, alpha = 1) {
  return Float32Array.of((argb >>> 16 & 255) / 255, (argb >>> 8 & 255) / 255, (argb & 255) / 255, (argb >>> 24) / 255 * alpha);
}

export function pathCommands({ verbs, coords }: PathDescriptor): PathCommand[] {
  let i = 0;
  return Array.from(verbs, verb => {
    switch (verb) {
      case PathVerb.Move: return [PathVerb.Move, coords[i++]!, coords[i++]!];
      case PathVerb.Line: return [PathVerb.Line, coords[i++]!, coords[i++]!];
      case PathVerb.Quad: return [PathVerb.Quad, coords[i++]!, coords[i++]!, coords[i++]!, coords[i++]!];
      case PathVerb.Cubic: return [PathVerb.Cubic, coords[i++]!, coords[i++]!, coords[i++]!, coords[i++]!, coords[i++]!, coords[i++]!];
      case PathVerb.Close: return [PathVerb.Close];
      default: throw new Error('Unsupported bundled path verb.');
    }
  });
}

export function recordPicture(width: number, height: number, draw: (canvas: SkCanvas) => void, left = 0, top = 0): SkPicture {
  const recorder = Skia.PictureRecorder();
  try {
    draw(recorder.beginRecording(Skia.XYWHRect(left, top, width, height)));
    return recorder.finishRecordingAsPicture();
  } finally {
    recorder.dispose();
  }
}

function drawOp(canvas: SkCanvas, op: DrawOp, path: SkPath, paint: SkPaint) {
  paint.reset();
  paint.setAntiAlias(true);
  paint.setBlendMode(blends[op.blend]);
  const source = op.paint;
  if (source.kind === 'solid') paint.setColor(color(source.color, op.opacity));
  else {
    const colors = source.stops.map(stop => color(stop.color));
    const offsets = source.stops.map(stop => stop.offset);
    const shader = source.kind === 'linear'
      ? Skia.Shader.MakeLinearGradient(Skia.Point(...source.from), Skia.Point(...source.to), colors, offsets, TileMode.Clamp)
      : Skia.Shader.MakeRadialGradient(Skia.Point(...source.center), source.radius, colors, offsets, TileMode.Clamp);
    paint.setShader(shader);
    shader.dispose();
    paint.setAlphaf(op.opacity);
  }
  if (op.stroke) {
    paint.setStyle(PaintStyle.Stroke);
    paint.setStrokeWidth(op.stroke.width);
    paint.setStrokeCap(caps[op.stroke.cap]);
    paint.setStrokeJoin(joins[op.stroke.join]);
    paint.setStrokeMiter(op.stroke.miter);
  }
  path.setFillType(op.fillRule === 'evenodd' ? FillType.EvenOdd : FillType.Winding);
  canvas.drawPath(path, paint);
}

function layerPicture(layer: RecipeLayer, descriptors: readonly PathDescriptor[]) {
  const cached = layers.get(layer);
  if (cached) return cached;
  const [left, top, width, height] = layer.bounds;
  const picture = recordPicture(width, height, canvas => {
    const paint = Skia.Paint();
    try {
      for (const op of layer.ops) {
        let path = paths.get(op.path);
        if (!path) {
          path = Skia.Path.MakeFromCmds(pathCommands(descriptors[op.path]!)) ?? undefined;
          if (!path) throw new Error('Invalid bundled garden path.');
          paths.set(op.path, path);
        }
        drawOp(canvas, op, path, paint);
      }
    } finally { paint.dispose(); }
  }, left, top);
  layers.set(layer, picture);
  return picture;
}

export function drawRecipe(canvas: SkCanvas, recipe: ArtRecipe, descriptors: readonly PathDescriptor[]) {
  for (const layer of recipe.layers) canvas.drawPicture(layerPicture(layer, descriptors));
}

type SpecimenSource = Pick<SpriteSource, 'artId' | 'reactions' | 'weightBucket' | 'gene' | 'genePattern'>;

const clipPaths = new Map<string, SkPath>();
function clipPath(points: NonNullable<RecipeLayer['clip']>) {
  const key = points.join(';');
  let path = clipPaths.get(key);
  if (!path) {
    path = Skia.Path.Make();
    points.forEach(([x, y], index) => index ? path!.lineTo(x, y) : path!.moveTo(x, y));
    path.close();
    clipPaths.set(key, path);
  }
  return path;
}

export async function specimenPicture(source: SpecimenSource, size: number): Promise<SkPicture> {
  const started = performance.now();
  const descriptors = await loadArtPaths();
  const decoded = performance.now();
  const picture = recordPicture(size, size, canvas => {
    canvas.scale(size, size);
    drawSpecimen(canvas, source, descriptors);
  });
  if (process.env.EXPO_PUBLIC_PROFILE_CANVAS === '1') {
    console.info('Artwork descriptors wait', decoded - started, 'vector recording', performance.now() - decoded, source.artId);
  }
  return picture;
}

export function drawSpecimen(canvas: SkCanvas, source: SpecimenSource, descriptors: readonly PathDescriptor[]) {
  const plain = artRecipe(source.artId) ?? artRecipe(speciesArtId(source.artId, 'mythic'));
  if (!plain) return;
  // Gene pigment is a pure recipe transform of layer-0 foliage; veins, specular and reaction overlays stay above it.
  const subject = geneRecipe(plain, source.gene, source.genePattern);
  const overlays = subject.anchors ? source.reactions.map(id => artRecipe(id)!) : [];
  const { sx, sy } = bucketGirth(subject.layers.map(layer => layer.bounds), source.weightBucket);
  canvas.save();
  canvas.translate((1 - sx) / 2, 1 - sy);
  canvas.scale(sx, sy);
  for (const { layer, transform } of composeBedRecipe(subject, overlays)) {
    canvas.save();
    canvas.translate(transform.tx, transform.ty);
    canvas.scale(transform.sx, transform.sy);
    if (layer.clip) canvas.clipPath(clipPath(layer.clip), ClipOp.Intersect, true);
    canvas.drawPicture(layerPicture(layer, descriptors));
    canvas.restore();
  }
  canvas.restore();
}

// Mounted Skia nodes retain their own references after a cache entry is evicted.
export class ArtCache<T> {
  private readonly entries = new Map<string, T>();
  constructor(private readonly capacity: number) {}
  get(key: string) {
    const value = this.entries.get(key);
    if (value !== undefined) this.set(key, value);
    return value;
  }
  set(key: string, value: T) {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.capacity) this.entries.delete(this.entries.keys().next().value!);
    return value;
  }
}

const specimenPictures = new ArtCache<SkPicture>(64);
const pendingPictures = new Map<string, Promise<SkPicture>>();

export function warmPicture(key: string, request: () => Promise<SkPicture>, cache = specimenPictures) {
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  let pending = pendingPictures.get(key);
  if (!pending) {
    pending = request().then(picture => cache.set(key, picture))
      .finally(() => pendingPictures.delete(key));
    pendingPictures.set(key, pending);
  }
  return pending;
}

export function useCachedPicture(key: string, request: () => Promise<SkPicture>, cache = specimenPictures) {
  const [result, setResult] = useState<{ key: string; picture: SkPicture }>();
  useEffect(() => {
    let mounted = true;
    if (key && !cache.get(key)) {
      void warmPicture(key, request, cache).then(picture => {
        if (mounted) setResult({ key, picture });
      }).catch(() => undefined);
    }
    return () => { mounted = false; };
  }, [key, request, cache]);
  return (result?.key === key ? result.picture : undefined) ?? cache.get(key);
}
