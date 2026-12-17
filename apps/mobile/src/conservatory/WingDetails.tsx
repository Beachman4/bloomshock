import { StyleSheet, View } from 'react-native';
import { wingIds } from '../renderer/wing-ironwork';
import { colors, space } from '../theme';
import { Body, Button, Icon, Label, Surface } from '../ui';
import { putUpWing, useWings } from './useWings';
import { wingCount, wings, wingUnlocked } from './wings';

export function WingDetails({ account }: { readonly account: string }) {
  const progress = useWings(account);
  return <>
    <Body muted>Earn a new look for your glasshouse. Wings are only for show.</Body>
    {wingIds.map(wing => {
      const { name, look, task, goal } = wings[wing];
      const up = progress.chosen === wing;
      const open = up || wingUnlocked(progress, wing);
      return <Surface key={wing} tone={up ? 'raised' : 'panel'} style={[styles.wing, up && styles.up]}>
        <View style={styles.heading}>
          <Icon name={open ? 'dome' : 'shield'} color={open ? colors.gold : colors.muted} />
          <Label style={styles.fill}>{name}</Label>
          {!open && <Body muted>{wingCount(progress, wing)}/{goal}</Body>}
        </View>
        <Body muted>{look}</Body>
        {open ? <Button compact label={up ? 'Take it down' : 'Put it up'} accessibilityLabel={`${up ? 'Take down' : 'Put up'} ${name}`}
          variant={up ? 'secondary' : 'primary'} onPress={() => putUpWing(account, up ? undefined : wing)} /> : <Body>{task} to unlock it.</Body>}
      </Surface>;
    })}
  </>;
}

const styles = StyleSheet.create({
  wing: { padding: space.sm, gap: space.xs, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  up: { borderColor: colors.gold },
  heading: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  fill: { flex: 1 },
});
