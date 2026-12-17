import type { ReactNode } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { pieceArt } from '../daily/Board';
import { dailySpecimenImages } from '../renderer/daily-art';
import { displayName } from '../renderer/species';
import { colors, fonts, space } from '../theme';
import { Body, CurrencyGlyph, Footnote, Icon, Label, Surface, Title, formatCountdown } from '../ui';
import { cupMilestoneTargets, type GuildCupStatus } from './client';
import { championshipCountingAttempts, competitionPool } from './controller';

export const scoreNumber = (score: number) => Math.floor(score).toLocaleString();
export const cupPoints = (points: number) => points.toLocaleString(undefined, { maximumFractionDigits: 2 });

const poolNames = { flora: 'Flora', titan: 'Titan', copper_reed: 'Reeds', mist_fern: 'Ferns', canopy: 'Canopies' };
const poolPieces = competitionPool.map(({ kind, virtualId }) => ({ kind, virtualId, artId: pieceArt(kind, virtualId) }));
const flora = poolPieces.filter(piece => piece.kind === 'flora');
const specials = poolPieces.filter(piece => piece.kind !== 'flora');

export function CompetitionHero({ title, guild = false, children }: { title: string; guild?: boolean; children: ReactNode }) {
  return <Surface tone="raised" style={[styles.panel, styles.hero]}>
    <View style={styles.crest} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Image source={dailySpecimenImages[guild ? 'mist_fern' : 'stormvein_orchid']} style={styles.crestPlant} resizeMode="contain" />
      <View style={[styles.crestFrame, guild && styles.cupCrest]}>
        <View style={styles.crestInset}><Icon name="trophy" size={34} /></View>
      </View>
      <Image source={dailySpecimenImages[guild ? 'canopy' : 'brinewick']} style={styles.crestPlant} resizeMode="contain" />
    </View>
    <Title style={styles.heroTitle} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65}>{title}</Title>
    <Body muted style={styles.center}>{children}</Body>
  </Surface>;
}

export function VirtualPool() {
  return <Surface tone="raised" style={styles.panel}>
    <Label>Everyone gets these</Label>
    <View style={styles.poolLegend}>
      {Object.entries(poolNames).map(([kind, name]) => <Footnote key={kind} style={styles.poolCount}>
        {poolPieces.filter(piece => piece.kind === kind).length} {name}
      </Footnote>)}
    </View>
    {[flora, specials].map((row, index) => <View key={index} style={styles.poolRow}>
      {row.map(({ virtualId, artId }) => <View key={virtualId} style={styles.poolCell}>
        <Image source={dailySpecimenImages[artId]} style={styles.poolArt} resizeMode="contain" fadeDuration={0}
          accessibilityLabel={displayName(artId)} accessible />
      </View>)}
    </View>)}
  </Surface>;
}

export function AttemptBudget({ cap, remaining, resetsAt, now }: {
  cap: number; remaining: number | undefined; resetsAt: number; now: number;
}) {
  return <>
    <View style={styles.budgetHeading}>
      <Label>Today’s runs</Label>
      <Footnote style={styles.gold}>Resets in {formatCountdown(resetsAt, now)}</Footnote>
    </View>
    <View style={[styles.pips, cap <= 3 && styles.shortPips]} importantForAccessibility="no-hide-descendants">
      {Array.from({ length: cap }, (_, index) => <View key={index}
        style={[styles.pip, remaining !== undefined && index >= cap - remaining && styles.availablePip]} />)}
    </View>
    <Footnote>{remaining === undefined ? `Up to ${cap} ranked runs a day` : `${remaining} of ${cap} ranked runs left`}</Footnote>
  </>;
}

export function BestAttempts({ scores, dailyTotal, seasonRank }: {
  scores: readonly number[] | undefined; dailyTotal: number | undefined; seasonRank: number | null | undefined;
}) {
  return <Surface tone="raised" style={styles.panel}>
    <Label>Your best {championshipCountingAttempts}</Label>
    <View style={styles.scoreRow}>
      {Array.from({ length: championshipCountingAttempts }, (_, index) => {
        const score = scores?.[index];
        return <View key={index} style={[styles.scoreSlot, score !== undefined && styles.filledSlot]} accessible
          accessibilityLabel={score === undefined ? `Score ${index + 1}, empty` : `Score ${index + 1}, ${scoreNumber(score)}`}>
          <Icon name={score === undefined ? 'star' : 'check'} size={14} color={score === undefined ? colors.brass : colors.gold} />
          <Body style={score === undefined ? styles.emptyScore : styles.slotScore}
            numberOfLines={1} adjustsFontSizeToFit>{score === undefined ? '—' : scoreNumber(score)}</Body>
        </View>;
      })}
    </View>
    {scores?.length && dailyTotal !== undefined
      ? <Body style={styles.gold}>Daily score · <CurrencyGlyph kind="appraisal" /> {scoreNumber(dailyTotal)}</Body>
      : <Footnote>Your ranked scores will appear here.</Footnote>}
    {seasonRank != null && <Body>Your season rank · {seasonRank.toLocaleString()}</Body>}
  </Surface>;
}

export function GuildMilestones({ guild, needsGuild }: { guild: GuildCupStatus['guild'] | undefined; needsGuild: boolean }) {
  const milestones = cupMilestoneTargets.map(target => ({ target, receipt: guild?.milestones.find(item => item.target === target) }));
  const score = guild?.normalizedPerMember;
  const progress = score ?? 0;
  const trackStops = [0, ...cupMilestoneTargets];
  const progressWidth = milestones.reduce((width, { target }, index) =>
    width + Math.max(0, Math.min(1, (progress - trackStops[index]!) / (target - trackStops[index]!))) *
      (index === 0 ? 20 : 40), 0);
  return <Surface tone="raised" style={styles.panel}>
    <Label>Guild milestones</Label>
    <Body style={score === undefined ? undefined : styles.gold}>
      {score === undefined ? 'Points per gardener' : `${cupPoints(score)} points per gardener`}
    </Body>
    <View style={styles.milestones}>
      <View style={styles.track}><View style={[styles.trackFill, { width: `${progressWidth}%` }]} /></View>
      {milestones.map(({ target, receipt }) => {
        const reached = receipt?.reachedAtMs != null;
        return <View key={target} style={styles.milestone} accessible
          accessibilityLabel={`${target} points per gardener${reached ? ', reached' : ''}`}>
          <View style={[styles.medallion, reached && styles.reached]}>
            <Icon name={reached ? 'check' : 'leaf'} size={20} color={reached ? colors.deep : colors.emerald} />
          </View>
          <Body style={reached ? styles.gold : undefined}>{target}</Body>
        </View>;
      })}
    </View>
    <Footnote>{guild ? 'Very small guilds are counted as larger ones.'
      : needsGuild ? 'Join a guild to see its progress.' : 'Go online to see your guild’s progress.'}</Footnote>
  </Surface>;
}

export function Standings({ guild = false, entries, viewerId, offline }: {
  guild?: boolean; entries: readonly { id: string; name: string | null; rank: number; score: number }[] | undefined;
  viewerId: string | undefined; offline: boolean;
}) {
  return <Surface tone="raised" style={styles.panel}>
    <Label>{guild ? 'Guild leaderboard' : 'Season leaderboard'}</Label>
    {guild && <Footnote>Ranked by points per gardener. Very small guilds are counted as larger ones.</Footnote>}
    {!entries?.length ? <View style={styles.emptyStandings}>
      <View style={styles.medallion}><Icon name={guild ? 'guild' : 'trophy'} size={22} color={colors.emerald} /></View>
      <Body style={styles.center}>{offline ? 'You’re offline' : entries ? 'No scores yet' : 'Rankings didn’t load'}</Body>
      {offline && <Footnote style={styles.center}>Reconnect to see the rankings.</Footnote>}
    </View> : entries.map(entry => {
      const viewer = entry.id === viewerId;
      return <View key={entry.id} style={[styles.standing, viewer && styles.viewer]} accessible
        accessibilityLabel={`Rank ${entry.rank}, ${entry.name ?? 'Guild'}${viewer ? ', ' + (guild ? 'your guild' : 'you') : ''}, ${guild ? cupPoints(entry.score) + ' points per gardener' : scoreNumber(entry.score)}`}>
        <View style={[styles.rank, (entry.rank <= 3 || viewer) && styles.leadingRank]}>
          <Footnote style={styles.gold}>{entry.rank.toLocaleString()}</Footnote>
        </View>
        <View style={styles.standingName}>
          <Body>{entry.name ?? 'Guild'}</Body>
          {viewer && <Footnote style={styles.gold}>{guild ? 'Your guild' : 'You'}</Footnote>}
        </View>
        <Body style={styles.standingScore}>{guild ? cupPoints(entry.score) : scoreNumber(entry.score)}</Body>
      </View>;
    })}
  </Surface>;
}

const styles = StyleSheet.create({
  panel: { padding: space.sm + space.xs, gap: space.sm, borderWidth: 1, borderColor: colors.trace },
  hero: { paddingVertical: space.sm, borderColor: colors.copper, alignItems: 'stretch' },
  crest: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  crestPlant: { width: 48, height: 44, opacity: 0.8 },
  crestFrame: { borderWidth: 1, borderColor: colors.copper, backgroundColor: colors.deep, padding: 3, borderRadius: 30 },
  cupCrest: { borderColor: colors.emerald },
  crestInset: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderWidth: 1,
    borderColor: colors.trace, backgroundColor: colors.panel, borderRadius: 24 },
  heroTitle: { fontSize: 31, textAlign: 'center' },
  center: { textAlign: 'center' },
  gold: { color: colors.gold },
  poolLegend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.sm, rowGap: space.xs },
  poolCount: { color: colors.text },
  poolRow: { flexDirection: 'row', justifyContent: 'center', gap: 3 },
  poolCell: { flex: 1, maxWidth: 45, minWidth: 0, height: 39, borderWidth: 1, borderColor: colors.trace,
    borderRadius: 4, backgroundColor: colors.deep, overflow: 'hidden' },
  poolArt: { width: '100%', height: '100%' },
  budgetHeading: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap',
    columnGap: space.sm, rowGap: space.xs },
  pips: { flexDirection: 'row', gap: space.xs },
  shortPips: { maxWidth: 112 },
  pip: { flex: 1, height: 8, borderWidth: 1, borderColor: colors.copper, borderRadius: 2, backgroundColor: colors.deep },
  availablePip: { backgroundColor: colors.gold, borderColor: colors.gold },
  scoreRow: { flexDirection: 'row', gap: space.xs },
  scoreSlot: { flex: 1, minWidth: 0, minHeight: 54, padding: 3, alignItems: 'center', justifyContent: 'center',
    gap: 2, borderWidth: 1, borderColor: colors.copper, borderStyle: 'dashed', borderRadius: 4, backgroundColor: colors.deep },
  filledSlot: { borderStyle: 'solid', backgroundColor: colors.raised },
  emptyScore: { color: colors.muted, fontSize: 15 },
  slotScore: { color: colors.gold, fontSize: 16, fontFamily: fonts.label, alignSelf: 'stretch', textAlign: 'center' },
  milestones: { flexDirection: 'row', position: 'relative' },
  milestone: { flex: 1, alignItems: 'center', gap: space.xs },
  track: { position: 'absolute', left: 0, right: '16.667%', top: 18, height: 4, backgroundColor: colors.trace, borderRadius: 3 },
  trackFill: { height: '100%', backgroundColor: colors.gold, borderRadius: 3 },
  medallion: { width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: colors.copper,
    backgroundColor: colors.deep, alignItems: 'center', justifyContent: 'center' },
  reached: { backgroundColor: colors.gold, borderColor: colors.gold },
  emptyStandings: { padding: space.sm, gap: space.xs, alignItems: 'center', borderWidth: 1,
    borderColor: colors.trace, borderRadius: 5, backgroundColor: colors.deep },
  standing: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.xs, borderWidth: 1,
    borderColor: colors.trace, borderRadius: 5, backgroundColor: colors.deep },
  viewer: { borderColor: colors.gold, backgroundColor: colors.raised },
  rank: { minWidth: 32, minHeight: 32, paddingHorizontal: space.xs, justifyContent: 'center', alignItems: 'center',
    borderWidth: 1, borderRadius: 16, borderColor: colors.trace },
  leadingRank: { borderColor: colors.copper, backgroundColor: colors.panel },
  standingName: { flex: 1, minWidth: 0 },
  standingScore: { maxWidth: '40%', color: colors.gold, textAlign: 'right' },
});
