import type { GeneVariant, Rarity } from '@bloomshock/engine';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing, SensorType, cancelAnimation, useAnimatedSensor, useAnimatedStyle, useSharedValue, withRepeat, withTiming,
} from 'react-native-reanimated';

/** Sheen bands per collectible: iridescent only for Prismatic; genes get a pale pearl sheen in their own pigment. */
export function holoTones(gene: GeneVariant | null | undefined, rarity: Rarity | null | undefined): readonly string[] | null {
  if (rarity === 'prismatic') return ['#ff9ad560', '#9be7ff58', '#fff3a058', '#b9a2ff50'];
  if (gene === 'ghost') return ['#ffffff50', '#e6e1d440', '#cfd6d438'];
  if (gene === 'half_moon') return ['#f4eedf48', '#eae4d540', '#bcd6c238'];
  return null;
}

const standardGravity = 9.81;

/**
 * A tilt-driven holographic sheen over the cloche glass: a few translucent bands that slide as the
 * phone tilts. Plain Views on the UI thread through Reanimated; no shader and no canvas redraw.
 * Without a gravity sensor it sweeps slowly; with reduced motion it rests at the centre.
 */
export function HoloShimmer({ size, tones, reducedMotion }: {
  readonly size: number; readonly tones: readonly string[]; readonly reducedMotion: boolean;
}) {
  const gravity = useAnimatedSensor(SensorType.GRAVITY, { interval: 33 });
  const sweep = useSharedValue(0);
  const available = gravity.isAvailable;
  useEffect(() => {
    if (reducedMotion || available) return;
    sweep.value = withRepeat(withTiming(1, { duration: 3200, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => cancelAnimation(sweep);
  }, [reducedMotion, available, sweep]);
  const span = size * 0.42;
  const style = useAnimatedStyle(() => {
    let tiltX = 0;
    let tiltY = 0;
    if (!reducedMotion) {
      if (available) {
        tiltX = Math.max(-1, Math.min(1, gravity.sensor.value.x / standardGravity * 1.8));
        tiltY = Math.max(-1, Math.min(1, gravity.sensor.value.y / standardGravity - 0.6));
      } else tiltX = sweep.value * 2 - 1;
    }
    return {
      opacity: reducedMotion ? 0.45 : 0.65 + Math.abs(tiltX) * 0.35,
      transform: [{ translateX: -tiltX * span }, { translateY: tiltY * span * 0.25 }, { rotate: '-28deg' }],
    };
  });
  const band = size * 0.055;
  return <View pointerEvents="none" importantForAccessibility="no-hide-descendants"
    style={[styles.glass, { left: size * 0.21, top: size * 0.08, width: size * 0.58, height: size * 0.67,
      borderTopLeftRadius: size * 0.29, borderTopRightRadius: size * 0.29 }]}>
    <Animated.View style={[styles.bands, { width: size * 1.4, height: size * 1.4, left: -size * 0.41, top: -size * 0.36 }, style]}>
      {tones.map((tone, index) => <View key={index} style={{ width: band * (index === 1 ? 1.6 : 1), height: '100%', backgroundColor: tone }} />)}
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  glass: { position: 'absolute', overflow: 'hidden' },
  bands: { position: 'absolute', flexDirection: 'row', justifyContent: 'center', alignItems: 'stretch', gap: 3 },
});
