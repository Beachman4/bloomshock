import { sampleRaidTell, type RaidTellKind } from '@bloomshock/art-pipeline';
import { RAID } from '@bloomshock/engine';
import { useEffect, useRef, useMemo, useState } from 'react';
import { Canvas, Group, Image, ImageFormat, Picture, type SkCanvas, type SkImage, type SkPicture, type Transforms3d } from '@shopify/react-native-skia';
import { Image as NativeImage, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { cancelAnimation, Easing, ReduceMotion, useDerivedValue, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';
import { useReducedMotion } from '../conservatory/preferences';
import { colors, space } from '../theme';
import { ArtCache, recordPicture, specimenPicture, useCachedPicture, warmPicture } from '../renderer/artwork';
import { rasterBoard } from '../renderer/board-image';
import { useCanvasFit } from '../renderer/canvas-fit';
import { useCanvasActive } from '../renderer/useCanvasActive';
import { drawVine } from '../renderer/vine-art';
import { Body, Button, Countdown, CurrencyGlyph, Label } from '../ui';
import { raidDurationMs, type RaidGameView, type RaidReveal } from './controller';

const descriptions: Record<RaidTellKind, string> = { real: 'Steady glow', decoy: 'Flicker', trap: 'Tremor' };
const revealLabels = { real: 'Clean cut', decoy: 'Decoy', trap: 'Trap' };

const vinePictures = new ArtCache<SkPicture>(54);
const vineImages = new ArtCache<SkImage>(108);
const vineLayers = ['cell', 'plant', 'tell'] as const;
const tells = ['real', 'trap', 'decoy'] as const;
const legendSize = 36;
const tutorialVineCount = RAID.vines.real + RAID.vines.decoy + RAID.vines.trap;
const cutMarkPicture = () => specimenPicture({ artId: 'cut_mark', reactions: [] }, 100);

function vinePicture(slot: number, tell: RaidTellKind, layer: (typeof vineLayers)[number]) {
  const key = [slot, tell, layer].join(':');
  return vinePictures.get(key) ?? vinePictures.set(key,
    recordPicture(100, 100, canvas => drawVine(canvas, 100, slot, tell, layer)));
}

function vineLayerImage(slot: number, tell: RaidTellKind, layer: (typeof vineLayers)[number], width: number, height: number) {
  const key = [layer === 'cell' ? 0 : slot, tell, layer, width, height].join(':');
  const cached = vineImages.get(key);
  if (cached) return cached;
  const picture = vinePicture(slot, tell, layer);
  return vineImages.set(key, rasterBoard(width, height, canvas => {
    canvas.scale(width / 100, height / 100);
    canvas.drawPicture(picture);
  }));
}

function compactGeometry(width: number, height: number, fontScale: number, rowCount: number) {
  const scale = Math.max(1, fontScale);
  const hudHeight = Math.ceil(52 * scale);
  const footerHeight = Math.ceil(88 * scale);
  const size = Math.floor(Math.max(44, (width - 2 * space.xs) / 3));
  const labelSpace = Math.ceil(22 * scale);
  const rowHeight = Math.max(labelSpace + 32, Math.floor(
    (height - hudHeight - footerHeight - 2 * space.xs - (rowCount - 1) * space.xs) / rowCount));
  const artHeight = Math.max(32, rowHeight - labelSpace);
  return { size, rowHeight, artHeight, artSize: Math.min(size - 4, Math.floor(artHeight * 1.12)), hudHeight };
}

export function prewarmVinePictures(width: number, height: number, fontScale: number, onReady: (ready: boolean) => void) {
  const { artSize, artHeight } = compactGeometry(width, height, fontScale, Math.ceil(tutorialVineCount / 3));
  const jobs: (() => SkImage)[] = [];
  for (let slot = 0; slot < tutorialVineCount; slot++) {
    for (const tell of tells) {
      for (const layer of vineLayers) jobs.push(() => vineLayerImage(slot, tell, layer, artSize, artHeight));
    }
  }
  let next = 0;
  let frame = requestAnimationFrame(function warmLayers() {
    try {
      const end = Math.min(next + 9, jobs.length);
      while (next < end) jobs[next++]!();
    } catch {
      // A raster allocation failure can fall back to the recorded pictures.
      onReady(false);
      return;
    }
    if (next < jobs.length) frame = requestAnimationFrame(warmLayers);
    else onReady(true);
  });
  void warmPicture('raid:cut_mark', cutMarkPicture).catch(() => undefined);
  return () => cancelAnimationFrame(frame);
}

export interface RaidPreviewArt {
  readonly grid: string;
  readonly legend: Readonly<Record<RaidTellKind, string>>;
}

function previewImage(width: number, height: number, draw: (canvas: SkCanvas) => void) {
  const image = rasterBoard(width, height, draw);
  try {
    const uri = 'data:image/png;base64,' + image.encodeToBase64(ImageFormat.PNG);
    void NativeImage.getSize(uri).catch(() => undefined);
    return uri;
  } finally {
    image.dispose();
  }
}

export function prepareRaidPreview(vines: readonly RaidTellKind[], width: number, height: number, fontScale: number): RaidPreviewArt {
  const rows = Math.ceil(vines.length / 3);
  const { size, rowHeight, artSize, artHeight } = compactGeometry(width, height, fontScale, rows);
  const grid = previewImage(size * 3 + 2 * space.xs, rowHeight * rows + (rows - 1) * space.xs, canvas => {
    vines.forEach((tell, slot) => {
      canvas.save();
      canvas.translate(slot % 3 * (size + space.xs) + (size - artSize) / 2, Math.floor(slot / 3) * (rowHeight + space.xs));
      canvas.scale(artSize / 100, artHeight / 100);
      for (const layer of vineLayers) canvas.drawPicture(vinePicture(slot, tell, layer));
      canvas.restore();
    });
  });
  const legendImage = (tell: RaidTellKind) => previewImage(legendSize, legendSize, canvas => {
    canvas.scale(legendSize / 100, legendSize / 100);
    for (const layer of vineLayers) canvas.drawPicture(vinePicture(0, tell, layer));
  });
  return { grid, legend: { real: legendImage('real'), trap: legendImage('trap'), decoy: legendImage('decoy') } };
}

function VineArt({ tell, elapsed, slot, cut, reducedMotion, size, height, left, top, cutMark, raster }: {
  tell: RaidTellKind; elapsed: SharedValue<number>; slot: number; cut: string | undefined;
  reducedMotion: boolean; size: number; height: number; left: number; top: number; cutMark: SkPicture | undefined; raster: boolean;
}) {
  const layers = useMemo(() => vineLayers.map(layer => raster
    ? <Image key={layer} image={vineLayerImage(slot, tell, layer, size, height)} x={0} y={0} width={100} height={100} fit="fill" />
    : <Picture key={layer} picture={vinePicture(slot, tell, layer)} />), [slot, tell, size, height, raster]);
  const sample = useDerivedValue(() => sampleRaidTell(tell, elapsed.value, slot + 1));
  const plantOpacity = useDerivedValue(() => cut ? 0.35 : reducedMotion || tell !== 'decoy' ? 1
    : 0.50 + 0.50 * sample.value.opacity);
  const plantMotion = useDerivedValue<Transforms3d>(() => reducedMotion || tell !== 'trap' ? [] : [
    { translateX: sample.value.translateX }, { translateY: sample.value.translateY }, { rotate: sample.value.rotation },
  ]);
  const tellOpacity = useDerivedValue(() => {
    if (reducedMotion) return tell === 'decoy' ? 0.52 : 1;
    if (tell === 'trap') return 1;
    const opacity = sample.value.opacity;
    return tell === 'decoy' && opacity <= 0.36 ? 0.04 : opacity;
  });
  const tellMotion = useDerivedValue<Transforms3d>(() => {
    if (reducedMotion || tell === 'decoy') return [];
    if (tell === 'trap') return [{ scale: 1.02 + Math.abs(sample.value.translateX) * 0.065 }];
    return [{ translateY: Math.sin(elapsed.value / 760) * 3 }, { scale: sample.value.scale }];
  });
  const origin = { x: 50, y: 50 };
  return <Group transform={[{ translateX: left }, { translateY: top }, { scaleX: size / 100 }, { scaleY: height / 100 }]}>
    {layers[0]}
    <Group origin={origin} opacity={plantOpacity} transform={plantMotion}>
      {layers[1]}
      {!cut && <Group origin={origin} opacity={tellOpacity} transform={tellMotion}>
        {layers[2]}
      </Group>}
    </Group>
    {cut && cutMark && <Picture picture={cutMark} />}
  </Group>;
}

const tellNotes = {
  real: 'Probably real',
  trap: 'Could be a trap',
  decoy: 'Probably a decoy',
};

function RaidTellLegend({ ready, art }: { ready: boolean; art: RaidPreviewArt | undefined }) {
  return <View style={styles.legend}>
    <View style={styles.ladder}>
      {tells.map(tell => <View key={tell} style={styles.legendCard}>
        {art ? <NativeImage source={{ uri: art.legend[tell] }} style={styles.legendIcon} resizeMethod="scale" fadeDuration={0} />
          : ready ? <Canvas style={styles.legendIcon} pointerEvents="none">
            <Group transform={[{ scale: legendSize / 100 }]}>
              {vineLayers.map(layer => <Picture key={layer} picture={vinePicture(0, tell, layer)} />)}
            </Group>
          </Canvas>
          : <View style={styles.legendPlaceholder} />}
        <Label numberOfLines={1} adjustsFontSizeToFit style={styles.legendLabel}>{descriptions[tell]}</Label>
        <Body style={styles.detail}>{tellNotes[tell]}</Body>
      </View>)}
    </View>
    <Body style={styles.detail}>These signs are right {Math.round(RAID.vines.tellProbability * 10)} times out of 10.</Body>
  </View>;
}

export function RaidVines({ game, now, reveals, reserve, busy, compact, paused = false, maxHeight, initialWidth, prepared, preview = false, previewArt, onCut, onRun }: {
  game: RaidGameView; now: number; reveals?: Readonly<Partial<Record<number, RaidReveal['revealed']>>>;
  reserve?: number | undefined; busy?: boolean; compact?: boolean; paused?: boolean; maxHeight?: number;
  initialWidth?: number; prepared?: boolean | undefined; preview?: boolean; previewArt?: RaidPreviewArt | undefined;
  onCut: (slot: number) => void; onRun?: () => void;
}) {
  const [width, setWidth] = useState(0);
  const elapsed = useSharedValue(0);
  const canvasActive = useCanvasActive();
  const latestNow = useRef(now);
  latestNow.current = now;
  const reducedMotion = useReducedMotion();
  const startAt = game.startAt;
  const ends = startAt + raidDurationMs;
  const displayNow = paused ? startAt : Math.max(now, startAt);
  const expired = !paused && now >= ends;
  const rowCount = Math.ceil(game.vines.length / 3);
  const { fontScale } = useWindowDimensions();
  const geometry = compact && initialWidth !== undefined && maxHeight !== undefined
    ? compactGeometry(initialWidth, maxHeight, fontScale, rowCount) : undefined;
  const labelSpace = 30 * Math.max(1, fontScale);
  const size = geometry?.size ?? Math.max(44, ((width || initialWidth || 0) - 2 * space.xs) / 3);
  const rowHeight = geometry?.rowHeight ?? size + labelSpace;
  const gridWidth = size * 3 + 2 * space.xs;
  const gridHeight = rowHeight * rowCount + (rowCount - 1) * space.xs;
  const artHeight = geometry?.artHeight ?? rowHeight - labelSpace;
  const artSize = geometry?.artSize ?? Math.min(size - 4, artHeight * 1.12);
  const ready = !compact || !!previewArt || prepared !== undefined;
  const showCanvas = !compact || prepared !== undefined;
  const canvasFit = useCanvasFit(gridWidth, gridHeight);
  const cutMark = useCachedPicture('raid:cut_mark', cutMarkPicture);
  const cutLabel = (slot: number) => {
    const revealed = reveals?.[slot];
    return revealed ? revealLabels[revealed] : game.cuts.includes(slot) ? 'Cut' : undefined;
  };
  const results = game.cuts.map(slot => reveals?.[slot]);
  const realCuts = results.filter(kind => kind === 'real').length;
  const trapped = results.includes('trap');
  const percent = trapped ? 0 : RAID.cutPercents[realCuts - 1] ?? 0;
  const steadySlot = game.vines.findIndex((vine, slot) => vine.tell === 'real' && !cutLabel(slot));
  useEffect(() => {
    if (!canvasActive || reducedMotion || preview) return;
    if (paused) {
      elapsed.value = 0;
      elapsed.value = withRepeat(withTiming(raidDurationMs, { duration: raidDurationMs, easing: Easing.linear }), -1);
      return () => cancelAnimation(elapsed);
    }
    const initial = Math.min(raidDurationMs, Math.max(0, latestNow.current - startAt));
    elapsed.value = initial;
    elapsed.value = withTiming(raidDurationMs, { duration: raidDurationMs - initial, easing: Easing.linear,
      reduceMotion: ReduceMotion.System });
    return () => cancelAnimation(elapsed);
  }, [startAt, elapsed, canvasActive, reducedMotion, paused, preview]);
  return <View style={[styles.game, compact && styles.compact]} onLayout={compact ? undefined : event => setWidth(event.nativeEvent.layout.width)}>
    <View style={geometry && { minHeight: geometry.hudHeight }}>
      <View style={styles.hud}>
        <Countdown nowMs={displayNow} endsAtMs={ends} label={paused ? 'Clock starts with your first cut' : 'Raid closes in'} />
        <Label style={styles.count}>{game.cuts.length} / {RAID.maxCuts} cuts</Label>
      </View>
      {paused && <Body style={styles.clockHint}>
        {steadySlot >= 0 ? `Tap Vine ${steadySlot + 1} (Steady glow) to cut — avoid Tremor traps.` : 'Clock starts on your first cut.'}
      </Body>}
    </View>
    <View style={{ width: gridWidth, height: gridHeight, alignSelf: 'center', overflow: 'hidden' }}>
      {previewArt && !showCanvas && <NativeImage source={{ uri: previewArt.grid }} resizeMethod="scale" resizeMode="stretch"
        fadeDuration={0} style={StyleSheet.absoluteFill} />}
      {showCanvas && <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
        <Group transform={canvasFit.transform}>
          {game.vines.map(({ tell }, slot) => <VineArt key={slot} tell={tell} elapsed={elapsed} slot={slot}
            cut={cutLabel(slot)} cutMark={cutMark} size={artSize} height={artHeight} reducedMotion={reducedMotion} raster={prepared === true}
            left={slot % 3 * (size + space.xs) + (size - artSize) / 2} top={Math.floor(slot / 3) * (rowHeight + space.xs)} />)}
        </Group>
      </Canvas>}
      {game.vines.map(({ tell }, slot) => {
        const cut = cutLabel(slot);
        const highlight = compact && paused && slot === steadySlot;
        return <Pressable key={slot} accessibilityRole="button"
          accessibilityLabel={'Vine ' + (slot + 1) + ', ' + (cut ?? descriptions[tell])}
          accessibilityHint={cut ? undefined : 'This vine could fool you'}
          disabled={!ready || Boolean(cut) || Boolean(busy) || expired} onPress={() => onCut(slot)}
          style={[styles.vine, highlight && styles.guidedVine, { width: size, height: rowHeight, paddingTop: artHeight,
            left: slot % 3 * (size + space.xs), top: Math.floor(slot / 3) * (rowHeight + space.xs) }]}>
          {!ready && <View style={[styles.vinePlaceholder, { width: artSize * 0.88, height: artHeight - 4 }]} />}
          <Label numberOfLines={1} adjustsFontSizeToFit style={[styles.vineLabel, tell === 'real' && !cut && styles.steadyLabel,
            tell === 'trap' && !cut && styles.trapLabel]}>{ready ? cut ?? descriptions[tell] : ' '}</Label>
        </Pressable>;
      })}
    </View>
    <View style={styles.footer}>
      <View style={styles.ladder}>
        {RAID.cutPercents.map((step, index) => <Body key={step} style={[styles.rung, percent >= step && styles.earned]}>
          {index + 1} {index === 0 ? 'cut' : 'cuts'} · {step}%
        </Body>)}
      </View>
      <View style={styles.haulRow}>
        {reserve !== undefined && <Body accessibilityLiveRegion="polite" style={styles.haulText}>
          Haul · {Math.floor(reserve * percent / 100)} <CurrencyGlyph kind="suncoins" />
        </Body>}
        <Body muted style={styles.signNote}>Steady = real · Flicker = decoy · Tremor = trap</Body>
      </View>
      {onRun && <Button cue={false} label="Run now" variant="secondary" disabled={Boolean(busy) || expired} onPress={onRun} />}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  game: { gap: space.sm, width: '100%' },
  compact: { flexGrow: 1, gap: space.xs, paddingHorizontal: space.sm },
  count: { color: colors.text, fontSize: 13 },
  clockHint: { color: colors.text, fontSize: 14 },
  footer: { gap: space.xs },
  legend: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, paddingVertical: space.xs, gap: space.xs },
  legendCard: { flex: 1, alignItems: 'center', paddingHorizontal: 2 },
  legendLabel: { color: colors.gold, fontSize: 13, letterSpacing: 0, textAlign: 'center' },
  detail: { fontSize: 13, textAlign: 'center' },
  legendIcon: { width: legendSize, height: legendSize },
  legendPlaceholder: { width: legendSize - 4, height: legendSize, borderColor: colors.trace, borderWidth: 1, borderTopLeftRadius: 12, borderTopRightRadius: 12 },
  vinePlaceholder: { position: 'absolute', top: 2, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    borderWidth: 1, borderColor: colors.trace, backgroundColor: colors.panel },
  hud: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  vine: { position: 'absolute', alignItems: 'center', justifyContent: 'center', minHeight: 44, borderRadius: 12 },
  guidedVine: { borderWidth: 1.5, borderColor: colors.emerald, backgroundColor: '#1B9E8518' },
  vineLabel: { fontSize: 12, textAlign: 'center', letterSpacing: 0 },
  steadyLabel: { color: colors.success },
  trapLabel: { color: colors.crimson },
  haulRow: { gap: 2, paddingTop: 2 },
  haulText: { color: colors.gold, fontSize: 16 },
  signNote: { fontSize: 12, lineHeight: 16 },
  ladder: { flexDirection: 'row', gap: space.xs },
  rung: { flex: 1, color: colors.text, fontSize: 14, borderTopWidth: 2, borderColor: colors.trace, textAlign: 'center' },
  earned: { color: colors.gold, borderColor: colors.gold },
});
