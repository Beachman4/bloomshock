import { memo, useEffect } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import { companionIdleLift, perchFrame, type CompanionMood } from './companion';
import { SpecimenImage } from './SpecimenImage';

/** Decoration only. It reads the cascade and changes nothing in the game. */
export const CompanionPerch = memo(function CompanionPerch({ artId, mood, width, height, archScale, active, reducedMotion }: {
  readonly artId: string; readonly mood: CompanionMood; readonly width: number; readonly height: number; readonly archScale: number;
  readonly active: boolean; readonly reducedMotion: boolean;
}) {
  const x = useSharedValue(0);
  const lift = useSharedValue(0);
  const squash = useSharedValue(1);
  useEffect(() => {
    if (!active || reducedMotion) return;
    const ease = Easing.inOut(Easing.quad);
    if (mood === 'idle') lift.value = withRepeat(withSequence(withTiming(-companionIdleLift, { duration: 1500, easing: ease }),
      withTiming(0, { duration: 1500, easing: ease })), -1);
    if (mood === 'alert') x.value = withRepeat(withSequence(withTiming(0.035, { duration: 55 }), withTiming(-0.035, { duration: 55 })), -1, true);
    if (mood === 'startled') squash.value = withSequence(withTiming(0.62, { duration: 90 }), withTiming(0.7, { duration: 900 }), withTiming(1, { duration: 360, easing: ease }));
    if (mood === 'delighted') lift.value = withRepeat(withSequence(withTiming(-0.34, { duration: 170, easing: Easing.out(Easing.quad) }),
      withTiming(0, { duration: 190, easing: Easing.in(Easing.quad) })), 3);
    return () => {
      for (const value of [x, lift, squash]) cancelAnimation(value);
      x.value = 0;
      lift.value = 0;
      squash.value = 1;
    };
  }, [mood, active, reducedMotion, x, lift, squash]);
  const { size, left, top } = perchFrame(width, height, archScale);
  const motion = useAnimatedStyle(() => {
    const breath = active && !reducedMotion && mood === 'idle' ? Math.max(0, -lift.value / companionIdleLift) * 0.018 : 0;
    const scaleY = squash.value + breath;
    return { transform: [{ translateX: x.value * size }, { translateY: lift.value * size + (1 - scaleY) * size / 2 },
      { scaleX: 1 - breath }, { scaleY }] };
  });
  return <Animated.View pointerEvents="none" style={[styles.perch, { left, top, width: size, height: size }, motion]}>
    <SpecimenImage artId={artId} size={size} />
  </Animated.View>;
});

const styles = StyleSheet.create({ perch: { position: 'absolute' } });
