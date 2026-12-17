import { ImageFormat, Skia, type SkCanvas, type SkImage } from '@shopify/react-native-skia';
import { Asset } from 'expo-asset';
import { Directory, File, Paths } from 'expo-file-system';
import { useEffect, useMemo, useState } from 'react';
import { PixelRatio } from 'react-native';
import { artModule, loadArtPaths } from '../platform/art';
import { drawArchitecture } from './architecture';
import { ArtCache } from './artwork';
import { breakageKey } from './breakage';
import type { BoardScene } from './scene';

const cacheDirectory = () => new Directory(Paths.cache, 'bloomshock-architecture-v2');

export function rasterBoard(width: number, height: number, draw: (canvas: SkCanvas) => void, maxEdge = 1440): SkImage {
  const scale = Math.min(PixelRatio.get(), maxEdge / Math.max(width, height));
  for (const resolution of [1, 0.65, 0.4]) {
    const pixelWidth = Math.max(1, Math.round(width * scale * resolution));
    const pixelHeight = Math.max(1, Math.round(height * scale * resolution));
    let surface: ReturnType<typeof Skia.Surface.Make>;
    try { surface = Skia.Surface.Make(pixelWidth, pixelHeight); }
    catch { continue; }
    if (!surface) continue;
    try {
      const canvas = surface.getCanvas();
      canvas.clear(Skia.Color('transparent'));
      canvas.scale(pixelWidth / width, pixelHeight / height);
      draw(canvas);
      try { return surface.makeImageSnapshot(); }
      catch { continue; }
    } finally {
      surface.dispose();
    }
  }
  throw new Error('Could not allocate the board image.');
}

const stageImages = new ArtCache<SkImage>(4);
export const STAGE_ART_TIMEOUT_MS = 1_500;

export function useStageArchitecture(width: number, height: number, layout: BoardScene, ready: boolean) {
  const key = [width, height, ...layout.active, breakageKey(layout.breakage), layout.wing].join(':');
  const [last, setLast] = useState<{ key: string; image: SkImage }>();
  const [failedKey, setFailedKey] = useState<string>();
  const cached = ready ? stageImages.get(key) : undefined;
  useEffect(() => {
    if (!ready || width <= 0 || height <= 0) return;
    if (cached) {
      setLast({ key, image: cached });
      return;
    }
    let mounted = true;
    void loadArtPaths().then(paths => {
      if (!mounted) return;
      const image = stageImages.get(key) ?? stageImages.set(key,
        rasterBoard(width, height, canvas => drawArchitecture(canvas, width, height, layout, paths), 1120));
      setLast({ key, image });
    }).catch(error => {
      if (!mounted) return;
      setFailedKey(key);
      console.warn('Glasshouse art could not be drawn.', error);
    });
    return () => { mounted = false; };
  }, [cached, height, key, layout, ready, width]);
  return { image: cached ?? last?.image, current: !!cached || last?.key === key, failed: failedKey === key && !cached };
}

export function useSkiaArchitecture(uri: string | undefined) {
  const [loaded, setLoaded] = useState<{ uri: string; image: SkImage }>();
  useEffect(() => {
    setLoaded(undefined);
    if (!uri) return;
    let mounted = true;
    let image: SkImage | null = null;
    void Skia.Data.fromURI(uri).then(data => {
      try {
        if (!mounted) return;
        image = Skia.Image.MakeImageFromEncoded(data);
        if (image) setLoaded({ uri, image });
      } finally { data.dispose(); }
    }).catch(() => undefined);
    return () => { mounted = false; image?.dispose(); };
  }, [uri]);
  return loaded?.uri === uri ? loaded?.image : undefined;
}

function architectureFile(board: string, width: number, height: number, layout: BoardScene) {
  try {
    const artVersion = Asset.fromModule(artModule).hash;
    if (!artVersion) return undefined;
    const mask = layout.active.map(open => open ? '1' : '0').join('');
    const damage = breakageKey(layout.breakage);
    const key = [artVersion, board, width, height, PixelRatio.get(), mask, ...(damage ? ['fracture-v2', damage] : []),
      ...(layout.wing ? [layout.wing] : [])].join('-');
    return new File(cacheDirectory(), key + '.png');
  } catch { return undefined; }
}

function persistArchitecture(file: File, image: SkImage) {
  const directory = cacheDirectory();
  directory.create({ idempotent: true, intermediates: true });
  const temporary = new File(directory, file.name + '.tmp');
  try {
    temporary.write(image.encodeToBytes(ImageFormat.PNG));
    temporary.move(file);
  } finally {
    if (temporary.uri !== file.uri && temporary.exists) temporary.delete();
  }
  // Leave room for different screen sizes and unlock states without unbounded growth.
  const old = directory.list().filter((item): item is File => item instanceof File && item.name.endsWith('.png') && item.uri !== file.uri)
    .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0)).slice(15);
  for (const item of old) item.delete();
}

export function useArchitectureImage(board: string, width: number, height: number, layout: BoardScene, ready: boolean) {
  const file = useMemo(() => architectureFile(board, width, height, layout), [board, width, height, layout]);
  const uri = file?.uri;
  const [result, setResult] = useState<{ layout: BoardScene; uri: string }>();
  const [failedUri, setFailedUri] = useState<string>();
  const saved = file?.exists && uri !== failedUri ? uri : undefined;
  const image = saved ?? (result?.layout === layout ? result.uri : undefined);

  useEffect(() => {
    if (!ready || image || width <= 0 || height <= 0) return;
    let mounted = true;
    void loadArtPaths().then(paths => {
      if (!mounted) return;
      if (file && file.uri !== failedUri && file.exists) {
        setResult({ layout, uri: file.uri });
        return;
      }
      const started = performance.now();
      const raster = rasterBoard(width, height, canvas => drawArchitecture(canvas, width, height, layout, paths));
      const rasterized = performance.now();
      try {
        if (file && file.uri !== failedUri) {
          try {
            if (!file.exists) persistArchitecture(file, raster);
            setResult({ layout, uri: file.uri });
            return;
          } catch { /* Keep displaying the image if the disk cache is unavailable. */ }
        }
        setResult({ layout, uri: 'data:image/png;base64,' + raster.encodeToBase64(ImageFormat.PNG) });
      } finally {
        raster.dispose();
        if (process.env.EXPO_PUBLIC_PROFILE_CANVAS === '1') {
          console.info('Bloomshock architecture ' + board + ' ' + width + '×' + height +
            ' raster ' + Math.round(rasterized - started) + ' ms, encode/cache ' +
            Math.round(performance.now() - rasterized) + ' ms');
        }
      }
    }).catch(() => undefined);
    return () => { mounted = false; };
  }, [file, failedUri, height, image, layout, ready, width]);

  const rejectImage = () => {
    if (saved && file) {
      setFailedUri(saved);
      setResult(undefined);
      try { file.delete(); } catch { /* A CPU bake can still provide the image. */ }
    }
  };
  return { image, cacheHit: !!saved && result?.uri !== saved, rejectImage };
}
