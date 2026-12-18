import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { haptic } from '../platform/haptics';
import { colors } from '../theme';

/** How far the specimen travels before a release harvests it. */
export const swipeHarvestDistance = 88;
/** The petal burst plays this long before the harvest request goes out. */
export const petalBurstMs = 320;
const petalCount = 9;
const petalTones = ['#f4b6c8', '#ffd98a', '#f7e7c1', '#e98aa6'] as const;

/** A release harvests when it crossed the line, or flicked towards it fast enough (velocity in px/s). */
export function swipeHarvests(dx: number, vx: number): boolean {
  'worklet';
  return dx >= swipeHarvestDistance || (dx >= swipeHarvestDistance / 2 && vx > 800);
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
  const armed = useSharedValue(false);
  const [cut, setCut] = useState(false);
  const latest = useRef({ enabled, onHarvest, reducedMotion });
  latest.current = { enabled, onHarvest, reducedMotion };
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => {
    clearTimeout(timer.current);
    clearTimeout(resetTimer.current);
  }, []);

  const harvest = () => {
    if (cut) return;
    setCut(true);
    haptic('success');
    burst.value = 0;
    burst.value = withTiming(1, { duration: latest.current.reducedMotion ? 1 : 620, easing: Easing.out(Easing.cubic) });
    clearTimeout(timer.current);
    clearTimeout(resetTimer.current);
    timer.current = setTimeout(() => latest.current.onHarvest(), latest.current.reducedMotion ? 0 : petalBurstMs);
    resetTimer.current = setTimeout(() => setCut(false), 1_500);
  };
  const harvestRef = useRef(harvest);
  harvestRef.current = harvest;
  const callbacks = useMemo(() => ({ arm: () => haptic('select'), cut: () => harvestRef.current() }), []);

  // RNGH rather than PanResponder: JS move-responders never claim inside the Sheet's Android Modal.
  // Horizontal only, so the sheet keeps scrolling vertically.
  const pan = useMemo(() => Gesture.Pan().enabled(enabled).activeOffsetX(12).failOffsetY([-14, 14])
    .onBegin(() => { armed.value = false; })
    .onUpdate(event => {
      const travel = Math.max(0, Math.min(event.translationX, swipeHarvestDistance * 1.35));
      shift.value = travel;
      if (!armed.value && travel >= swipeHarvestDistance) {
        armed.value = true;
        scheduleOnRN(callbacks.arm);
      } else if (armed.value && travel < swipeHarvestDistance) armed.value = false;
    })
    .onEnd(event => {
      if (swipeHarvests(event.translationX, event.velocityX)) {
        shift.value = withTiming(0, { duration: 180 });
        scheduleOnRN(callbacks.cut);
      } else shift.value = withSpring(0, { damping: 16, stiffness: 220 });
    })
    .onFinalize((_, success) => { if (!success) shift.value = withSpring(0); }), [enabled, shift, armed, callbacks]);

  const travel = useAnimatedStyle(() => ({
    transform: [{ translateX: shift.value }, { rotate: `${shift.value / swipeHarvestDistance * 6}deg` }],
  }));
  const track = useAnimatedStyle(() => ({ opacity: Math.min(1, shift.value / swipeHarvestDistance) }));

  return <GestureDetector gesture={pan}><View collapsable={false}
    accessible={enabled} accessibilityRole={enabled ? 'adjustable' : undefined}
    accessibilityLabel={enabled ? 'Ready specimen. Swipe right to harvest.' : undefined}
    accessibilityActions={enabled ? [{ name: 'activate', label: 'Harvest' }] : undefined}
    onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'activate') harvest(); }}>
    {enabled && <Animated.View pointerEvents="none" style={[styles.slash, track]} />}
    <Animated.View style={travel}>{children}</Animated.View>
    {cut && !reducedMotion && <View pointerEvents="none" style={styles.burst}>
      {Array.from({ length: petalCount }, (_, index) => <Petal key={index} index={index} burst={burst} />)}
    </View>}
  </View></GestureDetector>;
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
