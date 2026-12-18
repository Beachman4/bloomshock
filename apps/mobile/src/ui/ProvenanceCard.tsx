import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, fonts } from '../theme';
import { GeneBadge } from './GeneBadge';
import { provenanceLines, type Provenance } from './provenance';

export { kg, provenanceLines, type Provenance } from './provenance';

/** Victorian Naturalist provenance card stamped on cloches, Museum details, auction listings and share cards. */
export const ProvenanceCard = memo(function ProvenanceCard({ card, compact = false }: { card: Provenance; compact?: boolean }) {
  const lines = provenanceLines(card);
  return <View accessibilityRole="summary" accessibilityLabel={'Provenance. ' + lines.map(([k, v]) => `${k}: ${v}`).join('. ')}
    style={[styles.card, compact && styles.compact]}>
    <View style={styles.header}>
      <Text style={styles.kicker}>SPECIMEN PROVENANCE</Text>
      {card.gene && <GeneBadge gene={card.gene} compact latin={!compact} />}
    </View>
    <View style={styles.rule} />
    {lines.map(([label, value]) => <View key={label} style={styles.row}>
      <Text style={styles.label} numberOfLines={1}>{label}</Text>
      <View style={styles.leader} />
      <Text style={styles.value} numberOfLines={1}>{value}</Text>
    </View>)}
  </View>;
});

const styles = StyleSheet.create({
  card: { backgroundColor: '#eadfc6', borderRadius: 4, borderWidth: 1, borderColor: '#8c6b3d', padding: 10, gap: 3,
    shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 6, elevation: 3 },
  compact: { padding: 7, gap: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  kicker: { color: '#4a3820', fontFamily: fonts.label, fontSize: 10, letterSpacing: 2, includeFontPadding: false },
  rule: { height: 1, backgroundColor: '#8c6b3d', marginVertical: 2 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 4 },
  label: { color: '#5b4a33', fontFamily: fonts.title, fontSize: 13, includeFontPadding: false },
  leader: { flex: 1, borderBottomWidth: 1, borderStyle: 'dotted', borderColor: '#a58c63', marginBottom: 3 },
  value: { color: '#231a10', fontFamily: fonts.label, fontSize: 12, fontVariant: ['tabular-nums'], includeFontPadding: false, maxWidth: '58%' },
});

export const provenanceColors = { paper: '#eadfc6', ink: '#231a10', brass: colors.brass };
