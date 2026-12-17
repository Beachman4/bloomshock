import { memo } from 'react';
import { StyleSheet, Text } from 'react-native';
import { colors, fonts } from '../theme';

// Codepoints match generate-glyphs.py.
const glyphs = {
  garden: '\uE001',
  shop: '\uE002',
  daily: '\uE003',
  hatchery: '\uE004',
  social: '\uE005',
  close: '\uE006',
  back: '\uE007',
  chevron: '\uE008',
  dome: '\uE009',
  auction: '\uE00A',
  guild: '\uE00B',
  invite: '\uE00C',
  dewdrop: '\uE00D',
  leaf: '\uE00E',
  bolt: '\uE00F',
  shield: '\uE010',
  check: '\uE011',
  star: '\uE012',
  jar: '\uE013',
  replay: '\uE014',
  trophy: '\uE015',
  gift: '\uE016',
  wind: '\uE017',
  alert: '\uE018',
  settings: '\uE019',
  rain: '\uE01A',
  frost: '\uE01B',
  lightning: '\uE01C',
  blood_moon: '\uE01D',
  aurora: '\uE01E',
  clear: '\uE01F',
  arrow_n: '\uE020',
  arrow_e: '\uE021',
  arrow_s: '\uE022',
  arrow_w: '\uE023',
} as const;

export type IconName = keyof typeof glyphs;

export const Icon = memo(function Icon({ name, size = 22, color = colors.gold }: {
  name: IconName; size?: number; color?: string;
}) {
  return <Text accessible={false} accessibilityElementsHidden importantForAccessibility="no"
    allowFontScaling={false} numberOfLines={1} style={[styles.glyph, { color, fontSize: size }]}>
    {glyphs[name]}
  </Text>;
});

const styles = StyleSheet.create({
  glyph: { fontFamily: fonts.glyphs, includeFontPadding: false, flexShrink: 0 },
});
