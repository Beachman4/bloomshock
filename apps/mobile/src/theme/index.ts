import { useFonts } from 'expo-font';
import { IMFellDoublePica_400Regular } from '@expo-google-fonts/im-fell-double-pica/400Regular';
import { BarlowSemiCondensed_400Regular } from '@expo-google-fonts/barlow-semi-condensed/400Regular';
import { BarlowSemiCondensed_600SemiBold } from '@expo-google-fonts/barlow-semi-condensed/600SemiBold';

export const rarity = {
  common: '#CBCEB9',
  rare: '#85CDEA',
  epic: '#C7A3E8',
  mythic: '#E5BC74',
  prismatic: '#83E1CA',
} as const;

export const colors = {
  deep: '#0B1416',
  raised: '#21332F',
  slate: '#263439',
  brass: '#D4A459',
  gold: '#E5BC74',
  emerald: '#1B9E85',
  amber: '#F0AD79',
  rarity,
  obsidian: '#0A0D10',
  panel: '#152423',
  cyan: '#2CE0B8',
  crimson: '#F47B87',
  copper: '#C89B54',
  trace: '#554632',
  disabledBrassHighlight: '#463F33',
  disabledBrass: '#383328',
  disabledBrassShade: '#2D2922',
  disabledBrassText: '#BEB29C',
  text: '#F1EADB',
  muted: '#BDBFB1',
} as const;

export const fonts = { title: 'Fell', body: 'Barlow', label: 'BarlowMedium', glyphs: 'BloomshockGlyphs' } as const;
export const space = { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 } as const;

const glyphFont = { [fonts.glyphs]: require('../../assets/BloomshockGlyphs.ttf') };

export function useGlyphFont() {
  const [loaded, error] = useFonts(glyphFont);
  return loaded || error !== null;
}

export function useGameFonts() {
  return useFonts({
    [fonts.title]: IMFellDoublePica_400Regular,
    [fonts.body]: BarlowSemiCondensed_400Regular,
    [fonts.label]: BarlowSemiCondensed_600SemiBold,
    ...glyphFont,
  });
}
