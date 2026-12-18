import { GENE_LABELS, type GenePattern, type GeneVariant } from '@bloomshock/engine';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming } from 'react-native-reanimated';
import { playCue } from '../audio/manager';
import { haptic } from '../platform/haptics';
import { storage } from '../platform/native-storage';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { displayName, speciesArtId } from '../renderer/species';
import { colors, fonts } from '../theme';
import { GeneBadge } from '../ui/GeneBadge';
import { UNFURL_MS, markSeenReveal, parseSeenReveals, pendingGeneReveal, seenRevealsKey, type Revealable } from './gene-reveal';

const holdMs = 1_400;

export { UNFURL_MS, pendingGeneReveal, type Revealable } from './gene-reveal';

export function readSeenReveals(account: string): Set<string> {
  return parseSeenReveals(storage.getString(seenRevealsKey(account)));
}

function markSeen(account: string, plantId: string) {
  storage.set(seenRevealsKey(account), markSeenReveal(storage.getString(seenRevealsKey(account)), plantId));
}

export function useGeneReveal(account: string | undefined, plants: readonly Revealable[] | undefined, nowMs: number) {
  const [version, setVersion] = useState(0);
  const seen = useMemo(() => account ? readSeenReveals(account) : new Set<string>(), [account, version]);
  const reveal = account && plants ? pendingGeneReveal(plants, seen, nowMs) : undefined;
  const dismiss = useCallback(() => {
    if (account && reveal) markSeen(account, reveal.plantId);
    setVersion(value => value + 1);
  }, [account, reveal]);
  return { reveal, dismiss };
}

const sparkles = Array.from({ length: 14 }, (_, index) => {
  const angle = index / 14 * Math.PI * 2 + (index % 2) * 0.2;
  return { dx: Math.cos(angle), dy: Math.sin(angle), reach: 92 + (index % 4) * 18, size: 6 + (index % 3) * 3, delay: (index % 5) * 40 };
});

function Sparkle({ dx, dy, reach, size, delay, color, reducedMotion }: (typeof sparkles)[number] & { color: string; reducedMotion: boolean }) {
  const progress = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    if (reducedMotion) return;
    progress.value = withDelay(420 + delay, withTiming(1, { duration: 900, easing: Easing.out(Easing.cubic) }));
  }, [progress, delay, reducedMotion]);
  const style = useAnimatedStyle(() => ({
    opacity: reducedMotion ? 0 : progress.value < 0.05 ? 0 : 1 - progress.value,
    transform: [{ translateX: dx * reach * progress.value }, { translateY: dy * reach * progress.value }, { rotate: '45deg' },
      { scale: 0.4 + progress.value }],
  }));
  return <Animated.View style={[styles.sparkle, { width: size, height: size, backgroundColor: color }, style]} />;
}

/** The 1.5 s "New Leaf Unfurl" beat: the sprout opens, sparkles burst and the vernacular badge lands. */
export const GeneReveal = memo(function GeneReveal({ plant, onDone, reducedMotion }: {
  plant: Revealable; onDone: () => void; reducedMotion: boolean;
}) {
  const gene = plant.gene!;
  const artId = plant.kind === 'titan' ? 'starfruit_titan' : speciesArtId(plant.speciesId, plant.rarity);
  const unfurl = useSharedValue(reducedMotion ? 1 : 0);
  const badge = useSharedValue(reducedMotion ? 1 : 0);
  useEffect(() => {
    playCue(gene === 'ghost' ? 'hatch_fanfare' : 'ftue_reveal');
    haptic('success');
    if (!reducedMotion) {
      unfurl.value = withSequence(withTiming(0.78, { duration: 380, easing: Easing.out(Easing.quad) }),
        withTiming(1, { duration: 620, easing: Easing.out(Easing.back(1.6)) }));
      badge.value = withDelay(UNFURL_MS - 500, withTiming(1, { duration: 420, easing: Easing.out(Easing.back(2)) }));
    }
    const done = setTimeout(onDone, UNFURL_MS + holdMs);
    return () => clearTimeout(done);
  }, [gene, onDone, reducedMotion, unfurl, badge]);
  const plantStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, unfurl.value * 1.6),
    transform: [{ scaleY: 0.35 + unfurl.value * 0.65 }, { scaleX: 0.55 + unfurl.value * 0.45 }, { rotate: `${(1 - unfurl.value) * -10}deg` }],
  }));
  const badgeStyle = useAnimatedStyle(() => ({ opacity: badge.value, transform: [{ scale: 0.6 + badge.value * 0.4 }] }));
  const label = GENE_LABELS[gene];
  return <Pressable accessibilityRole="button" accessibilityLabel={`New leaf unfurled: ${label.name} ${displayName(artId)}. Tap to continue.`}
    onPress={onDone} style={styles.scrim}>
    <Text style={styles.kicker}>A NEW LEAF UNFURLS</Text>
    <View style={styles.stage}>
      {sparkles.map((sparkle, index) => <Sparkle key={index} {...sparkle} reducedMotion={reducedMotion}
        color={gene === 'ghost' ? '#eae5d8' : index % 2 ? '#eae4d5' : '#83a98f'} />)}
      <Animated.View style={plantStyle}>
        <SpecimenImage artId={artId} gene={gene} genePattern={plant.genePattern ?? null} size={200} label={displayName(artId)} />
      </Animated.View>
    </View>
    <Animated.View style={[styles.badgeWrap, badgeStyle]}>
      <GeneBadge gene={gene} latin style={styles.badge} />
    </Animated.View>
    <Text style={styles.name}>{displayName(artId)}</Text>
    <Text style={styles.copy}>
      {plant.geneIntro ? 'Your first genetic variant! Half-Moons are rare: about 1 in 25 seeds.'
        : gene === 'ghost' ? 'An albino Ghost: 1 in 100. Worth 3× appraisal, but fragile (+10% shatter) and sterile.'
        : 'A Half-Moon split: about 1 in 25 seeds. Worth 1.5× appraisal.'}
    </Text>
    <Text style={styles.hint}>Tap to continue</Text>
  </Pressable>;
});

const styles = StyleSheet.create({
  scrim: { ...StyleSheet.absoluteFillObject, zIndex: 40, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24,
    backgroundColor: 'rgba(6, 9, 10, 0.9)' },
  kicker: { color: colors.gold, fontFamily: fonts.label, fontSize: 13, letterSpacing: 3 },
  stage: { width: 240, height: 230, alignItems: 'center', justifyContent: 'center' },
  sparkle: { position: 'absolute', borderRadius: 1 },
  badgeWrap: { alignItems: 'center' },
  badge: { alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 6 },
  name: { color: colors.text, fontFamily: fonts.title, fontSize: 26 },
  copy: { color: colors.muted, fontFamily: fonts.body, fontSize: 14, textAlign: 'center', maxWidth: 300 },
  hint: { color: colors.brass, fontFamily: fonts.label, fontSize: 11, letterSpacing: 1, marginTop: 6 },
});
