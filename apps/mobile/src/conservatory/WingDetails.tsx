import { Canvas, Group, Picture } from '@shopify/react-native-skia';
import { memo, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { recordPicture } from '../renderer/artwork';
import { useCanvasFit } from '../renderer/canvas-fit';
import { drawWing, drawWingTrim } from '../renderer/wing-art';
import { wingIds, type WingId } from '../renderer/wing-ironwork';
import { colors, space } from '../theme';
import { Badge, Body, Button, Label, Surface } from '../ui';
import { emitMilestone } from '../ui/MilestoneBanner';
import { putUpWing, useWings } from './useWings';
import { wingCount, wings, wingUnlocked } from './wings';

const previewW = 86;
const previewH = 112;

const WingPreview = memo(function WingPreview({ wing }: { readonly wing: WingId }) {
  const fit = useCanvasFit(previewW, previewH);
  const picture = useMemo(() => recordPicture(previewW, previewH, canvas => {
    drawWing(canvas, previewW, previewH, 1, wing);
    drawWingTrim(canvas, previewW, previewH, 1, wing);
  }), [wing]);
  return <View style={styles.previewBox}>
    <Canvas style={styles.previewCanvas}>
      <Group transform={fit.transform}>
        <Picture picture={picture} />
      </Group>
    </Canvas>
  </View>;
});

export function WingDetails({ account }: { readonly account: string }) {
  const progress = useWings(account);
  return <>
    <Body muted style={styles.lead}>Compare and equip bespoke glasshouse arches earned through mastery. Cosmetic only.</Body>
    {wingIds.map(wing => {
      const { name, look, task, goal } = wings[wing];
      const up = progress.chosen === wing;
      const open = up || wingUnlocked(progress, wing);
      const count = wingCount(progress, wing);
      return <Surface key={wing} tone={up ? 'raised' : 'panel'} style={[styles.wing, up && styles.up]}>
        <View style={styles.row}>
          <WingPreview wing={wing} />
          <View style={styles.copy}>
            <View style={styles.heading}>
              <Label style={[styles.fill, up && styles.gold]}>{name}</Label>
              <Badge label={up ? 'Equipped' : open ? 'Unlocked' : `${count}/${goal}`}
                tone={up ? 'gold' : open ? 'emerald' : 'neutral'} />
            </View>
            <Body muted style={styles.look}>{look}</Body>
            {open ? <Button compact label={up ? 'Remove Wing' : 'Equip Wing'}
              accessibilityLabel={`${up ? 'Take down' : 'Put up'} ${name}`}
              variant={up ? 'secondary' : 'primary'} onPress={() => {
                putUpWing(account, up ? undefined : wing);
                if (!up) emitMilestone({ title: `${name} Equipped`, subtitle: 'Your glasshouse arch gleams anew', icon: 'dome' });
              }} /> : <Body style={styles.task}>{task} to unlock.</Body>}
          </View>
        </View>
      </Surface>;
    })}
  </>;
}

const styles = StyleSheet.create({
  lead: { fontSize: 14, lineHeight: 19 },
  wing: { padding: space.sm, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  up: { borderColor: colors.gold, borderWidth: 1.5 },
  row: { flexDirection: 'row', gap: space.sm, alignItems: 'center' },
  previewBox: {
    width: previewW, height: previewH, borderRadius: 8, overflow: 'hidden',
    backgroundColor: '#0b1018', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass, flexShrink: 0,
  },
  previewCanvas: { width: previewW, height: previewH },
  copy: { flex: 1, minWidth: 0, gap: 6 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  fill: { flex: 1 },
  gold: { color: colors.gold },
  look: { fontSize: 13, lineHeight: 18 },
  task: { fontSize: 13, color: colors.brass },
});
