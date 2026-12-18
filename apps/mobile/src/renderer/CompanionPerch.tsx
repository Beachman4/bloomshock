import { memo, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import { playCue } from '../audio/manager';
import { haptic } from '../platform/haptics';
import { colors, fonts } from '../theme';
import { companionIdleLift, perchFrame, type CompanionMood } from './companion';
import { SpecimenImage } from './SpecimenImage';

export const CompanionPerch = memo(function CompanionPerch({ artId, mood, perkLabel, width, height, archScale, active, reducedMotion }: {
  readonly artId: string; readonly mood: CompanionMood; readonly perkLabel?: string;
  readonly width: number; readonly height: number; readonly archScale: number;
  readonly active: boolean; readonly reducedMotion: boolean;
}) {
  const x = useSharedValue(0);
  const lift = useSharedValue(0);
  const squash = useSharedValue(1);
  const [sparkle, setSparkle] = useState(false);

  useEffect(() => {
    if (!active || reducedMotion) return;
    const ease = Easing.inOut(Easing.quad);
    if (mood === 'idle') {
      lift.value = withRepeat(withSequence(
        withTiming(-companionIdleLift, { duration: 1500, easing: ease }),
        withTiming(0, { duration: 1500, easing: ease }),
      ), -1);
      x.value = withRepeat(withSequence(
        withTiming(0.02, { duration: 2200, easing: ease }),
        withTiming(-0.02, { duration: 2200, easing: ease }),
      ), -1);
    }
    if (mood === 'alert') x.value = withRepeat(withSequence(withTiming(0.035, { duration: 55 }), withTiming(-0.035, { duration: 55 })), -1, true);
    if (mood === 'startled') squash.value = withSequence(withTiming(0.62, { duration: 90 }), withTiming(0.7, { duration: 900 }), withTiming(1, { duration: 360, easing: ease }));
    if (mood === 'delighted') {
      setSparkle(true);
      lift.value = withRepeat(withSequence(withTiming(-0.34, { duration: 170, easing: Easing.out(Easing.quad) }),
        withTiming(0, { duration: 190, easing: Easing.in(Easing.quad) })), 3);
      const t = setTimeout(() => setSparkle(false), 1600);
      return () => {
        clearTimeout(t);
        for (const value of [x, lift, squash]) cancelAnimation(value);
        x.value = 0; lift.value = 0; squash.value = 1;
      };
    }
    return () => {
      for (const value of [x, lift, squash]) cancelAnimation(value);
      x.value = 0;
      lift.value = 0;
      squash.value = 1;
    };
  }, [mood, active, reducedMotion, x, lift, squash]);

  const onPet = () => {
    playCue('ui_tap');
    haptic('select');
    setSparkle(true);
    if (!reducedMotion) {
      lift.value = withSequence(
        withTiming(-0.38, { duration: 150, easing: Easing.out(Easing.quad) }),
        withTiming(0, { duration: 200, easing: Easing.in(Easing.quad) }),
      );
      squash.value = withSequence(
        withTiming(1.08, { duration: 120 }),
        withTiming(1, { duration: 180 }),
      );
    }
    setTimeout(() => setSparkle(false), 1800);
  };

  const { size, left, top } = perchFrame(width, height, archScale);
  const motion = useAnimatedStyle(() => {
    const breath = active && !reducedMotion && mood === 'idle' ? Math.max(0, -lift.value / companionIdleLift) * 0.018 : 0;
    const scaleY = squash.value + breath;
    return { transform: [{ translateX: x.value * size }, { translateY: lift.value * size + (1 - scaleY) * size / 2 },
      { scaleX: 1 - breath }, { scaleY }] };
  });
  return <Animated.View style={[styles.perch, { left, top, width: size, height: size }, motion]}>
    <Pressable accessibilityRole="button" accessibilityLabel="Pet your perched companion" onPress={onPet} style={styles.hit}>
      <SpecimenImage artId={artId} size={size} />
      {sparkle && <View pointerEvents="none" style={styles.bubble}>
        <Text numberOfLines={1} style={styles.bubbleText}>{perkLabel ? `✦ ${perkLabel}` : '✦ Happy!'}</Text>
      </View>}
    </Pressable>
  </Animated.View>;
});

const styles = StyleSheet.create({
  perch: { position: 'absolute', zIndex: 5 },
  hit: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  bubble: {
    position: 'absolute', bottom: -16, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8,
    backgroundColor: 'rgba(12, 20, 24, 0.92)', borderWidth: 1, borderColor: colors.gold,
  },
  bubbleText: { color: colors.gold, fontFamily: fonts.label, fontSize: 10, includeFontPadding: false },
});
