import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';
import { haptic } from '../platform/haptics';
import { colors } from '../theme';

/** How far the specimen travels before a release harvests it. */
export const swipeHarvestDistance = 88;
/** The petal burst plays this long before the harvest request goes out. */
export const petalBurstMs = 320;
const petalCount = 9;
const petalTones = ['#f4b6c8', '#ffd98a', '#f7e7c1', '#e98aa6'] as const;

/** A release harvests when it crossed the line, or flicked towards it fast enough. */
export function swipeHarvests(dx: number, vx: number): boolean {
  return dx >= swipeHarvestDistance || (dx >= swipeHarvestDistance / 2 && vx > 0.8);
}

/**
 * The shear-slash: drag the ready specimen right to cut it free. It snaps with a haptic and a petal
 * burst. It is never the only way: the footer's Harvest button and the accessibility action do the same.
 */
export function SwipeToHarvest({ enabled, reducedMotion, onHarvest, children }: {
  readonly enabled: boolean; readonly reducedMotion: boolean; readonly onHarvest: () => void; readonly children: ReactNode;
}) {
  const shift = useSharedValue(0);
  const burst = useSharedValue(0);
  const [cut, setCut] = useState(false);
  const armed = useRef(false);
  const latest = useRef({ enabled, onHarvest, reducedMotion });
  latest.current = { enabled, onHarvest, reducedMotion };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const harvest = () => {
    if (cut) return;
    setCut(true);
    haptic('success');
    burst.value = 0;
    burst.value = withTiming(1, { duration: latest.current.reducedMotion ? 1 : 620, easing: Easing.out(Easing.cubic) });
    timer.current = setTimeout(() => latest.current.onHarvest(), latest.current.reducedMotion ? 0 : petalBurstMs);
  };
  const harvestRef = useRef(harvest);
  harvestRef.current = harvest;

  const responder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dx, dy }) => latest.current.enabled && dx > 10 && Math.abs(dx) > Math.abs(dy) * 1.6,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { armed.current = false; },
    onPanResponderMove: (_, { dx }) => {
      const travel = Math.max(0, Math.min(dx, swipeHarvestDistance * 1.35));
      shift.value = travel;
      if (!armed.current && travel >= swipeHarvestDistance) {
        armed.current = true;
        haptic('select');
      } else if (armed.current && travel < swipeHarvestDistance) armed.current = false;
    },
    onPanResponderRelease: (_, { dx, vx }) => {
      if (swipeHarvests(dx, vx)) {
        shift.value = withTiming(0, { duration: 180 });
        harvestRef.current();
      } else shift.value = withSpring(0, { damping: 16, stiffness: 220 });
    },
    onPanResponderTerminate: () => { shift.value = withSpring(0); },
  }), [shift]);

  const travel = useAnimatedStyle(() => ({
    transform: [{ translateX: shift.value }, { rotate: `${shift.value / swipeHarvestDistance * 6}deg` }],
  }));
  const track = useAnimatedStyle(() => ({ opacity: Math.min(1, shift.value / swipeHarvestDistance) }));

  return <View {...(enabled ? responder.panHandlers : {})}
    accessible={enabled} accessibilityRole={enabled ? 'adjustable' : undefined}
    accessibilityLabel={enabled ? 'Ready specimen. Swipe right to harvest.' : undefined}
    accessibilityActions={enabled ? [{ name: 'activate', label: 'Harvest' }] : undefined}
    onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'activate') harvest(); }}>
    {enabled && <Animated.View pointerEvents="none" style={[styles.slash, track]} />}
    <Animated.View style={travel}>{children}</Animated.View>
    {cut && !reducedMotion && <View pointerEvents="none" style={styles.burst}>
      {Array.from({ length: petalCount }, (_, index) => <Petal key={index} index={index} burst={burst} />)}
    </View>}
  </View>;
}

function Petal({ index, burst }: { readonly index: number; readonly burst: SharedValue<number> }) {
  const angle = (index / petalCount) * Math.PI * 2 + (index % 2 ? 0.3 : -0.2);
  const reach = 58 + (index % 3) * 16;
  const style = useAnimatedStyle(() => ({
    opacity: burst.value < 0.05 ? burst.value * 20 : 1 - burst.value,
    transform: [
      { translateX: Math.cos(angle) * reach * burst.value },
      { translateY: Math.sin(angle) * reach * burst.value - 18 * burst.value * burst.value },
      { rotate: `${angle * 57 + burst.value * 220}deg` },
      { scale: 0.6 + burst.value * 0.6 },
    ],
  }));
  return <Animated.View style={[styles.petal, { backgroundColor: petalTones[index % petalTones.length] }, style]} />;
}

const styles = StyleSheet.create({
  slash: { position: 'absolute', left: 8, right: 8, top: '50%', height: 2, borderRadius: 1, backgroundColor: colors.gold },
  burst: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  petal: { position: 'absolute', width: 12, height: 7, borderRadius: 6 },
});
