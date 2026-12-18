import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { recordWingMilestone } from '../conservatory/useWings';
import { sentDaresKey } from '../conservatory/ShatterCard';
import { dareFeedback, decodeSentDares } from '../conservatory/shatter';
import { useMetaRewardActions, useMetaRewards } from '../game/meta-client';
import { api, useGarden } from '../game/native-store';
import { storage } from '../platform/native-storage';
import { serialName } from '../renderer/serial';
import { displayName, speciesArtId } from '../renderer/species';
import { TrophyCloche } from '../renderer/TrophyCloche';
import { PeakShareButton } from '../share/PeakShareButton';
import { colors, space } from '../theme';
import { Badge, Body, Button, Icon, Label, Notice, OddsRow, Screen, SegmentedTabs, Surface, Title, type IconName } from '../ui';
import { emitMilestone } from '../ui/MilestoneBanner';
import { emitRewardBurst } from '../ui/RewardBurst';
import {
  decodeAlmanac, emptyAlmanac, families, familyNames, readAlmanac, readFinds, recipeStrikes, recipeTotal, saveAlmanac,
  type Discovery, type Find,
} from './almanac';
import { HerbariumPanel } from './HerbariumPanel';

const almanacTabs = [
  { key: 'recipes', label: 'Recipes', icon: 'star' },
  { key: 'genetics', label: 'Genetics', icon: 'leaf' },
] as const;

const familyIcon: Record<string, IconName> = {
  Conducted: 'lightning',
  Glasswort: 'frost',
  Overload: 'blood_moon',
  Eclipse: 'aurora',
  Rain: 'rain',
  Frost: 'frost',
  Lightning: 'lightning',
  'Blood Moon': 'blood_moon',
  Aurora: 'aurora',
};

function iconForFamily(family: string): IconName {
  if (family in familyIcon) return familyIcon[family]!;
  const lower = family.toLowerCase();
  if (lower.includes('light') || lower.includes('conduct') || lower.includes('arc')) return 'lightning';
  if (lower.includes('frost') || lower.includes('ice') || lower.includes('glass')) return 'frost';
  if (lower.includes('moon') || lower.includes('blood') || lower.includes('over')) return 'blood_moon';
  if (lower.includes('aurora') || lower.includes('eclipse') || lower.includes('astral')) return 'aurora';
  if (lower.includes('rain') || lower.includes('wet') || lower.includes('mist')) return 'rain';
  return 'star';
}

function DiscoveryCard({ discovery, find }: { readonly discovery: Discovery; readonly find: Find | undefined }) {
  const { serial, family } = discovery;
  const strikes = recipeStrikes(family, find);
  const name = find?.artId ? displayName(find.artId) : `${family} recipe`;
  return <Surface tone="raised" style={[styles.card, serial === 1 && styles.worldFirst]}>
    <View accessible accessibilityLabel={`${name}, ${serialName(serial)}`} style={styles.cardBody}>
      <TrophyCloche artId={find?.artId ?? ''} size={104} serial={serial} />
      <Body style={styles.center}>{name}</Body>
      {serial === 1 && <Label style={styles.world}>World discovery</Label>}
      {strikes && <View style={styles.strikes}>{strikes.map((weather, index) => <Icon key={index} name={weather} size={16} />)}</View>}
      <Body muted style={styles.small}>{new Date(discovery.discoveredAtMs).toLocaleDateString()}</Body>
    </View>
    {serial === 1 && <PeakShareButton label="Share #0001"
      peak={{ kind: 'discovery', name, ...(find?.artId ? { artId: find.artId } : {}) }} />}
  </Surface>;
}

export default function AlmanacScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ tab?: string }>();
  const [section, setSection] = useState<'recipes' | 'genetics'>(params.tab === 'genetics' ? 'genetics' : 'recipes');
  const mode = useGarden(state => state.mode);
  const connection = useGarden(state => state.connection);
  const accountId = useGarden(state => state.server?.accountId);
  const garden = useGarden(state => state.server?.snapshot.garden);
  const cursor = useGarden(state => state.server?.snapshot.cursor);
  const online = mode === 'server' && connection === 'online' && !!accountId;
  const meta = useMetaRewards();
  const metaActions = useMetaRewardActions();
  const [busy, setBusy] = useState(false);
  const [chestFeedback, setChestFeedback] = useState('');

  const cached = useMemo(() => accountId ? readAlmanac(storage, accountId) : undefined, [accountId]);
  const query = useQuery({
    queryKey: ['almanac', accountId, cursor], enabled: online, staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const almanac = await api.request('/v1/almanac', decodeAlmanac, { signal });
      if (accountId) {
        saveAlmanac(storage, accountId, almanac);
        recordWingMilestone(accountId, { recipes: almanac.discoveries.map(item => item.recipeId) });
      }
      return almanac;
    }, placeholderData: (previous, q) => q?.queryKey[1] === accountId ? previous : undefined,
  });
  const dares = useQuery({
    queryKey: sentDaresKey(accountId), enabled: online, staleTime: 15_000,
    queryFn: ({ signal }) => api.request('/v1/garden/dares', decodeSentDares, { signal }),
  });
  const almanac = query.data ?? cached ?? emptyAlmanac;
  const finds = useMemo(() => new Map((accountId ? readFinds(storage, accountId) : []).map(find => [find.recipeId, find])),
    [accountId, cursor]);
  const hints = almanac.hints.flatMap(hint => {
    const plant = garden?.plants.find(item => item.plantId === hint.plantId);
    const bed = garden?.beds.find(item => item.bedId === plant?.bedId);
    return plant ? [{ ...hint, name: displayName(speciesArtId(plant.speciesId, plant.rarity)), bed: bed?.number }] : [];
  });
  const answered = dares.data?.filter(dare => dareFeedback(dare)).slice(0, 5) ?? [];

  async function claimMilestone(milestone: 5 | 15 | 25 | 40, label: string, drops?: number, tickets?: number) {
    if (busy) return;
    setBusy(true);
    setChestFeedback('');
    try {
      const res = await metaActions.claimAlmanacMilestone(milestone);
      if (!res.alreadyClaimed) {
        if (tickets) emitRewardBurst({ kind: 'ticket', amount: tickets, label });
        else if (drops) emitRewardBurst({ kind: 'dewdrops', amount: drops, label });
        emitMilestone({ title: `Almanac ${milestone}-Recipe Chest!`, subtitle: label, icon: 'star', sound: false });
      }
      setChestFeedback(`Claimed ${milestone}-recipe milestone: ${label}`);
    } catch (err) {
      setChestFeedback(err instanceof Error ? err.message : 'Couldn’t claim milestone chest.');
    } finally {
      setBusy(false);
    }
  }

  return <Screen compact gutter={16} scrollFade onBack={() => router.canGoBack() ? router.back() : router.replace('/')}>
    <View style={styles.heading}>
      <Title>Almanac</Title>
      <Badge label={`${almanac.discoveries.length} / ${recipeTotal}`} tone="gold" />
    </View>
    <SegmentedTabs items={almanacTabs} value={section} onChange={setSection} />
    {section === 'genetics' ? <HerbariumPanel /> : <>
    <Body muted style={styles.small}>The first gardener worldwide to finish a storm recipe claims permanent serial #0001.</Body>

    {/* Milestone Chests Track (5 / 15 / 25 / 40) — Item 26 */}
    <Surface tone="raised" style={styles.milestoneBox}>
      <View style={styles.heading}>
        <Label style={styles.gold}>Discovery Milestone Chests</Label>
        <Body muted style={styles.tiny}>{almanac.discoveries.length} / 40</Body>
      </View>
      <View style={styles.milestoneTrack}>
        <View style={[styles.milestoneFill, { width: `${Math.min(100, (almanac.discoveries.length / 40) * 100)}%` }]} />
      </View>
      <View style={styles.milestoneRow}>
        {meta.data.almanacMilestones.milestones.map(entry => {
          const ready = entry.unlocked && !entry.claimed;
          return <Pressable key={entry.milestone} disabled={!ready || busy}
            onPress={() => void claimMilestone(entry.milestone, entry.label, entry.promoDewdrops, entry.hatchTickets)}
            style={[styles.chestTile, entry.claimed && styles.chestClaimed, ready && styles.chestReady]}>
            <Icon name={entry.claimed ? 'check' : 'gift'} size={18} color={entry.claimed ? colors.emerald : ready ? colors.gold : colors.muted} />
            <Label style={[styles.chestNum, ready && styles.gold]}>{entry.milestone}</Label>
            <Body numberOfLines={2} style={styles.chestLabel}>{entry.label}</Body>
          </Pressable>;
        })}
      </View>
      {chestFeedback ? <Notice>{chestFeedback}</Notice> : null}
    </Surface>

    {!online && <Notice>{cached || finds.size ? 'Showing your last saved Almanac.' : 'Go online to claim world numbers.'} Recipes only count in your online garden.</Notice>}
    {online && query.isError && <Notice>The Almanac isn’t loading. {cached ? 'Showing your last saved copy.' : 'Try again soon.'}</Notice>}
    {online && query.isPending && !cached && <Body muted>Opening the Almanac…</Body>}
    {almanac.foundingDiscovery && <Surface tone="raised" style={styles.founding}>
      <Badge label="Founding discovery" tone="gold" />
      <Body muted style={styles.small}>You finished a recipe during First Front. Those don’t get a world number.</Body>
    </Surface>}

    {!!hints.length && <>
      <Label>So close</Label>
      {hints.map(hint => <Surface key={hint.plantId} style={styles.hint}>
        <Icon name="star" />
        <Body style={styles.fill}>{hint.name}{hint.bed === undefined ? '' : ` in bed ${hint.bed}`} is {hint.remainingStrikes === 1
          ? 'one strike' : `${hint.remainingStrikes} strikes`} from a {hint.family} recipe.</Body>
      </Surface>)}
    </>}

    {familyNames.map(family => {
      const { total, clue } = families[family];
      const found = almanac.discoveries.filter(item => item.family === family);
      const catIcon = iconForFamily(family);
      return <View key={family} style={styles.family}>
        <View style={styles.heading}>
          <View style={styles.familyTitle}>
            <Icon name={catIcon} size={17} color={colors.gold} />
            <Label>{family}</Label>
          </View>
          <Body muted>{found.length}/{total}</Body>
        </View>
        <Body muted style={styles.small}>{clue}</Body>
        {found.length > 0 && <View style={styles.grid}>
          {found.map(discovery => <DiscoveryCard key={discovery.recipeId} discovery={discovery} find={finds.get(discovery.recipeId)} />)}
        </View>}
        {found.length < total && <View style={styles.silhouettes} accessible accessibilityLabel={`${total - found.length} ${family} recipes still hidden`}>
          {Array.from({ length: total - found.length }, (_, index) => <View key={index} style={styles.silhouette}>
            <Icon name={catIcon} size={20} color={colors.brass} />
            <Body muted style={styles.silNum}>#{found.length + index + 1}</Body>
          </View>)}
        </View>}
      </View>;
    })}

    {!!answered.length && <>
      <Label>Your dares</Label>
      {answered.map(dare => <OddsRow key={dare.code} label={`${dare.plantName} · ${dare.shatterPercent}% shatter`} value={dareFeedback(dare)!} />)}
    </>}
    </>}
  </Screen>;
}

const styles = StyleSheet.create({
  family: { gap: space.xs, marginTop: space.sm },
  familyTitle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  gold: { color: colors.gold },
  milestoneBox: { padding: space.sm, gap: 8, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  milestoneTrack: { height: 6, borderRadius: 3, backgroundColor: colors.deep, overflow: 'hidden' },
  milestoneFill: { height: '100%', backgroundColor: colors.gold },
  milestoneRow: { flexDirection: 'row', gap: 6 },
  chestTile: {
    flex: 1, padding: 6, borderRadius: 8, alignItems: 'center', gap: 2,
    backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  chestReady: { borderColor: colors.gold, borderWidth: 1.5, backgroundColor: colors.raised },
  chestClaimed: { opacity: 0.65, borderColor: colors.emerald },
  chestNum: { fontSize: 12, letterSpacing: 0.5 },
  chestLabel: { fontSize: 10, lineHeight: 12, textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  card: { width: '48%', padding: space.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  cardBody: { alignItems: 'center', gap: 3 },
  worldFirst: { borderWidth: 1, borderColor: colors.gold },
  world: { color: colors.gold, fontSize: 12, letterSpacing: 1 },
  strikes: { flexDirection: 'row', gap: 6 },
  center: { textAlign: 'center' },
  small: { fontSize: 14, lineHeight: 19 },
  tiny: { fontSize: 12 },
  silhouettes: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  silhouette: {
    width: 48, height: 56, alignItems: 'center', justifyContent: 'center', gap: 2, backgroundColor: colors.deep,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, borderTopLeftRadius: 24, borderTopRightRadius: 24,
    borderBottomLeftRadius: 6, borderBottomRightRadius: 6, opacity: 0.72,
  },
  silNum: { fontSize: 10 },
  hint: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.sm },
  founding: { padding: space.sm, gap: space.xs },
  fill: { flex: 1 },
});
