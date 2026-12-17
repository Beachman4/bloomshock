import { REACTIONS, REACTION_CLASSES, WEATHER, type Wind } from '@bloomshock/engine';
import { Canvas, LinearGradient, Oval, Path, vec } from '@shopify/react-native-skia';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withSpring, withTiming } from 'react-native-reanimated';
import { FTUE_CONSIGNMENT_SEEDS } from '../game/ftue';
import type { FtueStep } from '../game/model';
import { MINUTE_MS } from '../game/weather';
import { TrophyCloche, warmTrophyCloche } from '../renderer/TrophyCloche';
import { displayName, speciesArtId } from '../renderer/species';
import { colors, fonts, space } from '../theme';
import { Body, Label, Title } from '../ui';
import { tutorialProgress, tutorialStepCount } from './progress';

export function TutorialProgress({ step }: { step: FtueStep }) {
  const current = tutorialProgress(step);
  return <View style={styles.progress} accessibilityRole="progressbar" accessible
    accessibilityLabel="Tutorial progress" accessibilityValue={{ min: 0, max: tutorialStepCount, now: current, text: `${current} of ${tutorialStepCount}` }}>
    <View style={styles.dots}>
      {Array.from({ length: tutorialStepCount }, (_, index) => <View key={index}
        style={[styles.dot, index < current && styles.filledDot, index === current - 1 && styles.activeDot]} />)}
    </View>
    <Label style={styles.progressText}>{current}/{tutorialStepCount}</Label>
  </View>;
}

export function StarfruitSeed() {
  return <Canvas pointerEvents="none" style={styles.seed}>
    <Path path="M4 20C4 12 10 5 21 3C22 12 19 21 12 23C8 24 5 23 4 20Z">
      <LinearGradient start={vec(5, 6)} end={vec(19, 22)} colors={['#ffdfa0', '#bd8240', '#623617']} />
    </Path>
    <Path path="M7 21C11 16 15 10 19 6M12 16L11 11M14 13L18 12" color="#fff1c6" style="stroke" strokeWidth={1} strokeCap="round" />
  </Canvas>;
}

export function BedSpotlight({ tray, reduced }: {
  tray: { x: number; y: number; width: number; height: number }; reduced: boolean;
}) {
  const pulse = useSharedValue(0);
  useEffect(() => {
    pulse.value = 0;
    if (!reduced) pulse.value = withRepeat(withTiming(1, { duration: 950 }), -1, true);
    return () => cancelAnimation(pulse);
  }, [pulse, reduced]);
  const glow = useAnimatedStyle(() => ({ opacity: 0.55 + pulse.value * 0.45, transform: [{ scale: 1 + pulse.value * 0.08 }] }));
  const width = tray.width * 0.54;
  const height = tray.height * 0.26;
  return <View pointerEvents="none" importantForAccessibility="no-hide-descendants"
    style={[styles.spotlight, { width, height, left: tray.x + (tray.width - width) / 2, top: tray.y + tray.height * 0.42 }]}>
    <Animated.View style={[StyleSheet.absoluteFillObject, glow]}>
      <Canvas style={StyleSheet.absoluteFill}>
        <Oval x={2} y={2} width={width - 4} height={height - 4} color="#1B9E8544" />
        <Oval x={2} y={2} width={width - 4} height={height - 4} color={colors.emerald} style="stroke" strokeWidth={2} />
      </Canvas>
    </Animated.View>
    <Canvas style={StyleSheet.absoluteFill}>
      <Oval x={5} y={4} width={width - 10} height={height - 8} color={colors.gold} style="stroke" strokeWidth={1} />
    </Canvas>
    <Label style={styles.tap}>Tap</Label>
  </View>;
}

export function ConductedBadge({ reduced }: { reduced: boolean }) {
  const scale = useSharedValue(reduced ? 1 : 0.65);
  useEffect(() => {
    scale.value = reduced ? 1 : withSpring(1, { damping: 12, stiffness: 190 });
    return () => cancelAnimation(scale);
  }, [reduced, scale]);
  const stamp = useAnimatedStyle(() => ({ transform: [{ rotate: '-5deg' }, { scale: scale.value }] }));
  return <View style={styles.reaction}>
    <Label style={styles.reactionText}>WET + LIGHTNING = CONDUCTED!</Label>
    <Animated.View style={[styles.stamp, stamp]}>
      <Body style={styles.stampText}>×{REACTION_CLASSES[REACTIONS.conducted.class].appraisalMultiplier}</Body>
    </Animated.View>
  </View>;
}

const windEdges = {
  W: { left: 7, top: '42%' }, E: { right: 7, top: '42%' },
  N: { top: '14%', alignSelf: 'center' }, S: { bottom: 7, alignSelf: 'center' },
} as const satisfies Record<Wind, ViewStyle>;
const inward = { W: '45deg', E: '225deg', N: '135deg', S: '315deg' } as const;

export function IncomingWind({ wind, name }: { wind: Wind; name: string }) {
  return <View pointerEvents="none" style={[styles.wind, windEdges[wind]]}>
    <View style={[styles.chevron, { transform: [{ rotate: inward[wind] }] }]} />
    <Label style={styles.windLabel}>Incoming {name}</Label>
  </View>;
}

const consignment = FTUE_CONSIGNMENT_SEEDS.map(seed => {
  const minutes = 'growthOverrideMs' in seed ? seed.growthOverrideMs / MINUTE_MS : undefined;
  return {
    name: minutes === undefined ? 'Welcome Mythic Seed' : `${minutes}m Accelerated Sprout`,
    art: speciesArtId(seed.speciesId, seed.rarity),
    rarity: displayName(seed.rarity),
    detail: minutes === undefined ? `Grows in ${WEATHER.growthMinutes[seed.rarity]} minutes. Highest base seed value.`
      : `Ready to harvest in ${minutes} minutes.`,
  };
});

export function prewarmConsignment() {
  for (const item of consignment) void warmTrophyCloche(item.art).catch(() => undefined);
}

const paperGrain = require('../ui/paper-grain.png');

function ConsignmentCard({ item, size, compact, image, onLoadEnd }: {
  item: typeof consignment[number]; size: number; compact: boolean; image: string | null | undefined;
  onLoadEnd: (success: boolean) => void;
}) {
  return <View style={styles.card}>
    <View pointerEvents="none" style={styles.cardFrame} />
    <Image source={paperGrain} resizeMode="repeat" fadeDuration={0} style={styles.velvetGrain} />
    <View pointerEvents="none" style={[styles.cloche, { width: size * 0.86, height: size }]}>
      {image ? <Image source={{ uri: image }} style={{ width: size, height: size }} fadeDuration={0}
        onLoad={() => onLoadEnd(true)} onError={() => onLoadEnd(false)} /> :
        image === null && <TrophyCloche artId={item.art} size={size} />}
    </View>
    <View style={[styles.parchment, compact && styles.compactParchment]}>
      <Label style={[styles.rarity, item.rarity === 'Mythic' && styles.mythic]}>{item.rarity}</Label>
      <Title style={[styles.cardTitle, compact && styles.compactCardTitle]}>{item.name}</Title>
      <Body style={[styles.cardDetail, compact && styles.compactCardDetail]}>{item.detail}</Body>
    </View>
  </View>;
}

export function Consignment({ ready, countdown, width, height }: { ready: boolean; countdown: string; width: number; height: number }) {
  const { fontScale } = useWindowDimensions();
  const [showReady, setShowReady] = useState(ready);
  const [images, setImages] = useState<(string | null)[]>();
  const [loaded, setLoaded] = useState<Readonly<Record<string, boolean>>>({});
  useEffect(() => {
    let mounted = true;
    void Promise.all(consignment.map(item => warmTrophyCloche(item.art).catch(() => null))).then(images => {
      if (mounted) setImages(images);
    });
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    if (!ready || showReady) return;
    const timer = setTimeout(() => setShowReady(true), 300);
    return () => clearTimeout(timer);
  }, [ready, showReady]);
  const cardsReady = !!images && consignment.every((item, index) => images[index] === null || loaded[item.art] !== undefined);
  const size = Math.max(1, Math.floor(Math.min(width * 0.44 * 1.3, (height - 64) / 2)));
  return <View style={styles.consignment}>
    <View style={styles.cardArea}>
      <View style={[styles.cards, !cardsReady && styles.hidden]} importantForAccessibility={cardsReady ? 'auto' : 'no-hide-descendants'}>
        {consignment.map((item, index) => <ConsignmentCard key={item.art} item={item} size={size} compact={width / fontScale < 300}
          image={loaded[item.art] === false ? null : images?.[index]}
          onLoadEnd={success => setLoaded(current => ({ ...current, [item.art]: success }))} />)}
      </View>
      {!cardsReady && <View style={styles.cardLoading} accessibilityRole="progressbar" accessibilityLabel="Preparing consignment">
        <ActivityIndicator color={colors.gold} />
      </View>}
    </View>
    <Label accessibilityLiveRegion={showReady ? 'polite' : 'none'} style={styles.count}>{showReady ? 'Ready to claim' : countdown}</Label>
  </View>;
}

const styles = StyleSheet.create({
  progress: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  dot: { width: 5, height: 5, borderRadius: 3, borderWidth: 1, borderColor: colors.brass },
  filledDot: { backgroundColor: colors.brass },
  activeDot: { width: 12, backgroundColor: colors.gold },
  progressText: { fontSize: 14, color: colors.gold, letterSpacing: 0 },
  seed: { width: 25, height: 25 },
  spotlight: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  tap: { color: colors.text, fontSize: 12, letterSpacing: 0 },
  reaction: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xs,
    backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  reactionText: { color: colors.text, flexShrink: 1, fontSize: 13, textAlign: 'center', letterSpacing: 0.5 },
  stamp: { borderColor: colors.gold, borderWidth: 2, borderRadius: 4, backgroundColor: '#392815',
    paddingHorizontal: 10, marginVertical: 2 },
  stampText: { color: '#FFE3A0', fontSize: 34, lineHeight: 37, fontFamily: fonts.label, letterSpacing: 0 },
  wind: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: space.sm,
    paddingVertical: space.xs, paddingHorizontal: space.sm, borderRadius: 3, borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.brass, backgroundColor: '#0B1416EE' },
  windLabel: { color: colors.text, fontSize: 12, letterSpacing: 0 },
  chevron: { width: 8, height: 8, borderTopWidth: 1.5, borderRightWidth: 1.5, borderColor: colors.gold },
  consignment: { flex: 1, gap: space.sm, padding: space.sm },
  cardArea: { flex: 1 },
  cards: { flex: 1, gap: space.sm },
  hidden: { opacity: 0 },
  cardLoading: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  card: { flex: 1, flexDirection: 'row', alignItems: 'center', padding: 8, borderColor: '#BD925A',
    borderWidth: 1, borderRadius: 8, backgroundColor: '#24151F', overflow: 'hidden' },
  cardFrame: { ...StyleSheet.absoluteFillObject, margin: 3, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass,
    backgroundColor: '#351E2C', borderRadius: 5,
    experimental_backgroundImage: 'linear-gradient(125deg, #24121E, #583447 42%, #26151F 84%, #190E17)' },
  velvetGrain: { ...StyleSheet.absoluteFillObject, width: '100%', height: '100%', opacity: 0.7 },
  cloche: { alignItems: 'center', justifyContent: 'center' },
  parchment: { flex: 1, backgroundColor: '#E9D7B2', padding: space.sm, gap: space.xs,
    borderWidth: 1, borderColor: '#BD925A', borderRadius: 3,
    experimental_backgroundImage: 'linear-gradient(155deg, #F4E6C7, #E7D3AC 58%, #D2B384)' },
  compactParchment: { padding: space.xs, gap: 2 },
  rarity: { alignSelf: 'flex-start', color: '#304138', backgroundColor: '#BFC6AC',
    fontSize: 11, letterSpacing: 0.6, borderRadius: 2, paddingHorizontal: 5, paddingVertical: 2 },
  mythic: { color: '#301F35', backgroundColor: '#D0AEC9' },
  cardTitle: { color: '#302118', fontSize: 22 },
  cardDetail: { color: '#493624', fontSize: 15 },
  compactCardTitle: { fontSize: 18 },
  compactCardDetail: { fontSize: 13 },
  count: { color: colors.gold, fontVariant: ['tabular-nums'], textAlign: 'center', textTransform: 'none', fontSize: 20 },
});
