import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { heartbeatHaptic } from '../platform/haptics';
import { Body, Button, CurrencyText } from '../ui';
import { colors, space } from '../theme';
import { useReducedMotion } from './preferences';
import { needsHeartbeat } from './risk';

export function HarvestHold({ onHarvest, onHold, harvestDisabled, holdDisabled, bed, harvestNote, holdNote, holdLabel = 'Hold',
  shatterPercent = 0 }: {
  onHarvest: () => void; onHold: () => void;
  harvestDisabled?: boolean; holdDisabled?: boolean; bed?: number | undefined;
  harvestNote?: string; holdNote?: string; holdLabel?: string;
  /** The real chance of losing the plant, so 0 behind a Glass Shell. */
  shatterPercent?: number;
}) {
  const hasNotes = Boolean(harvestNote || holdNote);
  const heartbeat = useHeartbeat(needsHeartbeat(shatterPercent));
  const harvest = <Button fill={!hasNotes} compact cue={false} icon="leaf" variant="primary" label="Harvest" disabled={harvestDisabled ?? false}
    accessibilityLabel={bed === undefined ? 'Harvest' : 'Harvest Bed ' + bed} onPress={onHarvest} />;
  const hold = <Animated.View style={[!hasNotes && styles.hold, heartbeat]}>
    <Button fill={!hasNotes} compact icon="bolt" variant="risk" label={holdLabel} disabled={holdDisabled ?? false}
      accessibilityLabel={bed === undefined ? holdLabel : holdLabel + ' Bed ' + bed} onPress={onHold} />
  </Animated.View>;
  return <View style={styles.actions}>{hasNotes ? <>
    <View style={styles.choice}>{harvestNote && <Body style={styles.note}><CurrencyText>{harvestNote}</CurrencyText></Body>}{harvest}</View>
    <View style={styles.choice}>{holdNote && <Body style={styles.note}><CurrencyText>{holdNote}</CurrencyText></Body>}{hold}</View>
  </> : <>{harvest}{hold}</>}</View>;
}

/** One 0.8 s double beat when the choice appears. */
function useHeartbeat(active: boolean) {
  const reducedMotion = useReducedMotion();
  const pulse = useSharedValue(0);
  useEffect(() => {
    if (!active) return;
    const cancel = heartbeatHaptic();
    if (!reducedMotion) {
      pulse.value = withSequence(withTiming(0.7, { duration: 90 }), withTiming(0, { duration: 160 }),
        withTiming(1, { duration: 90 }), withTiming(0, { duration: 460 }));
    }
    return () => { cancel(); cancelAnimation(pulse); pulse.value = 0; };
  }, [active, reducedMotion, pulse]);
  return useAnimatedStyle(() => ({ transform: [{ scale: 1 + pulse.value * 0.06 }] }));
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', gap: space.sm },
  hold: { flex: 1 },
  choice: { flex: 1, gap: space.xs, justifyContent: 'flex-end' },
  note: { color: colors.text, fontSize: 14, textAlign: 'center' },
});
