import { sampleRaidTell, type RaidTellKind } from '@bloomshock/art-pipeline';
import { RAID } from '@bloomshock/engine';
import { useEffect, useRef, useMemo, useState } from 'react';
import { Canvas, Group, Paint, Picture, type SkPicture, type Transforms3d } from '@shopify/react-native-skia';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { cancelAnimation, Easing, ReduceMotion, useDerivedValue, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useReducedMotion } from '../conservatory/preferences';
import { colors, space } from '../theme';
import { ArtCache, recordPicture, specimenPicture, useCachedPicture, warmPicture } from '../renderer/artwork';
import { useCanvasActive } from '../renderer/useCanvasActive';
import { drawVine } from '../renderer/vine-art';
import { Body, Button, Countdown, CurrencyGlyph, Label } from '../ui';
import { raidDurationMs, type RaidGameView, type RaidReveal } from './controller';

const descriptions: Record<RaidTellKind, string> = { real: 'Steady glow', decoy: 'Flicker', trap: 'Tremor' };
const revealLabels = { real: 'Clean cut', decoy: 'Decoy', trap: 'Trap' };

const vinePictures = new ArtCache<SkPicture>(54);
const vineLayers = ['cell', 'plant', 'tell'] as const;
const cutMarkPicture = () => specimenPicture({ artId: 'cut_mark', reactions: [] }, 100);

function vinePicture(slot: number, tell: RaidTellKind, layer: (typeof vineLayers)[number]) {
  const key = [slot, tell, layer].join(':');
  return vinePictures.get(key) ?? vinePictures.set(key,
    recordPicture(100, 100, canvas => drawVine(canvas, 100, slot, tell, layer)));
}

export function prewarmVinePictures() {
  const count = RAID.vines.real + RAID.vines.decoy + RAID.vines.trap;
  let slot = 0;
  let frame = requestAnimationFrame(function warmSlot() {
    for (const tell of ['real', 'decoy', 'trap'] as const) {
      for (const layer of vineLayers) vinePicture(slot, tell, layer);
    }
    if (++slot < count) frame = requestAnimationFrame(warmSlot);
  });
  void warmPicture('raid:cut_mark', cutMarkPicture).catch(() => undefined);
  return () => cancelAnimationFrame(frame);
}

export function VineIcon({ tell, size }: { tell: RaidTellKind; size: number }) {
  return <Canvas style={{ width: size, height: size }} pointerEvents="none">
    <Group transform={[{ scale: size / 100 }]}>
      {vineLayers.map(layer => <Picture key={layer} picture={vinePicture(0, tell, layer)} />)}
    </Group>
  </Canvas>;
}

function VineArt({ tell, elapsed, slot, cut, reducedMotion, size, left, top, cutMark }: {
  tell: RaidTellKind; elapsed: SharedValue<number>; slot: number; cut: string | undefined;
  reducedMotion: boolean; size: number; left: number; top: number; cutMark: SkPicture | undefined;
}) {
  const pictures = useMemo(() => vineLayers.map(layer => vinePicture(slot, tell, layer)), [slot, tell]);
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
  return <Group transform={[{ translateX: left }, { translateY: top }, { scale: size / 100 }]}>
    <Picture picture={pictures[0]!} />
    <Group origin={origin} layer={<Paint opacity={plantOpacity} />} transform={plantMotion}>
      <Picture picture={pictures[1]!} />
      {!cut && <Group origin={origin} layer={<Paint opacity={tellOpacity} />} transform={tellMotion}>
        <Picture picture={pictures[2]!} />
      </Group>}
    </Group>
    {cut && cutMark && <Picture picture={cutMark} />}
  </Group>;
}

export function RaidVines({ game, now, reveals, reserve, busy, compact, maxHeight, initialWidth, onCut, onRun }: {
  game: RaidGameView; now: number; reveals?: Readonly<Partial<Record<number, RaidReveal['revealed']>>>;
  reserve?: number | undefined; busy?: boolean; compact?: boolean; maxHeight?: number; initialWidth?: number; onCut: (slot: number) => void; onRun?: () => void;
}) {
  const [width, setWidth] = useState(0);
  const elapsed = useSharedValue(0);
  const canvasActive = useCanvasActive();
  const latestNow = useRef(now);
  latestNow.current = now;
  const reducedMotion = useReducedMotion();
  const startAt = game.startAt;
  const ends = startAt + raidDurationMs;
  const rowCount = Math.ceil(game.vines.length / 3);
  const { fontScale } = useWindowDimensions();
  const labelSpace = 30 * Math.max(1, fontScale);
  const size = Math.min(Math.max(44, ((width || initialWidth || 0) - 2 * space.xs) / 3),
    maxHeight === undefined ? Infinity : Math.max(44, (maxHeight - (rowCount - 1) * space.xs) / rowCount - labelSpace));
  const rowHeight = size + labelSpace;
  const gridWidth = size * 3 + 2 * space.xs;
  const gridHeight = rowHeight * rowCount + (rowCount - 1) * space.xs;
  const artSize = size - 8;
  const cutMark = useCachedPicture('raid:cut_mark', cutMarkPicture);
  const cutLabel = (slot: number) => {
    const revealed = reveals?.[slot];
    return revealed ? revealLabels[revealed] : game.cuts.includes(slot) ? 'Cut' : undefined;
  };
  const results = game.cuts.map(slot => reveals?.[slot]);
  const realCuts = results.filter(kind => kind === 'real').length;
  const trapped = results.includes('trap');
  const percent = trapped ? 0 : RAID.cutPercents[realCuts - 1] ?? 0;
  useEffect(() => {
    if (!canvasActive || reducedMotion) return;
    const initial = Math.min(raidDurationMs, Math.max(0, latestNow.current - startAt));
    elapsed.value = initial;
    elapsed.value = withTiming(raidDurationMs, { duration: raidDurationMs - initial, easing: Easing.linear,
      reduceMotion: ReduceMotion.System });
    return () => cancelAnimation(elapsed);
  }, [startAt, elapsed, canvasActive, reducedMotion]);
  return <View style={styles.game} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <View style={styles.hud}>
      <Countdown nowMs={Math.max(now, startAt)} endsAtMs={ends} label="Raid closes in" />
      <Label>{game.cuts.length} / {RAID.maxCuts} cuts</Label>
    </View>
    <View style={{ width: gridWidth, height: gridHeight, alignSelf: 'center' }}>
      <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
        {game.vines.map(({ tell }, slot) => <VineArt key={slot} tell={tell} elapsed={elapsed} slot={slot}
          cut={cutLabel(slot)} cutMark={cutMark} size={artSize} reducedMotion={reducedMotion}
          left={slot % 3 * (size + space.xs) + 4} top={Math.floor(slot / 3) * (rowHeight + space.xs)} />)}
      </Canvas>
      {game.vines.map(({ tell }, slot) => {
        const cut = cutLabel(slot);
        return <Pressable key={slot} accessibilityRole="button"
          accessibilityLabel={'Vine ' + (slot + 1) + ', ' + (cut ?? descriptions[tell])}
          accessibilityHint={cut ? undefined : 'A tell can mislead'}
          disabled={Boolean(cut) || Boolean(busy) || now >= ends} onPress={() => onCut(slot)}
          style={[styles.vine, { width: size, height: rowHeight, paddingTop: artSize,
            left: slot % 3 * (size + space.xs), top: Math.floor(slot / 3) * (rowHeight + space.xs) }]}>
          <Label style={styles.vineLabel}>{cut ?? descriptions[tell]}</Label>
        </Pressable>;
      })}
    </View>
    <View style={styles.ladder}>
      {RAID.cutPercents.map((step, index) => <Body key={step} style={[styles.rung, percent >= step && styles.earned]}>
        {index + 1} · {step}%
      </Body>)}
    </View>
    <Body accessibilityLiveRegion="polite">Haul · {reserve === undefined ? 'Confirmed when the raid settles'
      : <>{Math.floor(reserve * percent / 100)} <CurrencyGlyph kind="suncoins" /></>}
    </Body>
    {!compact && <Body muted>Tells can mislead. Decoys cost a cut. Traps lose the haul.</Body>}
    {onRun && <Button label="Run now" variant="secondary" disabled={busy || now >= ends} onPress={onRun} />}
  </View>;
}

const styles = StyleSheet.create({
  game: { gap: space.sm, width: '100%' },
  hud: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  vine: { position: 'absolute', alignItems: 'center', justifyContent: 'center', minHeight: 44 },
  vineLabel: { fontSize: 12, paddingBottom: 5, textAlign: 'center', letterSpacing: 0 },
  ladder: { flexDirection: 'row', gap: space.xs },
  rung: { flex: 1, color: colors.muted, borderTopWidth: 2, borderColor: colors.trace, textAlign: 'center' },
  earned: { color: colors.cyan, borderColor: colors.cyan },
});
