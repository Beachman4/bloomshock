import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Image, PixelRatio, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import type { ReactionId } from '@bloomshock/art-pipeline';
import type { GenePattern, GeneVariant } from '@bloomshock/engine';
import { Canvas, FitBox, Group, ImageFormat, Picture, rect } from '@shopify/react-native-skia';
import { ArtCache, specimenPicture, useCachedPicture, warmPicture } from './artwork';
import { rasterSnapshot } from './bake-native';
import { useCanvasFit } from './canvas-fit';
import { spriteKey, type SpriteSource } from './scene';
import type { WeightBucket } from './breakage';
import { artReactions } from './species';
import { dailySpecimenImages } from './daily-art';
import { Icon } from '../ui/icons';

export { speciesArtId } from './species';

export interface SpecimenImageProps {
  readonly artId: string;
  readonly reactions?: readonly ReactionId[];
  readonly size?: number;
  readonly width?: number;
  readonly height?: number;
  readonly label?: string;
  readonly style?: StyleProp<ViewStyle>;
  readonly placeholder?: boolean;
  readonly weightBucket?: WeightBucket;
  readonly gene?: GeneVariant | null | undefined;
  readonly genePattern?: GenePattern | null | undefined;
}

export const SpecimenImage = memo(function SpecimenImage({
  artId, reactions, size = 72, width = size, height = size, label, style, placeholder = false, weightBucket = 'under10',
  gene, genePattern,
}: SpecimenImageProps) {
  const source = useMemo(() => {
    const overlays = artReactions(reactions);
    return { id: artId, artId, reactions: overlays, weightBucket, key: spriteKey(artId, overlays, weightBucket, gene, genePattern),
      ...(gene ? { gene, ...(genePattern == null ? {} : { genePattern }) } : {}) };
  }, [artId, reactions, weightBucket, gene, genePattern]);
  const bundled = placeholder && !gene ? dailySpecimenImages[artId] : undefined;
  const staticPortrait = bundled !== undefined && source.reactions.length === 0 && weightBucket === 'under10';
  const request = useCallback(() => specimenPicture(source, 1), [source]);
  const picture = useCachedPicture(staticPortrait ? '' : 'specimen:' + source.key, request);
  const pixels = snapshotPixels(Math.min(width, height));
  const key = source.key + ':' + pixels;
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const [result, setResult] = useState<{ key: string; uri: string }>();
  const uri = staticPortrait ? undefined : (result?.key === key ? result.uri : undefined) ?? snapshots.get(key);
  useEffect(() => {
    if (!picture || uri) return;
    return scheduleRaster(() => {
      try {
        let snapshot = snapshots.get(key);
        if (!snapshot) {
          const start = performance.now();
          const image = rasterSnapshot(picture, pixels, pixels);
          try {
            snapshot = snapshots.set(key, 'data:image/png;base64,' + image.encodeToBase64(ImageFormat.PNG));
          } finally { image.dispose(); }
          if (process.env.EXPO_PUBLIC_PROFILE_CANVAS === '1') console.info('Artwork thumbnail raster and encode', pixels, performance.now() - start);
        }
        setResult({ key, uri: snapshot });
      } catch { /* Keep the vector picture when raster allocation fails. */ }
    });
  }, [picture, uri, key, pixels]);
  const showVector = bundled === undefined && loaded !== key;
  // React Native's bundled Image carries intrinsic dimensions. Set both axes to fit the portrait frame.
  const imageStyle = [StyleSheet.absoluteFill, { width, height }];
  const side = Math.min(width, height);
  const x = (width - side) / 2;
  const y = (height - side) / 2;
  const canvasFit = useCanvasFit(width, height);
  return <View pointerEvents="none" accessible={!!label} accessibilityLabel={label} style={[{ width, height }, style]}>
    {bundled && loaded !== key &&
      <Image source={bundled} fadeDuration={0} resizeMode="contain" style={imageStyle} />}
    {placeholder && !bundled && !picture && loaded !== key &&
      <View style={styles.placeholder}><Icon name="leaf" size={32} /></View>}
    {uri && failed !== key && <Image key={key} source={{ uri }} resizeMode="contain" resizeMethod="scale" fadeDuration={0} style={imageStyle}
      onLoad={() => setLoaded(key)} onError={() => setFailed(key)} />}
    {picture && showVector && <Canvas style={StyleSheet.absoluteFill}>
        <Group transform={canvasFit.transform}>
          <FitBox src={rect(0, 0, 1, 1)} dst={rect(x, y, side, side)}><Picture picture={picture} /></FitBox>
        </Group>
      </Canvas>}
  </View>;
});

const styles = StyleSheet.create({
  placeholder: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', opacity: 0.38 },
});

function snapshotPixels(size: number) {
  return Math.min(384, Math.max(64, Math.ceil(size * PixelRatio.get() / 64) * 64));
}

export function warmSpecimenSnapshot(source: SpriteSource, size: number) {
  const pixels = snapshotPixels(size);
  const key = source.key + ':' + pixels;
  let cancel: (() => void) | undefined;
  let mounted = true;
  void warmPicture('specimen:' + source.key, () => specimenPicture(source, 1)).then(picture => {
    if (!mounted || snapshots.get(key)) return;
    cancel = scheduleRaster(() => {
      if (snapshots.get(key)) return;
      try {
        const image = rasterSnapshot(picture, pixels, pixels);
        try {
          const uri = snapshots.set(key, 'data:image/png;base64,' + image.encodeToBase64(ImageFormat.PNG));
          // React Native fetches the decoded bitmap for getSize, warming the native image cache.
          void Image.getSize(uri).catch(() => undefined);
        }
        finally { image.dispose(); }
      } catch { /* The cached vector picture remains available. */ }
    });
  }).catch(() => undefined);
  return () => { mounted = false; cancel?.(); };
}

const snapshots = new ArtCache<string>(24);

const waiting = new Set<() => void>();
let frame: number | undefined;

function rasterNextFrame() {
  if (frame !== undefined || !waiting.size) return;
  frame = requestAnimationFrame(() => {
    frame = undefined;
    // Give freshly mounted artwork the first opportunity to warm its snapshot.
    const request = [...waiting].at(-1)!;
    waiting.delete(request);
    request();
    rasterNextFrame();
  });
}

function scheduleRaster(request: () => void) {
  waiting.add(request);
  rasterNextFrame();
  return () => {
    waiting.delete(request);
    if (!waiting.size && frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  };
}
