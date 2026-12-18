import type { ReactionId } from '@bloomshock/art-pipeline';
import type { GenePattern, GeneVariant, Rarity } from '@bloomshock/engine';
import { Canvas, Group, ImageFormat, Picture, type SkCanvas, type SkPicture } from '@shopify/react-native-skia';
import { memo, useCallback } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, fonts } from '../theme';
import { useReducedMotion } from '../conservatory/preferences';
import { HoloShimmer, holoTones } from './HoloShimmer';
import { ArtCache, drawSpecimen, recordPicture, useCachedPicture, warmPicture } from './artwork';
import { rasterSnapshot } from './bake-native';
import { useCanvasFit } from './canvas-fit';
import { loadArtPaths } from '../platform/art';
import { artReactions } from './species';
import { spriteKey } from './scene';
import { scenery } from './scenery';
import { serialLabel, serialName } from './serial';

export function drawCloche(canvas: SkCanvas, size: number, lit: boolean, face: boolean) {
  canvas.save();
  canvas.scale(size / 100, size / 100);
  const glass = 'M20 76V38C20 18 32 7 50 7C68 7 80 18 80 38V76Z';
  scenery(canvas, ({ path, oval }) => {
    if (face) {
      path(glass, '#ffffff', 0, [7, 77, ['#c9e4df18', '#9bc9c302', '#7db2a710']]);
      path(glass, '#86aba59d', 0.65);
      path('M22 65V38C22 23 30 13 44 10M56 10C68 13 77 22 78 36', lit ? '#f6dfb0d0' : '#9cb9b4a0', 0.8);
      path('M27 44V37C27 28 30 22 35 18L37 19C32 24 30 29 30 36V44Z M72 50V37Q72 31 69 26L70 25Q74 31 74 37V50Z',
        '#d4f4ed38');
      path('M19 76H81M21 79H79', colors.brass, 0.9);
      path('M47 7L48 5H52L53 7Z', '#b99562');
      return;
    }
    oval(50, 86, 49, 15, [lit ? '#d0a04b60' : '#30413e50', '#91734138', '#91734100']);
    path('M9 84H91L98 91H2Z', '#ffffff', 0, [84, 91, ['#55584e', '#313831']]);
    path('M2 91H98V94H2Z', '#ffffff', 0, [91, 94, ['#2c3531', '#151d1b']]);
    path('M3 91H97M18 87L31 86L37 87M75 89L81 88L90 89', '#a99a7369', 0.5);
    oval(50, 87, 39, 7, ['#000000c9', '#00000064', '#00000000']);
    path(glass, '#ffffff', 0, [7, 76, ['#182b2a', '#111e1c', '#364338']]);
    oval(50, 61, 31, 43, [lit ? '#d5a14f59' : '#6f968829', '#80664520', '#876c4300']);
    path('M22 76H78L87 83V86H13V83Z', '#ffffff', 0, [76, 86, ['#4c3c29', colors.brass, '#7c5e3a', '#3d2b20']]);
    path('M13 83H87M16 85H84', '#efc88399', 0.6);
    path('M24 81H76M34 84H47M51 84H70', '#39291d91', 0.32);
  });
  canvas.restore();
}

const emptyCloche = new ArtCache<SkPicture>(2);
const cloches = new ArtCache<SkPicture>(24);
const thumbnails = new ArtCache<string>(8);
const pendingThumbnails = new Map<string, Promise<string>>();

function clochePicture(lit: boolean, drawPlant?: (canvas: SkCanvas) => void) {
  return recordPicture(100, 100, canvas => {
    drawCloche(canvas, 100, lit, false);
    if (drawPlant) {
      canvas.save();
      canvas.translate(18, 12);
      canvas.scale(64, 64);
      drawPlant(canvas);
      canvas.restore();
    }
    drawCloche(canvas, 100, lit, true);
  });
}

type GeneArt = { readonly gene?: GeneVariant | null | undefined; readonly genePattern?: GenePattern | null | undefined };

function clocheKey(artId: string, reactions: readonly ReactionId[] | undefined, lit: boolean, { gene, genePattern }: GeneArt = {}) {
  return 'cloche:' + lit + ':' + spriteKey(artId, artReactions(reactions), 'under10', gene, genePattern);
}

async function recordCloche(artId: string, reactions: readonly ReactionId[] | undefined, lit: boolean, { gene, genePattern }: GeneArt = {}) {
  if (!artId) return clochePicture(lit);
  const descriptors = await loadArtPaths();
  return clochePicture(lit, canvas => drawSpecimen(canvas, { artId, reactions: artReactions(reactions),
    ...(gene ? { gene, ...(genePattern == null ? {} : { genePattern }) } : {}) }, descriptors));
}

export function warmTrophyCloche(artId: string): Promise<string> {
  const cached = thumbnails.get(artId);
  if (cached) return Promise.resolve(cached);
  const pending = pendingThumbnails.get(artId);
  if (pending) return pending;
  const request = warmPicture(clocheKey(artId, undefined, true), () => recordCloche(artId, undefined, true), cloches)
    .then(picture => {
      const side = 384;
      const image = rasterSnapshot(picture, side, side / 100);
      try {
        return thumbnails.set(artId, 'data:image/png;base64,' + image.encodeToBase64(ImageFormat.PNG));
      } finally {
        image.dispose();
      }
    }).finally(() => pendingThumbnails.delete(artId));
  pendingThumbnails.set(artId, request);
  return request;
}

export const TrophyCloche = memo(function TrophyCloche({ artId, reactions, size, lit = true, serial, gene, genePattern, rarity, shimmer = true }: {
  artId: string; reactions?: readonly ReactionId[] | undefined; size: number; lit?: boolean;
  /** The recipe's world discovery number. */
  serial?: number | undefined;
  gene?: GeneVariant | null | undefined;
  genePattern?: GenePattern | null | undefined;
  /** Prismatic glass gets the iridescent tilt sheen; genes get a pearl one. */
  rarity?: Rarity | null | undefined;
  /** Tilt shimmer for Ghost, Half-Moon and Prismatic specimens. Off for dense grids. */
  shimmer?: boolean;
}) {
  const reducedMotion = useReducedMotion();
  const tones = shimmer && artId ? holoTones(gene, rarity) : null;
  const key = clocheKey(artId, reactions, lit, { gene, genePattern });
  const request = useCallback(() => recordCloche(artId, reactions, lit, { gene, genePattern }), [artId, reactions, lit, gene, genePattern]);
  const picture = useCachedPicture(key, request, cloches);
  const emptyKey = String(lit);
  const display = picture ?? emptyCloche.get(emptyKey) ?? emptyCloche.set(emptyKey, clochePicture(lit));
  const canvasFit = useCanvasFit(size, size);
  return <View style={{ width: size, height: size }}>
    <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
      <Group transform={canvasFit.transform}>
        <Group transform={[{ scale: size / 100 }]}><Picture picture={display} /></Group>
      </Group>
    </Canvas>
    {tones && <HoloShimmer size={size} tones={tones} reducedMotion={reducedMotion} />}
    {serial !== undefined && <Text accessibilityLabel={serialName(serial)} numberOfLines={1} maxFontSizeMultiplier={1.2}
      style={[styles.serial, serial === 1 && styles.first, { fontSize: Math.max(11, Math.min(18, size * 0.13)) }]}>
      {size >= 160 ? serialName(serial) : serialLabel(serial)}
    </Text>}
  </View>;
});

const styles = StyleSheet.create({
  serial: { position: 'absolute', bottom: 0, alignSelf: 'center', paddingHorizontal: 6, paddingVertical: 1, color: colors.brass,
    fontFamily: fonts.label, fontVariant: ['tabular-nums'], backgroundColor: '#100e0aeb', borderWidth: 1, borderColor: colors.brass, borderRadius: 4 },
  first: { color: '#100e0a', backgroundColor: colors.gold, borderColor: colors.gold },
});
