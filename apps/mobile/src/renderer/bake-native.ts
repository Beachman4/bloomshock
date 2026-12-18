import { ATLAS_SIZE, GPU_TIER_CONFIGS, ImageLruCache, SLOT_SIZE, type GpuTier } from '@bloomshock/art-pipeline';
import { AlphaType, BlendMode, ColorType, ImageFormat, Skia, type SkImage, type SkPicture } from '@shopify/react-native-skia';
import { Directory, File, Paths } from 'expo-file-system';
import { InteractionManager, PixelRatio, Platform } from 'react-native';
import { recordPicture, specimenPicture } from './artwork';
import type { AtlasBackend } from './atlas-baker';
import type { SpriteSource } from './scene';
import { SnapshotAdmission } from './snapshot-admission';

type SnapshotHost = (picture: SkPicture, size: number) => Promise<SkImage>;
let host: SnapshotHost | undefined;
let active = true;
let generation = 0;
const snapshots = new SnapshotAdmission();
let tier: GpuTier = 3;
let cache = new ImageLruCache<SkImage>(GPU_TIER_CONFIGS[tier].lruBytes);
const directory = () => new Directory(Paths.cache, 'bloomshock-art-3');
let reportedFallback = false;

export function attachSnapshotHost(snapshotHost: SnapshotHost): () => void {
  host = snapshotHost;
  return () => { if (host === snapshotHost) host = undefined; };
}

export function setArtActive(foreground: boolean): void {
  if (active === foreground) return;
  active = foreground;
  generation++;
  if (!active) cache.clear();
}

export function setArtTier(next: GpuTier): void {
  if (next === tier) return;
  tier = next;
  cache.clear();
  cache = new ImageLruCache(GPU_TIER_CONFIGS[next].lruBytes);
}

export function snapshotDp(pixels: number) {
  return pixels / PixelRatio.get();
}

function snapshot(build: () => SkPicture | Promise<SkPicture>, size: number): Promise<SkImage> {
  const revision = generation;
  const queued = performance.now();
  return snapshots.run(async () => {
    const started = performance.now();
    if (process.env.EXPO_PUBLIC_PROFILE_CANVAS === '1') console.info('Artwork snapshot admission', size, started - queued);
    if (!active || revision !== generation) throw new Error('Artwork snapshot paused.');
    const picture = await build();
    try {
    let result: SkImage;
    try {
      // Allow the deferred native surface to mount before falling back to CPU readback.
      for (let frame = 0; !host && active && revision === generation && frame < 20; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
      if (!active || revision !== generation) throw new Error('Artwork snapshot paused.');
      if (!host) throw new Error('Artwork surface is unavailable.');
      result = await host(picture, size);
    } catch (error) {
      if (active && revision === generation && !reportedFallback) {
        reportedFallback = true;
        console.warn('Using the artwork raster fallback.', error);
      }
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!active || revision !== generation) throw new Error('Artwork snapshot paused.');
      result = rasterSnapshot(picture, size);
    }
    if (active && revision === generation) return result;
    result.dispose();
    throw new Error('Artwork snapshot paused.');
    } finally {
      picture.dispose();
      if (process.env.EXPO_PUBLIC_PROFILE_CANVAS === '1') console.info('Artwork snapshot duration', size, performance.now() - started);
    }
  });
}

/**
 * Renders a Skia picture into an exact pixel-sized image without relying on a viewport-bound
 * TextureView or Skia's cached PlatformContext pixelDensity.
 */
export function rasterSnapshot(picture: SkPicture, size: number, scale = PixelRatio.get()): SkImage {
  const surface = (() => {
    try { return Skia.Surface.Make(size, size) ?? null; }
    catch { return null; }
  })() ?? (() => {
    try { return Skia.Surface.MakeOffscreen?.(size, size) ?? null; }
    catch { return null; }
  })();
  if (!surface) throw new Error('Could not allocate the artwork surface.');
  try {
    const canvas = surface.getCanvas();
    canvas.clear(Skia.Color('transparent'));
    if (scale !== 1) canvas.scale(scale, scale);
    canvas.drawPicture(picture);
    try {
      const snapped = surface.makeImageSnapshot();
      const nonTexture = snapped.makeNonTextureImage();
      if (nonTexture && nonTexture !== snapped) {
        snapped.dispose();
        return nonTexture;
      }
      return snapped;
    } catch {
      const info = { width: size, height: size, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Premul };
      const pixels = canvas.readPixels(0, 0, info);
      if (!(pixels instanceof Uint8Array)) throw new Error('Could not read artwork pixels.');
      const data = Skia.Data.fromBytes(pixels);
      try {
        const image = Skia.Image.MakeImage(info, data, size * 4);
        if (!image) throw new Error('Could not build the artwork image.');
        return image;
      } finally { data.dispose(); }
    }
  } finally { surface.dispose(); }
}

function bakeSurface(build: () => SkPicture | Promise<SkPicture>, size: number): Promise<SkImage> {
  const revision = generation;
  return snapshots.run(async () => {
    if (!active || revision !== generation) throw new Error('Artwork snapshot paused.');
    const picture = await build();
    try {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (!active || revision !== generation) throw new Error('Artwork snapshot paused.');
      const result = rasterSnapshot(picture, size, 1);
      if (active && revision === generation) return result;
      result.dispose();
      throw new Error('Artwork snapshot paused.');
    } finally {
      picture.dispose();
    }
  });
}

function fileFor(key: string, pixels: number) {
  return new File(directory(), key + '-' + pixels + '.webp');
}

function getCopy(key: string): SkImage | null {
  const cached = cache.get(key);
  if (!cached) return null;
  const retained = cached.makeNonTextureImage();
  // Skia returns a new host object even when the native image is already raster backed.
  return retained;
}

async function readComposite(key: string): Promise<SkImage | null> {
  try {
    const lru = getCopy(key);
    if (lru) return lru;
    const file = fileFor(key, SLOT_SIZE);
    if (!file.exists) return null;
    const bytes = await file.bytes();
    if (!active) return null;
    const data = Skia.Data.fromBytes(bytes);
    try {
      const image = Skia.Image.MakeImageFromEncoded(data);
      if (!image) return null;
      if (image.width() !== SLOT_SIZE || image.height() !== SLOT_SIZE) {
        image.dispose();
        return null;
      }
      const retained = image.makeNonTextureImage();
      cache.set(key, image, SLOT_SIZE ** 2 * 4);
      return retained;
    } finally { data.dispose(); }
  } catch { return null; }
}

function write(image: SkImage, file: File): string {
  const original = image.encodeToBytes(ImageFormat.WEBP, 100);
  if (!original.length) throw new Error('WebP encoding failed.');
  directory().create({ idempotent: true, intermediates: true });
  file.write(original);
  return file.uri;
}

function deferDiskWrite(image: SkImage, key: string): void {
  const retained = image.makeNonTextureImage();
  InteractionManager.runAfterInteractions(() => {
    try {
      if (active) write(retained, fileFor(key, SLOT_SIZE));
    } catch { /* Disk caching is optional for a live bake. */ }
    finally { retained.dispose(); }
  });
}

export async function bakeComposite(source: SpriteSource): Promise<SkImage> {
  const cached = await readComposite(source.key);
  if (cached) return cached;
  const image = await bakeSurface(() => specimenPicture(source, SLOT_SIZE), SLOT_SIZE);
  cache.set(source.key, image.makeNonTextureImage(), SLOT_SIZE ** 2 * 4);
  deferDiskWrite(image, source.key);
  return image;
}

export function copyAtlas(previous: SkImage | null, changes: Parameters<AtlasBackend<SkImage>['copy']>[1]) {
  return bakeSurface(() => recordPicture(ATLAS_SIZE, ATLAS_SIZE, canvas => {
    const paint = Skia.Paint();
    try {
      if (previous) canvas.drawImageRect(previous, Skia.XYWHRect(0, 0, previous.width(), previous.height()),
        Skia.XYWHRect(0, 0, ATLAS_SIZE, ATLAS_SIZE), paint);
      for (const { slot: { rect }, image } of changes) {
        const destination = Skia.XYWHRect(rect.x, rect.y, rect.width, rect.height);
        paint.setBlendMode(BlendMode.Clear);
        canvas.drawRect(destination, paint);
        paint.setBlendMode(BlendMode.Src);
        canvas.drawImageRect(image, Skia.XYWHRect(0, 0, image.width(), image.height()), destination, paint);
      }
    } finally { paint.dispose(); }
  }), ATLAS_SIZE);
}

export const snapshotsSupported = Platform.OS === 'android' || Platform.OS === 'ios';
