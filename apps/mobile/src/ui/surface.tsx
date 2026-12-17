import { memo, type PropsWithChildren } from 'react';
import { Image, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { colors } from '../theme';

type SurfaceTone = 'screen' | 'panel' | 'raised' | 'primary' | 'disabledPrimary' | 'emerald' | 'risk' | 'danger';
const gradients: Record<SurfaceTone, [string, string, string]> = {
  screen: [colors.slate, colors.panel, colors.deep],
  panel: [colors.raised, colors.panel, colors.deep],
  raised: [colors.raised, colors.panel, colors.deep],
  primary: ['#F7DA98', colors.gold, '#B57B38'],
  disabledPrimary: [colors.disabledBrassHighlight, colors.disabledBrass, colors.disabledBrassShade],
  emerald: ['#B5C9AD', '#9CBCA0', colors.emerald],
  risk: ['#382523', '#241919', '#1A1516'],
  danger: ['#FDA5A7', colors.crimson, '#D85461'],
};

function gradient(tone: SurfaceTone): ViewStyle {
  const [top, middle, bottom] = gradients[tone];
  return {
    backgroundColor: middle,
    experimental_backgroundImage: `linear-gradient(166deg, ${top}, ${middle} 48%, ${bottom})`,
  };
}

export const surfaceFills = StyleSheet.create({
  screen: {
    ...gradient('screen'),
    experimental_backgroundImage: `linear-gradient(165deg, ${colors.slate}, ${colors.panel} 38%, ${colors.obsidian})`,
  },
  panel: gradient('panel'),
  raised: gradient('raised'),
  primary: gradient('primary'),
  disabledPrimary: gradient('disabledPrimary'),
  emerald: gradient('emerald'),
  risk: gradient('risk'),
  danger: gradient('danger'),
});

const paperGrain = require('./paper-grain.png');

export const SurfaceBackdrop = memo(function SurfaceBackdrop({ tone = 'panel', rule = true }: {
  tone?: SurfaceTone | undefined; rule?: boolean;
}) {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.backdrop, surfaceFills[tone]]}>
      {tone !== 'screen' && <Image source={paperGrain} resizeMode="repeat" fadeDuration={0}
        style={styles.grain} accessibilityElementsHidden importantForAccessibility="no" />}
      {rule && <View style={[styles.rule, tone === 'risk' && styles.riskRule]} />}
    </View>
  );
});

export const Surface = memo(function Surface({ children, tone, style }: PropsWithChildren<{
  tone?: SurfaceTone | undefined; style?: StyleProp<ViewStyle>;
}>) {
  return <View style={[styles.surface, style]}><SurfaceBackdrop tone={tone} />{children}</View>;
});

const styles = StyleSheet.create({
  surface: { borderRadius: 6, backgroundColor: colors.deep },
  backdrop: { overflow: 'hidden', borderRadius: 5 },
  grain: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%' },
  rule: {
    position: 'absolute', top: 0, left: 0, right: 0, height: 1, opacity: 0.68, backgroundColor: colors.brass,
    experimental_backgroundImage: `linear-gradient(90deg, ${colors.trace}, ${colors.gold} 48%, ${colors.trace})`,
  },
  riskRule: {
    backgroundColor: colors.amber,
    experimental_backgroundImage: `linear-gradient(90deg, ${colors.trace}, ${colors.amber} 48%, ${colors.trace})`,
  },
});
