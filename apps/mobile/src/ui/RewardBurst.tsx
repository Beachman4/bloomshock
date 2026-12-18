import { memo, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming } from 'react-native-reanimated';
import { playCue } from '../audio/manager';
import { haptic } from '../platform/haptics';
import { colors, fonts } from '../theme';
import { CurrencyGlyph } from './index';

export type BurstKind = 'suncoins' | 'dewdrops' | 'appraisal' | 'ticket';

export interface RewardBurstEvent {
  readonly id: number;
  readonly kind: BurstKind;
  readonly amount: number;
  readonly label?: string;
}

type Listener = (event: RewardBurstEvent) => void;
const listeners = new Set<Listener>();
let nextId = 1;

export function emitRewardBurst(input: { kind: BurstKind; amount: number; label?: string; sound?: boolean }) {
  if (input.amount <= 0 && !input.label) return;
  const event: RewardBurstEvent = { id: nextId++, kind: input.kind, amount: input.amount, ...(input.label ? { label: input.label } : {}) };
  if (input.sound !== false) {
    playCue(input.kind === 'suncoins' ? 'harvest_coins' : 'reward_comp');
    haptic('success');
  }
  for (const listener of listeners) listener(event);
}

function BurstParticle({ kind, index, targetX, startX, startY }: {
  readonly kind: BurstKind; readonly index: number; readonly targetX: number; readonly startX: number; readonly startY: number;
}) {
  const x = useSharedValue(startX + (index - 2) * 18);
  const y = useSharedValue(startY + ((index % 3) - 1) * 14);
  const opacity = useSharedValue(0);
  const scale = useSharedValue(0.6);
  useEffect(() => {
    const delay = index * 55;
    opacity.value = withDelay(delay, withSequence(
      withTiming(1, { duration: 120 }),
      withTiming(1, { duration: 480 }),
      withTiming(0, { duration: 180 }),
    ));
    scale.value = withDelay(delay, withSequence(
      withTiming(1.25, { duration: 180, easing: Easing.out(Easing.back(1.5)) }),
      withTiming(0.75, { duration: 600, easing: Easing.in(Easing.cubic) }),
    ));
    x.value = withDelay(delay, withTiming(targetX, { duration: 740, easing: Easing.inOut(Easing.cubic) }));
    y.value = withDelay(delay, withTiming(44, { duration: 740, easing: Easing.in(Easing.cubic) }));
  }, [index, opacity, scale, targetX, x, y]);
  const style = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));
  return <Animated.View pointerEvents="none" style={[styles.particle, style]}>
    {kind === 'ticket'
      ? <Text style={styles.ticketGlyph}>🎟</Text>
      : <Text style={styles.glyph}><CurrencyGlyph kind={kind} /></Text>}
  </Animated.View>;
}

function BurstToast({ event, width, height }: { readonly event: RewardBurstEvent; readonly width: number; readonly height: number }) {
  const opacity = useSharedValue(0);
  const rise = useSharedValue(12);
  useEffect(() => {
    opacity.value = withSequence(
      withTiming(1, { duration: 140 }),
      withDelay(850, withTiming(0, { duration: 260 })),
    );
    rise.value = withTiming(-24, { duration: 1200, easing: Easing.out(Easing.quad) });
  }, [opacity, rise]);
  const style = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ translateY: rise.value }],
  }));
  const targetX = event.kind === 'dewdrops' ? width - 92 : width - 165;
  const startX = width * 0.5;
  const startY = height * 0.48;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {[0, 1, 2, 3, 4].map(index => (
      <BurstParticle key={index} kind={event.kind} index={index} targetX={targetX} startX={startX} startY={startY} />
    ))}
    <Animated.View style={[styles.pill, { top: startY - 36, alignSelf: 'center' }, style]}>
      <Text style={styles.pillText}>
        +{event.amount.toLocaleString()} {event.kind === 'ticket' ? '🎟' : <CurrencyGlyph kind={event.kind} />}
        {event.label ? ` · ${event.label}` : ''}
      </Text>
    </Animated.View>
  </View>;
}

export const RewardBurstOverlay = memo(function RewardBurstOverlay() {
  const { width, height } = useWindowDimensions();
  const [bursts, setBursts] = useState<readonly RewardBurstEvent[]>([]);
  useEffect(() => {
    const onBurst: Listener = event => {
      setBursts(prev => [...prev.slice(-3), event]);
      setTimeout(() => setBursts(prev => prev.filter(item => item.id !== event.id)), 1400);
    };
    listeners.add(onBurst);
    return () => { listeners.delete(onBurst); };
  }, []);
  if (!bursts.length) return null;
  return <View pointerEvents="none" style={styles.overlay}>
    {bursts.map(event => <BurstToast key={event.id} event={event} width={width} height={height} />)}
  </View>;
});

export const RollingCounter = memo(function RollingCounter({ value, style }: {
  readonly value: number;
  readonly style?: import('react-native').TextStyle;
}) {
  const [shown, setShown] = useState(value);
  const current = useRef(value);
  useEffect(() => {
    if (value === current.current) return;
    const from = current.current;
    const diff = value - from;
    const steps = Math.min(12, Math.max(4, Math.abs(diff)));
    let step = 0;
    const timer = setInterval(() => {
      step++;
      if (step >= steps) {
        current.current = value;
        setShown(value);
        clearInterval(timer);
      } else {
        const next = Math.round(from + (diff * step) / steps);
        current.current = next;
        setShown(next);
      }
    }, 28);
    return () => clearInterval(timer);
  }, [value]);
  return <Text numberOfLines={1} style={[styles.counter, style]}>{shown.toLocaleString()}</Text>;
});

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 90, elevation: 90 },
  particle: {
    position: 'absolute', width: 26, height: 26, borderRadius: 13,
    backgroundColor: 'rgba(18, 27, 31, 0.92)', borderWidth: 1, borderColor: colors.gold,
    alignItems: 'center', justifyContent: 'center',
  },
  glyph: { color: colors.gold, fontSize: 15, fontFamily: fonts.label },
  ticketGlyph: { fontSize: 13 },
  pill: {
    position: 'absolute', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 16,
    backgroundColor: 'rgba(10, 16, 20, 0.94)', borderWidth: 1, borderColor: colors.gold,
  },
  pillText: { color: colors.gold, fontFamily: fonts.label, fontSize: 15, fontVariant: ['tabular-nums'] },
  counter: { color: colors.text, fontFamily: fonts.label, fontSize: 14, fontVariant: ['tabular-nums'], includeFontPadding: false },
});
