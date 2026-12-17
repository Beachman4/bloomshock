import { useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { playCue } from '../audio/manager';
import { storage } from '../platform/native-storage';
import { colors, space } from '../theme';
import { Body, Button, Label, Title } from '../ui';
import { advanceGardenTour, gardenTourStops, readGardenTour, showGardenTour } from './tour';

export function GardenTour({ tabNames, barHeight, bottomInset }: {
  tabNames: readonly string[]; barHeight: number; bottomInset: number;
}) {
  const [state, setState] = useState(() => readGardenTour(storage));
  const { width } = useWindowDimensions();
  if (!showGardenTour(state, true)) return null;
  const stop = gardenTourStops[state];
  const tabWidth = width / tabNames.length;
  const tabStart = tabNames.indexOf(stop.tab) * tabWidth;
  const cardWidth = Math.min(width - 2 * space.md, 320);
  const tabCenter = tabStart + tabWidth / 2;
  const cardStart = Math.max(space.md, Math.min(tabCenter - cardWidth / 2, width - cardWidth - space.md));
  const advance = (action: 'next' | 'skip') => {
    const next = advanceGardenTour(storage, action);
    if (next === state) return;
    if (showGardenTour(next, true)) playCue('ftue_reveal');
    else playCue('ui_tap');
    setState(next);
  };
  return <View style={styles.overlay} pointerEvents="box-none" accessibilityViewIsModal>
    <View importantForAccessibility="no" style={[styles.scrim, { bottom: barHeight }]} />
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants"
      style={[styles.highlight, { start: tabStart + 3, width: tabWidth - 6, bottom: bottomInset + 3, height: barHeight - bottomInset - 6 }]} />
    <View style={[styles.card, { start: cardStart, width: cardWidth, bottom: barHeight + 10 }]}>
      <View style={styles.heading}>
        <Title accessibilityLiveRegion="polite" style={styles.title}>{stop.title}</Title>
        <Label accessibilityLabel={`Tour stop ${state + 1} of ${gardenTourStops.length}`} style={styles.progress}>
          {state + 1}/{gardenTourStops.length}
        </Label>
      </View>
      <Body>{stop.description}</Body>
      <View style={styles.actions}>
        <Button fill compact cue={false} label="Skip" variant="secondary" onPress={() => advance('skip')} />
        <Button fill compact cue={false} label={state + 1 === gardenTourStops.length ? 'Done' : 'Next'} onPress={() => advance('next')} />
      </View>
    </View>
    <View pointerEvents="none" importantForAccessibility="no"
      style={[styles.pointer, { start: tabCenter - 8, bottom: barHeight + 2 }]} />
  </View>;
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 2 },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: '#05080BBA' },
  highlight: { position: 'absolute', borderWidth: 1, borderColor: colors.gold, borderRadius: 7 },
  card: { position: 'absolute', padding: space.md, gap: space.sm, borderWidth: 1, borderColor: colors.brass,
    backgroundColor: colors.deep, borderRadius: 8 },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.sm },
  title: { fontSize: 25, flexShrink: 1 },
  progress: { color: colors.gold, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', gap: space.sm },
  pointer: { position: 'absolute', width: 16, height: 16, transform: [{ rotate: '45deg' }],
    backgroundColor: colors.deep, borderEndWidth: 1, borderBottomWidth: 1, borderColor: colors.brass },
});
