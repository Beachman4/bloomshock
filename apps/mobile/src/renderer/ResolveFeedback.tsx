import { Group, Oval, Path } from '@shopify/react-native-skia';
import { useMemo } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { interpolate, Extrapolation, useAnimatedStyle, useDerivedValue, type SharedValue } from 'react-native-reanimated';
import { fonts } from '../theme';
import { burstParticles, burstPose, stampInk, type stampPositions } from './resolve-feedback';

type Stamp = ReturnType<typeof stampPositions>[number];

export function ResolveStamp({ stamp, time, reducedMotion }: { stamp: Stamp; time: SharedValue<number>; reducedMotion: boolean }) {
  const { left, top, width, height, multiplier, reaction } = stamp;
  const ink = reaction ? stampInk.reaction : stampInk.strike;
  const animation = useAnimatedStyle(() => ({
    opacity: reducedMotion ? 1 : 1 - Math.max(0, time.value - 0.68) / 0.32,
    transform: [{ scale: reducedMotion ? 1 : interpolate(time.value * 880, [0, 50, 83, 133], [0.86, 1, 0.96, 1], Extrapolation.CLAMP) }],
  }));
  const label = `×${multiplier}`;
  return <Animated.Text pointerEvents="none" accessibilityLabel={`${multiplier} times ${reaction ? 'reaction' : 'strike bonus'}`}
    allowFontScaling={false} numberOfLines={1} style={[styles.stamp,
      { left, top, width, height, lineHeight: height - 2, fontSize: Math.min(14, width * 0.32, height * 0.72), color: ink.text,
        backgroundColor: ink.face, borderColor: ink.rim }, animation]}>{label}</Animated.Text>;
}

export function ResolveBurst({ stamp, time, width, height }: {
  stamp: Stamp; time: SharedValue<number>; width: number; height: number;
}) {
  const particles = useMemo(() => burstParticles(stamp.cell), [stamp.cell]);
  const opacity = useDerivedValue(() => (1 - time.value) ** 1.18);
  return <Group opacity={opacity}>{particles.map((particle, index) => <BurstParticle key={index}
    {...{ stamp, particle, time, width, height }} />)}</Group>;
}

function BurstParticle({ stamp, particle, time, width, height }: {
  stamp: Stamp; particle: ReturnType<typeof burstParticles>[number]; time: SharedValue<number>; width: number; height: number;
}) {
  const { x, y, reaction } = stamp;
  const { size, glint } = particle;
  const transform = useDerivedValue(() => {
    const pose = burstPose(x, y, particle, time.value, width, height);
    return [{ translateX: pose.x }, { translateY: pose.y }, { rotate: pose.angle }];
  });
  const ink = reaction ? stampInk.reaction : stampInk.strike;
  return <Group transform={transform}>
    {reaction && !glint
      ? <Path path={`M${-size} ${size}Q${-size} ${-size * 1.6} ${size} ${-size}Q${size * 1.6} ${size} ${-size} ${size}Z`}
        color={ink.particle} />
      : <Oval x={-size} y={-size * 0.58} width={size * 2} height={size * 1.16} color={glint ? ink.glint : ink.particle} />}
  </Group>;
}

const styles = StyleSheet.create({
  stamp: { position: 'absolute', borderWidth: 1, borderRadius: 5, textAlign: 'center', includeFontPadding: false,
    fontFamily: fonts.label, fontVariant: ['tabular-nums'] },
});
