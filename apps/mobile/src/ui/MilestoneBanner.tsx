import { memo, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { playCue } from '../audio/manager';
import { haptic } from '../platform/haptics';
import { colors, space } from '../theme';
import { Body, Icon, Label, type IconName } from './index';

export interface MilestoneEvent {
  readonly id: number;
  readonly title: string;
  readonly subtitle?: string;
  readonly icon?: IconName;
}

type Listener = (event: MilestoneEvent) => void;
const listeners = new Set<Listener>();
let nextMilestoneId = 1;

export function emitMilestone(input: { title: string; subtitle?: string; icon?: IconName; sound?: boolean }) {
  const event: MilestoneEvent = { id: nextMilestoneId++, title: input.title, ...(input.subtitle ? { subtitle: input.subtitle } : {}), icon: input.icon ?? 'trophy' };
  if (input.sound !== false) {
    playCue('reward_comp');
    haptic('success');
  }
  for (const listener of listeners) listener(event);
}

function BannerCard({ event, top }: { readonly event: MilestoneEvent; readonly top: number }) {
  const opacity = useSharedValue(0);
  const shift = useSharedValue(-22);
  useEffect(() => {
    opacity.value = withSequence(
      withTiming(1, { duration: 180, easing: Easing.out(Easing.quad) }),
      withDelay(1500, withTiming(0, { duration: 260 })),
    );
    shift.value = withSequence(
      withTiming(0, { duration: 200, easing: Easing.out(Easing.back(1.2)) }),
      withDelay(1500, withTiming(-16, { duration: 240 })),
    );
  }, [opacity, shift]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ translateY: shift.value }] }));
  return <Animated.View pointerEvents="none" style={[styles.banner, { top: top + 54 }, style]}>
    <View style={styles.crest}>
      <Icon name={event.icon ?? 'trophy'} size={20} color={colors.obsidian} />
    </View>
    <View style={styles.copy}>
      <Label style={styles.title} numberOfLines={1}>{event.title}</Label>
      {event.subtitle ? <Body style={styles.subtitle} numberOfLines={1}>{event.subtitle}</Body> : null}
    </View>
  </Animated.View>;
}

export const MilestoneBannerOverlay = memo(function MilestoneBannerOverlay() {
  const { top } = useSafeAreaInsets();
  const [current, setCurrent] = useState<MilestoneEvent>();
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const onEvent: Listener = event => {
      setCurrent(event);
      const timer = setTimeout(() => setCurrent(prev => prev?.id === event.id ? undefined : prev), 2000);
      timers.push(timer);
    };
    listeners.add(onEvent);
    return () => {
      listeners.delete(onEvent);
      for (const timer of timers) clearTimeout(timer);
    };
  }, []);
  if (!current) return null;
  return <View pointerEvents="none" style={styles.overlay}>
    <BannerCard key={current.id} event={current} top={top} />
  </View>;
});

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 95, elevation: 95 },
  banner: {
    position: 'absolute', left: space.md, right: space.md, flexDirection: 'row', alignItems: 'center', gap: space.sm,
    paddingHorizontal: space.md, paddingVertical: 10, borderRadius: 10,
    backgroundColor: 'rgba(14, 22, 26, 0.96)', borderWidth: 1.5, borderColor: colors.gold,
    shadowColor: colors.gold, shadowOpacity: 0.45, shadowRadius: 10, shadowOffset: { width: 0, height: 2 },
  },
  crest: {
    width: 34, height: 34, borderRadius: 17, backgroundColor: colors.gold,
    alignItems: 'center', justifyContent: 'center',
  },
  copy: { flex: 1, minWidth: 0, gap: 1 },
  title: { color: colors.gold, fontSize: 13, letterSpacing: 1.1 },
  subtitle: { color: colors.text, fontSize: 14 },
});
