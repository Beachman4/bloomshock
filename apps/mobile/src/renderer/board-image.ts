import { ImageFormat, Skia, type SkCanvas, type SkImage } from '@shopify/react-native-skia';
import { Asset } from 'expo-asset';
import { Directory, File, Paths } from 'expo-file-system';
import { useEffect, useMemo, useState } from 'react';
import { PixelRatio } from 'react-native';
import { loadArtPaths } from '../platform/art';
import { drawArchitecture } from './architecture';
import type { BoardScene } from './scene';

const artModule: number = require('../../../../packages/art-pipeline/generated/art.bin');
export const conservatoryFallback: number = require('./conservatory-fallback.png');
const cacheDirectory = () => new Directory(Paths.cache, 'bloomshock-architecture-v1');

export function rasterBoard(width: number, height: number, draw: (canvas: SkCanvas) => void): SkImage {
  const scale = Math.min(PixelRatio.get(), 1440 / Math.max(width, height));
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  const surface = Skia.Surface.Make(pixelWidth, pixelHeight);
  if (!surface) throw new Error('Could not allocate the board image.');
  try {
    const canvas = surface.getCanvas();
    canvas.clear(Skia.Color('transparent'));
    canvas.scale(pixelWidth / width, pixelHeight / height);
    draw(canvas);
    return surface.makeImageSnapshot();
  } finally {
    surface.dispose();
  }
}

function architectureFile(board: string, width: number, height: number, layout: BoardScene) {
  try {
    const artVersion = Asset.fromModule(artModule).hash;
    if (!artVersion) return undefined;
    const mask = layout.active.map(open => open ? '1' : '0').join('');
    const key = [artVersion, board, width, height, PixelRatio.get(), mask].join('-');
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
    const timer = setTimeout(() => {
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
    }, 36);
    return () => { mounted = false; clearTimeout(timer); };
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
