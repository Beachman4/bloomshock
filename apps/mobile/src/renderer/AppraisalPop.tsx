import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { colors, fonts } from '../theme';
import { appraisalPopLayout } from './appraisal-layout';
import type { Point } from './storm-geometry';
import type { CanvasPop } from './types';

const tones = { gold: colors.gold, teal: colors.cyan, crimson: colors.crimson, crystal: '#C9F3FF' };

export function AppraisalPop({ pop, anchor, width, height, column, reducedMotion }: {
  pop: CanvasPop; anchor: Point; width: number; height: number; reducedMotion: boolean;
  column?: { x: number; width: number } | undefined;
}) {
  const compact = column !== undefined;
  const overshoot = pop.tone === 'crystal' ? 0.5 : 0.16;
  const progress = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    progress.value = reducedMotion ? 1 : 0;
    if (!reducedMotion) progress.value = withTiming(1, { duration: 920 });
    return () => cancelAnimation(progress);
  }, [progress, reducedMotion]);
  const animation = useAnimatedStyle(() => {
    const t = progress.value;
    return { opacity: t < 0.18 ? Math.min(1, 0.24 + t * 7) : 1 - (t - 0.18) * 0.24,
      transform: [{ translateY: 5 * (1 - t) }, { scale: compact ? Math.min(1, 0.8 + t) :
        t < 0.24 ? 0.72 + t * 1.55 : 1 + (1 - t) ** 2 * overshoot }] };
  });
  const { text, height: pillHeight, ...layout } = appraisalPopLayout(pop.text, anchor, width, height, column);
  return <Animated.Text pointerEvents="none" accessible accessibilityLabel={pop.text}
    maxFontSizeMultiplier={1.3} numberOfLines={1}
    style={[styles.pop, compact && styles.compact, layout, { minHeight: pillHeight, color: tones[pop.tone ?? 'gold'] }, animation]}>
    {text}
  </Animated.Text>;
}

/** Running total for the cascade. It only counts gains the weight reveal already allows. */
export function CascadeTotal({ total }: { total: number }) {
  const amount = total.toLocaleString();
  return <Animated.Text pointerEvents="none" accessible accessibilityLabel={`Storm total, plus ${amount} Trophy Appraisal`}
    maxFontSizeMultiplier={1.3} numberOfLines={1} style={styles.total}>{'✦ +' + amount}</Animated.Text>;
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
