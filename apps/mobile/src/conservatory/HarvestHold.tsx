import { StyleSheet, View } from 'react-native';
import { Button } from '../ui';
import { space } from '../theme';

export function HarvestHold({ onHarvest, onHold, harvestDisabled, holdDisabled, bed }: {
  onHarvest: () => void; onHold: () => void;
  harvestDisabled?: boolean; holdDisabled?: boolean; bed?: number | undefined;
}) {
  return <View style={styles.actions}>
    <Button fill compact icon="leaf" variant="primary" label="Harvest" disabled={harvestDisabled ?? false}
      accessibilityLabel={bed === undefined ? 'Harvest' : 'Harvest Bed ' + bed} onPress={onHarvest} />
    <Button fill compact icon="bolt" variant="risk" label="Hold" disabled={holdDisabled ?? false}
      accessibilityLabel={bed === undefined ? 'Hold' : 'Hold Bed ' + bed} onPress={onHold} />
  </View>;
}

const styles = StyleSheet.create({ actions: { flexDirection: 'row', gap: space.sm } });
