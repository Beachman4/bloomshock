import { StyleSheet, View } from 'react-native';
import { Body, Button, CurrencyText } from '../ui';
import { colors, space } from '../theme';

export function HarvestHold({ onHarvest, onHold, harvestDisabled, holdDisabled, bed, harvestNote, holdNote }: {
  onHarvest: () => void; onHold: () => void;
  harvestDisabled?: boolean; holdDisabled?: boolean; bed?: number | undefined;
  harvestNote?: string; holdNote?: string;
}) {
  const hasNotes = Boolean(harvestNote || holdNote);
  const harvest = <Button fill={!hasNotes} compact cue={false} icon="leaf" variant="primary" label="Harvest" disabled={harvestDisabled ?? false}
    accessibilityLabel={bed === undefined ? 'Harvest' : 'Harvest Bed ' + bed} onPress={onHarvest} />;
  const hold = <Button fill={!hasNotes} compact icon="bolt" variant="risk" label="Hold" disabled={holdDisabled ?? false}
    accessibilityLabel={bed === undefined ? 'Hold' : 'Hold Bed ' + bed} onPress={onHold} />;
  return <View style={styles.actions}>{hasNotes ? <>
    <View style={styles.choice}>{harvestNote && <Body style={styles.note}><CurrencyText>{harvestNote}</CurrencyText></Body>}{harvest}</View>
    <View style={styles.choice}>{holdNote && <Body style={styles.note}><CurrencyText>{holdNote}</CurrencyText></Body>}{hold}</View>
  </> : <>{harvest}{hold}</>}</View>;
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', gap: space.sm },
  choice: { flex: 1, gap: space.xs, justifyContent: 'flex-end' },
  note: { color: colors.text, fontSize: 14, textAlign: 'center' },
});
