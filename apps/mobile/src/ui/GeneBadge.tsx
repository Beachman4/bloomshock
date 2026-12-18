import { GENE_LABELS, type GeneVariant } from '@bloomshock/engine';
import { memo } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { fonts } from '../theme';

/** Vernacular gene badge. The Latin variety name is fine print only. */
export function geneBadgeText(gene: GeneVariant, fragility = true) {
  return gene === 'ghost' && fragility ? `${GENE_LABELS.ghost.badge} · ${GENE_LABELS.ghost.fragility}` : GENE_LABELS[gene].badge;
}

export const GeneBadge = memo(function GeneBadge({ gene, compact = false, fragility = true, latin = false, style }: {
  gene: GeneVariant | null | undefined; compact?: boolean; fragility?: boolean; latin?: boolean; style?: StyleProp<ViewStyle>;
}) {
  if (!gene) return null;
  const label = GENE_LABELS[gene];
  return <View accessibilityRole="text" accessibilityLabel={`${label.name} variant${gene === 'ghost' ? ', fragile, plus 10 percent shatter' : ''}`}
    style={[styles.badge, gene === 'ghost' ? styles.ghost : styles.moon, compact && styles.compact, style]}>
    <Text style={[styles.text, compact && styles.compactText]} numberOfLines={1}>{geneBadgeText(gene, fragility && !compact)}</Text>
    {latin && <Text style={styles.latin} numberOfLines={1}>{label.latin}</Text>}
  </View>;
});

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'baseline', gap: 6, alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 3,
    borderRadius: 6, borderWidth: 1 },
  moon: { backgroundColor: '#1d2a20', borderColor: '#eae4d5' },
  ghost: { backgroundColor: '#2a2a27', borderColor: '#cfc8b8' },
  compact: { paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5 },
  text: { color: '#eae4d5', fontFamily: fonts.label, fontSize: 12, letterSpacing: 1, includeFontPadding: false },
  compactText: { fontSize: 9, letterSpacing: 0.6 },
  latin: { color: '#bdbfb1', fontFamily: fonts.body, fontStyle: 'italic', fontSize: 11, includeFontPadding: false },
});
