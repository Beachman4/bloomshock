import { WEATHER, type StrikeWeather, type Wind } from '@bloomshock/engine';
import { Canvas, Group, Path, Skia } from '@shopify/react-native-skia';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import type { FirstFrontView, StormRackView } from '../game/racks';
import { haptic } from '../platform/haptics';
import { useCanvasFit } from '../renderer/canvas-fit';
import { displayName } from '../renderer/species';
import { windTravelIcon } from '../renderer/storm-geometry';
import { colors, space } from '../theme';
import { Body, Countdown, Icon, Label, Surface } from '../ui';
import { createJarHold, jarHoldMs } from './jar-hold';
import type { Perform } from './Details';
import { compass } from './view';

const ringSize = 62;
const ring = () => {
  const path = Skia.Path.Make();
  path.addArc(Skia.XYWHRect(3, 3, ringSize - 6, ringSize - 6), -90, 359.9);
  return path;
};

function Jar({ weather, armed, disabled, noTargets, reducedMotion, onPress, onLetGo, onActivate }: {
  readonly weather: StrikeWeather; readonly armed: boolean; readonly disabled: boolean; readonly reducedMotion: boolean;
  readonly noTargets: boolean;
  readonly onPress: () => void; readonly onLetGo: () => void; readonly onActivate: () => void;
}) {
  const path = useMemo(ring, []);
  const fit = useCanvasFit(ringSize, ringSize);
  const fill = useSharedValue(0);
  const pressure = useSharedValue(0);
  useEffect(() => {
    if (armed) fill.value = reducedMotion ? 1 : withTiming(1, { duration: jarHoldMs, easing: Easing.linear });
    else {
      cancelAnimation(fill);
      fill.value = 0;
    }
    pressure.value = reducedMotion ? 0 : withTiming(armed ? 1 : 0,
      { duration: armed ? jarHoldMs : 100, easing: armed ? Easing.linear : Easing.out(Easing.quad) });
  }, [armed, reducedMotion, fill, pressure]);
  useEffect(() => () => { cancelAnimation(fill); cancelAnimation(pressure); }, [fill, pressure]);
  const squeeze = useAnimatedStyle(() => {
    const amount = reducedMotion ? 0 : pressure.value;
    return { transform: [{ scaleX: 1 + amount * 0.04 }, { scaleY: 1 - amount * 0.07 }] };
  });
  const name = displayName(weather);
  return <Pressable accessibilityRole="button" accessibilityLabel={`${name} jar${noTargets ? ', no targets' : ''}`} accessibilityState={{ disabled }}
    accessibilityHint="Reads the odds and asks before it releases"
    accessibilityActions={[{ name: 'activate', label: 'Release' }]} onAccessibilityAction={() => { if (!disabled) onActivate(); }}
    disabled={disabled} onPressIn={onPress} onPressOut={onLetGo} style={[styles.jar, disabled && styles.spent]}>
    <View style={styles.ring}>
      <Animated.View style={[styles.face, squeeze]}>
        <Icon name={weather} size={28} color={armed ? colors.gold : colors.text} />
      </Animated.View>
      <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
        <Group transform={fit.transform}>
          <Path path={path} style="stroke" strokeWidth={2} color={colors.trace} />
          <Path path={path} style="stroke" strokeWidth={4} strokeCap="round" color={colors.gold} start={0} end={fill} />
        </Group>
      </Canvas>
    </View>
    <Label numberOfLines={1} adjustsFontSizeToFit style={styles.jarName}>{name}</Label>
  </Pressable>;
}

/** A row of jars that fire on a 600 ms hold. The owner supplies the odds, so every mode shares one gesture. */
export const JarRack = memo(function JarRack({ title, aside, jars, handId, wind, onWind, disabled, reducedMotion, describe, hint, canRelease, onArm, onRelease }: {
  readonly title: string; readonly aside?: ReactNode; readonly jars: readonly StrikeWeather[];
  readonly handId?: string;
  readonly wind: Wind; readonly onWind?: ((wind: Wind) => void) | undefined; readonly disabled: boolean; readonly reducedMotion: boolean;
  /** Every plant the jar would strike, with its real odds. */
  readonly describe: (weather: StrikeWeather) => string; readonly hint?: string | undefined;
  readonly canRelease?: (weather: StrikeWeather) => boolean;
  readonly onArm: (weather: StrikeWeather | undefined) => void; readonly onRelease: (jar: number) => void;
}) {
  const [armed, setArmed] = useState<number>();
  const recoil = useSharedValue(1);
  const impulse = useAnimatedStyle(() => ({ transform: [{ scale: reducedMotion ? 1 : recoil.value }] }));
  useEffect(() => {
    recoil.value = 1;
    return () => cancelAnimation(recoil);
  }, [recoil, reducedMotion]);
  const release = (index: number) => {
    const weather = jars[index];
    if (!disabled && weather && (canRelease?.(weather) ?? true)) {
      if (!reducedMotion) {
        recoil.value = 0.97;
        recoil.value = withSequence(withTiming(1.025, { duration: 55, easing: Easing.out(Easing.quad) }),
          withTiming(1, { duration: 95, easing: Easing.out(Easing.quad) }));
      }
      onRelease(index);
    }
  };
  const key = handId ?? jars.join();
  const latest = useRef({ jars, onArm, release, key });
  latest.current = { jars, onArm, release, key };
  const hold = useMemo(() => {
    const disarm = () => { setArmed(undefined); latest.current.onArm(undefined); };
    return createJarHold({
      onArm: jar => { setArmed(jar); latest.current.onArm(latest.current.jars[jar]); haptic('select'); },
      onCancel: disarm,
      onRelease: jar => { disarm(); latest.current.release(jar); },
    });
  }, []);
  // A new hand or a closed rack must never fire the jar that used to sit under the finger.
  useEffect(() => { if (disabled) hold.cancel(); }, [disabled, hold]);
  useLayoutEffect(() => () => hold.cancel(), [hold, key]);
  const held = armed === undefined ? undefined : jars[armed];
  return <Animated.View style={impulse}><Surface style={styles.rack}>
    <View style={styles.header}>
      <Label style={styles.title}>{title}</Label>
      <View style={styles.aside}>{aside}</View>
      <Pressable accessibilityRole="button" accessibilityLabel={`Wind from ${compass[wind]}`} accessibilityHint="Turns the wind"
        disabled={!onWind || armed !== undefined} onPress={() => onWind?.(WEATHER.winds[(WEATHER.winds.indexOf(wind) + 1) % WEATHER.winds.length]!)}
        style={styles.wind}>
        <Icon name={windTravelIcon(wind)} size={16} />
        <Label style={styles.windLabel}>from {wind}</Label>
      </Pressable>
    </View>
    <View style={styles.jars}>
      {jars.map((weather, index) => {
        const noTargets = canRelease?.(weather) === false;
        return <Jar key={`${weather}:${index}`} weather={weather} armed={armed === index} reducedMotion={reducedMotion} noTargets={noTargets}
          disabled={disabled || noTargets || (armed !== undefined && armed !== index)}
          onPress={() => hold.press(index)} onLetGo={hold.cancel}
          onActivate={() => Alert.alert(`Release ${displayName(weather)}?`, describe(weather),
            [{ text: 'Keep it', style: 'cancel' }, { text: 'Release', onPress: () => {
              if (latest.current.key === key) latest.current.release(index);
            } }])} />;
      })}
    </View>
    <Body numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.75} muted={!held} style={styles.odds}>
      {held ? describe(held) : hint ?? 'Press & hold a jar to preview strike odds and fire. Release early to keep it. Tap wind to aim.'}
    </Body>
  </Surface></Animated.View>;
});

export function StormRack({ firstFront, racks, nowMs, disabled, note, reducedMotion, wind, onWind, describe, hasTargets, onArm, perform }: {
  readonly firstFront: FirstFrontView | null; readonly racks: readonly StormRackView[]; readonly nowMs: number;
  readonly disabled: boolean; readonly reducedMotion: boolean; readonly wind: Wind; readonly onWind: (wind: Wind) => void;
  readonly describe: (weather: StrikeWeather) => string; readonly onArm: (weather: StrikeWeather | undefined) => void;
  readonly hasTargets: (weather: StrikeWeather) => boolean;
  /** Why the jars are locked, when the player can do something about it. */
  readonly note?: string | undefined; readonly perform: Perform;
}) {
  const rack = racks[0];
  const shared = { wind, onWind, reducedMotion, describe, onArm, canRelease: hasTargets };
  if (firstFront) {
    const readyAt = firstFront.nextJarAtMs ?? 0;
    const cooling = readyAt > nowMs;
    const { handRevision, remaining } = firstFront;
    const noTargets = firstFront.hand.length > 0 && !firstFront.hand.some(hasTargets);
    const discard = () => Alert.alert(`Discard the ${displayName(firstFront.hand[0]!)} jar?`,
      'This uses one jar. Plant a Sprint Seed, wait for it to grow, or turn the wind to try for a strike.',
      [{ text: 'Keep it', style: 'cancel' }, { text: 'Discard', style: 'destructive',
        onPress: () => perform({ type: 'fireFirstFront', jarIndex: 0, handRevision, wind, discard: true }) }]);
    return <JarRack {...shared} title="First Front" jars={firstFront.hand} handId={`first:${handRevision}`} disabled={disabled || cooling}
      hint={note ?? (cooling ? 'Next starter storm jar is filling.' : noTargets ? 'No grown plants in the wind path. Wait for growth or tap wind to aim.' : undefined)}
      aside={<>
        <Body muted style={styles.count}>{remaining === 1 ? 'Last jar' : `${remaining} jars`}</Body>
        {cooling && <Countdown label="Next jar in" endsAtMs={readyAt} nowMs={nowMs} />}
        {noTargets && !disabled && !cooling && <Pressable accessibilityRole="button" accessibilityLabel="Discard empty jar"
          onPress={discard} style={styles.discardIcon}>
          <Icon name="close" size={14} color={colors.muted} />
        </Pressable>}
      </>}
      onRelease={jarIndex => perform({ type: 'fireFirstFront', jarIndex, handRevision, wind })} />;
  }
  if (!rack) return null;
  const { day, rackNumber, handRevision } = rack;
  const noTargets = rack.jars.length > 0 && !rack.jars.some(hasTargets);
  return <JarRack {...shared} title="Storm Rack" jars={rack.jars} handId={`${day}:${rackNumber}:${handRevision}`} disabled={disabled}
    hint={note ?? (noTargets ? 'No grown plants in the wind path. Grow a plant or tap wind to aim.' : undefined)}
    aside={<Body muted style={styles.count}>{racks.length > 1 ? `${racks.length} racks waiting` : 'Saved offline storms'}</Body>}
    onRelease={jarIndex => perform({ type: 'fireStormRack', day, rackNumber, jarIndex, handRevision, wind })} />;
}

const styles = StyleSheet.create({
  rack: { paddingHorizontal: space.sm, paddingVertical: 6, gap: 4, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.brass },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 },
  title: { color: colors.gold },
  aside: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.xs },
  count: { fontSize: 15, flexShrink: 1 },
  wind: { minHeight: 44, minWidth: 72, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, backgroundColor: colors.deep },
  windLabel: { fontSize: 13, letterSpacing: 0.4 },
  jars: { flexDirection: 'row', justifyContent: 'space-evenly', gap: 4 },
  jar: { flex: 1, maxWidth: 92, alignItems: 'center', gap: 2 },
  spent: { opacity: 0.45 },
  ring: { width: ringSize, height: ringSize, alignItems: 'center', justifyContent: 'center' },
  face: { width: ringSize - 10, height: ringSize - 10, alignItems: 'center', justifyContent: 'center', borderRadius: ringSize / 2,
    backgroundColor: colors.deep },
  jarName: { fontSize: 12, letterSpacing: 0.4, color: colors.text },
  odds: { minHeight: 20, fontSize: 14, textAlign: 'center' },
  discardIcon: {
    width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center',
    backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
});
