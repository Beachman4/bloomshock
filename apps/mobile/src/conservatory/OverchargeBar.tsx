import { memo, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import { STRIKE_MATH } from '@bloomshock/engine';
import { colors, fonts } from '../theme';

/** Display multiplier for a chained storm. Presentation only: payouts come from the engine, never from this bar. */
export function overchargeLabel(chain: number) {
  return `×${(1 + 0.5 * Math.max(0, chain - 1)).toFixed(1)}`;
}

/**
 * Balatro-style ticking OVERCHARGED bar that lights when 2+ reactions chain in a single storm.
 * The number ticks up through each step instead of jumping, and the frame bumps on every new link.
 */
export const OverchargeBar = memo(function OverchargeBar({ chain, reducedMotion }: { chain: number; reducedMotion: boolean }) {
  const [shown, setShown] = useState(chain);
  const timer = useRef<ReturnType<typeof setInterval>>(undefined);
  const bump = useSharedValue(1);
  const fill = useSharedValue(0);
  useEffect(() => {
    clearInterval(timer.current);
    if (reducedMotion || chain <= shown) { setShown(chain); return; }
    timer.current = setInterval(() => setShown(value => {
      if (value >= chain) { clearInterval(timer.current); return value; }
      return value + 1;
    }), 90);
    return () => clearInterval(timer.current);
    // Ticks run from the last shown value to the new chain length.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, reducedMotion]);
  useEffect(() => {
    fill.value = reducedMotion ? Math.min(1, shown / STRIKE_MATH.maxGoodReactions)
      : withTiming(Math.min(1, shown / STRIKE_MATH.maxGoodReactions), { duration: 160 });
    if (!reducedMotion) bump.value = withSequence(withTiming(1.16, { duration: 70 }), withSpring(1, { damping: 9, stiffness: 260 }));
  }, [shown, reducedMotion, bump, fill]);
  const frame = useAnimatedStyle(() => ({ transform: [{ scale: bump.value }] }));
  const bar = useAnimatedStyle(() => ({ width: `${Math.round(fill.value * 100)}%` }));
  if (chain < 2) return null;
  return <Animated.View pointerEvents="none" accessibilityRole="text" accessibilityLabel={`Overcharged, ${chain} reactions chained`}
    style={[styles.wrap, frame]}>
    <View style={styles.row}>
      <Text style={styles.title}>OVERCHARGED</Text>
      <Text style={styles.multiplier}>{overchargeLabel(shown)}</Text>
    </View>
    <View style={styles.track}><Animated.View style={[styles.fill, bar]} /></View>
    <Text style={styles.caption}>{shown} reactions chained</Text>
  </Animated.View>;
});

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute', top: 44, alignSelf: 'center', minWidth: 188, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10,
    backgroundColor: 'rgba(16, 10, 40, 0.9)', borderWidth: 1.5, borderColor: '#79cffa', gap: 3, alignItems: 'stretch',
    shadowColor: '#59dcff', shadowOpacity: 0.8, shadowRadius: 12, elevation: 8,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 10 },
  title: { color: '#effcff', fontFamily: fonts.label, fontSize: 14, letterSpacing: 2, includeFontPadding: false },
  multiplier: { color: colors.gold, fontFamily: fonts.label, fontSize: 20, fontVariant: ['tabular-nums'], includeFontPadding: false },
  track: { height: 6, borderRadius: 3, backgroundColor: '#1c2148', overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: '#59dcff' },
  caption: { color: '#a9c8f5', fontFamily: fonts.label, fontSize: 10, letterSpacing: 0.6, textAlign: 'center', includeFontPadding: false },
});
