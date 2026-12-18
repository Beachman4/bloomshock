import { RAID, REACTIONS, REACTION_CLASSES, WEATHER, type Wind } from '@bloomshock/engine';
import { Canvas, Circle, Group, LinearGradient, Path, vec } from '@shopify/react-native-skia';
import { useCanvasFit } from '../renderer/canvas-fit';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, ScrollView, StyleSheet, useWindowDimensions, View, type ViewStyle } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withSpring, withTiming } from 'react-native-reanimated';
import { FTUE_CONSIGNMENT_SEEDS } from '../game/ftue';
import type { FtueStep } from '../game/model';
import { MINUTE_MS } from '../game/weather';
import type { RaidPreviewArt } from '../raid/Vines';
import { TrophyCloche, warmTrophyCloche } from '../renderer/TrophyCloche';
import { displayName, speciesArtId } from '../renderer/species';
import { colors, fonts, space } from '../theme';
import { Body, CurrencyGlyph, CurrencyText, Icon, Label, SurfaceBackdrop, Title } from '../ui';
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
  const fit = useCanvasFit(25, 25);
  return <Canvas pointerEvents="none" style={styles.seed}>
    <Group transform={fit.transform}>
      <Path path="M4 20C4 12 10 5 21 3C22 12 19 21 12 23C8 24 5 23 4 20Z">
        <LinearGradient start={vec(5, 6)} end={vec(19, 22)} colors={['#ffdfa0', '#bd8240', '#623617']} />
      </Path>
      <Path path="M7 21C11 16 15 10 19 6M12 16L11 11M14 13L18 12" color="#fff1c6" style="stroke" strokeWidth={1} strokeCap="round" />
    </Group>
  </Canvas>;
}

/** Bespoke Victorian Head Botanist cameo portrait with brass spectacles and botanical lapel pin. */
export function HeadBotanistPortrait({ size = 50 }: { size?: number }) {
  const fit = useCanvasFit(size, size);
  const scale = size / 64;
  return <View style={[styles.portraitFrame, { width: size, height: size, borderRadius: size / 2 }]}>
    <Canvas pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Group transform={fit.transform}>
        <Group transform={[{ scale }]}>
          <Circle cx={32} cy={32} r={31}>
            <LinearGradient start={vec(8, 6)} end={vec(56, 60)} colors={['#293B36', '#162422', '#0D1516']} />
          </Circle>
          {/* Coat & collar */}
          <Path path="M10 60C12 48 21 43 32 43C43 43 52 48 54 60Z" color="#21352F" />
          <Path path="M24 44L32 54L40 44" color="#D6B882" style="stroke" strokeWidth={1.6} />
          <Path path="M27 45L32 58L37 45Z" color="#E8D8B8" />
          {/* Botanical golden fern lapel pin */}
          <Path path="M41 51C43 48 46 47 48 48C47 51 44 53 41 51Z" color="#F0CA7A" />
          {/* Silver-gray Victorian hair & hat brim */}
          <Path path="M17 28C16 18 22 12 32 12C42 12 48 18 47 28C44 21 38 19 32 19C26 19 20 21 17 28Z" color="#C4BCB0" />
          {/* Face */}
          <Circle cx={32} cy={30} r={11.5} color="#DFC3A3" />
          {/* Warm beard/mustache accent */}
          <Path path="M24 35C26 40 38 40 40 35C37 37 27 37 24 35Z" color="#B8B0A4" />
          {/* Brass round spectacles */}
          <Circle cx={27.5} cy={29.5} r={3.7} color="#0E1A1C44" />
          <Circle cx={36.5} cy={29.5} r={3.7} color="#0E1A1C44" />
          <Circle cx={27.5} cy={29.5} r={3.7} color="#E2B96F" style="stroke" strokeWidth={1.4} />
          <Circle cx={36.5} cy={29.5} r={3.7} color="#E2B96F" style="stroke" strokeWidth={1.4} />
          <Path path="M31.2 29.5H32.8" color="#E2B96F" style="stroke" strokeWidth={1.2} />
          {/* Eyes */}
          <Circle cx={27.5} cy={29.5} r={1.2} color="#1B2220" />
          <Circle cx={36.5} cy={29.5} r={1.2} color="#1B2220" />
          {/* Outer brass medallion rim */}
          <Circle cx={32} cy={32} r={30} color="#C99B52" style="stroke" strokeWidth={2.2} />
        </Group>
      </Group>
    </Canvas>
  </View>;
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
  const glow = useAnimatedStyle(() => ({ opacity: 0.62 + pulse.value * 0.38, transform: [{ scale: 1 + pulse.value * 0.08 }] }));
  const width = Math.max(76, tray.width * 0.56);
  const height = Math.max(38, tray.height * 0.27);
  return <View pointerEvents="none" importantForAccessibility="no-hide-descendants"
    style={[styles.spotlight, { width, height, left: tray.x + (tray.width - width) / 2, top: tray.y + tray.height * 0.42 }]}>
    <Animated.View style={[styles.spotlightOuter, { borderRadius: height / 2 }, glow]} />
    <View style={[styles.spotlightInner, { borderRadius: (height - 8) / 2 }]} />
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
    name: minutes === undefined ? 'Mythic Seed' : `${minutes}-Minute Sprout`,
    art: speciesArtId(seed.speciesId, seed.rarity),
    rarity: displayName(seed.rarity),
    detail: minutes === undefined ? `Grows in ${WEATHER.growthMinutes[seed.rarity]} minutes. No seed starts out worth more.`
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

const briefingTells = [
  { kind: 'real', icon: 'star', label: 'Steady glow', note: 'Likely real · More ☀' },
  { kind: 'decoy', icon: 'wind', label: 'Flicker', note: 'Likely decoy · Wastes cut' },
  { kind: 'trap', icon: 'alert', label: 'Tremor', note: 'Likely trap · Lose haul' },
] as const;

export function RaidBriefing({ previewArt }: { previewArt: RaidPreviewArt | undefined }) {
  const ladder = RAID.cutPercents.map((percent, index) => `${index + 1} cut${index === 0 ? '' : 's'} = ${percent}%`).join(' · ');
  return <ScrollView style={styles.briefingScroll} contentContainerStyle={styles.briefing} showsVerticalScrollIndicator={false}>
    <SurfaceBackdrop />
    <View style={styles.briefingBox}>
      <Label style={styles.briefingHeading}>What is a Raid?</Label>
      <Body style={styles.briefingCopy}>
        When a rival leaves a plant growing past {RAID.beaconStacks} storms, you can raid their glasshouse to steal up to {RAID.reservePercent}% of its <CurrencyGlyph kind="suncoins" /> Suncoins.
      </Body>
    </View>
    <View style={styles.briefingBox}>
      <Label style={styles.briefingHeading}>How to cut vines</Label>
      <Body style={styles.briefingCopy}>
        Cut up to {RAID.maxCuts} of the 6 vines ({ladder}), or tap Run now anytime to escape with what you’ve stolen.
      </Body>
      <View style={styles.briefingTells}>
        {briefingTells.map(item => <View key={item.kind} style={styles.briefingTell}>
          {previewArt ? <Image source={{ uri: previewArt.legend[item.kind] }} style={styles.briefingIcon} resizeMethod="scale" fadeDuration={0} />
            : <View style={styles.briefingIconFallback}><Icon name={item.icon} size={22} /></View>}
          <Label numberOfLines={1} adjustsFontSizeToFit style={styles.briefingTellLabel}>{item.label}</Label>
          <Body style={styles.briefingTellNote}><CurrencyText>{item.note}</CurrencyText></Body>
        </View>)}
      </View>
      <Body muted style={styles.briefingFootnote}>
        Signs are right {Math.round(RAID.vines.tellProbability * 10)} out of 10 times — vines can bluff!
      </Body>
    </View>
  </ScrollView>;
}

export function Consignment({ ready, countdown, width, height, raidSummary }: {
  ready: boolean; countdown: string; width: number; height: number; raidSummary?: string | undefined;
}) {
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
  const size = Math.max(1, Math.floor(Math.min(width * 0.44 * 1.3, (height - (raidSummary ? 104 : 64)) / 2)));
  return <View style={styles.consignment}>
    {raidSummary && <Body style={styles.raidSummary}><CurrencyText>{raidSummary}</CurrencyText></Body>}
    <View style={styles.cardArea}>
      <View style={[styles.cards, !cardsReady && styles.hidden]} importantForAccessibility={cardsReady ? 'auto' : 'no-hide-descendants'}>
        {consignment.map((item, index) => <ConsignmentCard key={item.art} item={item} size={size} compact={width / fontScale < 300}
          image={loaded[item.art] === false ? null : images?.[index]}
          onLoadEnd={success => setLoaded(current => ({ ...current, [item.art]: success }))} />)}
      </View>
      {!cardsReady && <View style={styles.cardLoading} accessibilityRole="progressbar" accessibilityLabel="Opening your gift">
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
  portraitFrame: { overflow: 'hidden', backgroundColor: '#121E1D', flexShrink: 0 },
  spotlight: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  spotlightOuter: { ...StyleSheet.absoluteFillObject, backgroundColor: '#1B9E8544', borderWidth: 2, borderColor: colors.emerald },
  spotlightInner: { position: 'absolute', left: 4, right: 4, top: 4, bottom: 4, borderWidth: 1, borderColor: colors.gold },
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
  raidSummary: { color: colors.gold, fontSize: 15, textAlign: 'center', paddingHorizontal: space.xs },
  briefingScroll: { ...StyleSheet.absoluteFillObject, backgroundColor: colors.panel },
  briefing: { flexGrow: 1, justifyContent: 'center', padding: space.sm, gap: space.sm },
  briefingBox: { backgroundColor: colors.deep, borderColor: colors.brass, borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6, padding: space.sm, gap: space.xs },
  briefingHeading: { color: colors.gold, fontSize: 13 },
  briefingCopy: { fontSize: 15, lineHeight: 20 },
  briefingTells: { flexDirection: 'row', gap: space.xs, paddingTop: 2 },
  briefingTell: { flex: 1, alignItems: 'center', backgroundColor: colors.panel, borderColor: colors.trace,
    borderWidth: StyleSheet.hairlineWidth, borderRadius: 5, padding: 6, gap: 3 },
  briefingIcon: { width: 42, height: 42 },
  briefingIconFallback: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
  briefingTellLabel: { color: colors.gold, fontSize: 12, letterSpacing: 0, textAlign: 'center' },
  briefingTellNote: { fontSize: 12, textAlign: 'center', lineHeight: 15 },
  briefingFootnote: { fontSize: 13, textAlign: 'center' },
});
