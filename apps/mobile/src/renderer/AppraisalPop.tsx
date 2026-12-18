import { useLayoutEffect, useRef } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { cancelAnimation, Easing, Extrapolation, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { colors, fonts } from '../theme';
import { appraisalPopLayout } from './appraisal-layout';
import type { Point } from './storm-geometry';
import type { CanvasPop } from './types';

const tones = { gold: colors.gold, teal: colors.cyan, crimson: colors.crimson, crystal: '#C9F3FF' };

export function AppraisalPop({ pop, anchor, width, height, column, reducedMotion, preview }: {
  pop: CanvasPop; anchor: Point; width: number; height: number; reducedMotion: boolean;
  preview: boolean;
  column?: { x: number; width: number } | undefined;
}) {
  const compact = column !== undefined;
  const animation = useGainEntrance(reducedMotion || preview, compact);
  const { text, height: pillHeight, ...layout } = appraisalPopLayout(pop.text, anchor, width, height, column);
  return <Animated.Text pointerEvents="none" accessible accessibilityLabel={pop.text}
    maxFontSizeMultiplier={1.3} numberOfLines={1}
    style={[styles.pop, compact && styles.compact, layout, { minHeight: pillHeight, color: tones[pop.tone ?? 'gold'] }, animation]}>
    {text}
  </Animated.Text>;
}

export function useGainEntrance(staticMotion: boolean, compact = false) {
  const progress = useSharedValue(0);
  useLayoutEffect(() => {
    progress.value = 0;
    if (!staticMotion) progress.value = withTiming(220, { duration: 220, easing: Easing.linear });
    return () => cancelAnimation(progress);
  }, [progress, staticMotion]);
  return useAnimatedStyle(() => {
    const ms = staticMotion ? 220 : progress.value;
    const knots = [0, 67, 133, 220];
    return { opacity: interpolate(ms, [0, 33], [0.8, 1], Extrapolation.CLAMP),
      transform: [{ translateY: interpolate(ms, knots, [4, 0, 1, 0]) },
        { scale: interpolate(ms, knots, compact ? [0.86, 1, 0.96, 1] : [0.86, 1.08, 0.98, 1]) }] };
  });
}

export function useTotalPulse(total: number, reducedMotion: boolean) {
  const progress = useSharedValue(0);
  const previous = useRef(0);
  useLayoutEffect(() => {
    const changed = total !== previous.current;
    previous.current = total;
    progress.value = 0;
    if (changed && !reducedMotion && total > 0) progress.value = withTiming(150, { duration: 150, easing: Easing.linear });
    return () => cancelAnimation(progress);
  }, [progress, reducedMotion, total]);
  return useAnimatedStyle(() => ({
    transform: [{ scale: reducedMotion ? 1 : interpolate(progress.value, [0, 50, 150], [1, 1.045, 1]) }],
  }));
}

/** Running total for the cascade. It only counts gains the weight reveal already allows. */
export function CascadeTotal({ total, reducedMotion }: { total: number; reducedMotion: boolean }) {
  const amount = total.toLocaleString();
  const animation = useTotalPulse(total, reducedMotion);
  return <Animated.Text pointerEvents="none" accessible accessibilityLabel={`Storm total, plus ${amount} Trophy value`}
    maxFontSizeMultiplier={1.3} numberOfLines={1} style={[styles.total, animation]}>{'✦ +' + amount}</Animated.Text>;
}

const styles = StyleSheet.create({
  total: { position: 'absolute', top: 8, alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 3, color: colors.gold,
    fontFamily: fonts.label, fontSize: 24, fontVariant: ['tabular-nums'], backgroundColor: '#100e0aeb', borderWidth: 1,
    borderColor: colors.gold, borderRadius: 16 },
  pop: { position: 'absolute', textAlign: 'center', fontFamily: fonts.label, fontSize: 28,
    backgroundColor: '#100e0aeb', borderWidth: 1, borderColor: colors.brass, borderRadius: 20,
    textShadowColor: '#e5bc7480', textShadowRadius: 7, textShadowOffset: { width: 0, height: 0 } },
  compact: { includeFontPadding: false, paddingVertical: 2, textShadowRadius: 2, fontVariant: ['tabular-nums'] },
});
