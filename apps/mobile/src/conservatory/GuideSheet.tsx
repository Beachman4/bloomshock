import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { colors, space } from '../theme';
import { Badge, Body, CurrencyText, Icon, Label, SegmentedTabs, Sheet, Surface, type IconName } from '../ui';
import { guideSections, type GuideTab } from './guide';

const tabs = [
  { key: 'basics', label: 'Basics', icon: 'leaf' },
  { key: 'storms', label: 'Storms', icon: 'lightning' },
  { key: 'raids', label: 'Raids', icon: 'bolt' },
  { key: 'tools', label: 'Tools', icon: 'jar' },
] as const satisfies readonly { key: GuideTab; label: string; icon: 'leaf' | 'lightning' | 'bolt' | 'jar' }[];

const reactionPills: readonly { a: IconName; b: IconName; name: string; effect: string; tone: 'gold' | 'emerald' | 'danger' }[] = [
  { a: 'rain', b: 'lightning', name: 'CONDUCTED', effect: '×1.5 + Arc', tone: 'gold' },
  { a: 'lightning', b: 'blood_moon', name: 'OVERLOAD', effect: '×1.5 + Heavy Reroll', tone: 'gold' },
  { a: 'blood_moon', b: 'aurora', name: 'ECLIPSE', effect: '×2.5 + Frame', tone: 'gold' },
  { a: 'rain', b: 'frost', name: 'GLASSWORT', effect: '🛡 Glass Shell', tone: 'emerald' },
  { a: 'frost', b: 'lightning', name: 'FRACTURE', effect: '⚠ Shatter Risk', tone: 'danger' },
];

export function GuideSheet({ visible, initialTab = 'basics', onClose }: {
  readonly visible: boolean;
  readonly initialTab?: GuideTab;
  readonly onClose: () => void;
}) {
  const [tab, setTab] = useState<GuideTab>(initialTab);
  useEffect(() => {
    if (visible) setTab(initialTab);
  }, [visible, initialTab]);
  const section = guideSections.find(entry => entry.key === tab) ?? guideSections[0]!;
  return <Sheet visible={visible} title="Field Guide" onClose={onClose} scrollCue>
    <SegmentedTabs items={tabs} value={tab} onChange={setTab} />
    {tab === 'storms' && <Surface tone="raised" style={styles.pillBoard}>
      <Label style={styles.heading}>Key Storm Reactions</Label>
      {reactionPills.map(pill => <View key={pill.name} style={styles.pillRow}>
        <View style={styles.pair}>
          <Icon name={pill.a} size={17} color={colors.text} />
          <Body muted style={styles.plus}>+</Body>
          <Icon name={pill.b} size={17} color={colors.text} />
          <Body muted style={styles.plus}>=</Body>
        </View>
        <Label style={styles.reactionName}>{pill.name}</Label>
        <Badge label={pill.effect} tone={pill.tone} />
      </View>)}
    </Surface>}
    <View style={styles.cards}>
      {section.items.map(item => <Surface key={item.heading} tone="raised" style={styles.card}>
        <Label style={styles.heading}><CurrencyText>{item.heading}</CurrencyText></Label>
        <Body style={styles.body}><CurrencyText>{item.body}</CurrencyText></Body>
      </Surface>)}
    </View>
  </Sheet>;
}

const styles = StyleSheet.create({
  pillBoard: { padding: space.sm, gap: 7, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  pillRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  pair: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  plus: { fontSize: 13 },
  reactionName: { flex: 1, fontSize: 12, color: colors.text, letterSpacing: 0.7 },
  cards: { gap: space.sm },
  card: { padding: space.sm, gap: space.xs, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, borderRadius: 6 },
  heading: { color: colors.gold, fontSize: 13 },
  body: { fontSize: 15, lineHeight: 21 },
});
