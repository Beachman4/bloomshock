import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { recordWingMilestone } from '../conservatory/useWings';
import { sentDaresKey } from '../conservatory/ShatterCard';
import { dareFeedback, decodeSentDares } from '../conservatory/shatter';
import { api, useGarden } from '../game/native-store';
import { storage } from '../platform/native-storage';
import { serialName } from '../renderer/serial';
import { displayName, speciesArtId } from '../renderer/species';
import { TrophyCloche } from '../renderer/TrophyCloche';
import { PeakShareButton } from '../share/PeakShareButton';
import { colors, space } from '../theme';
import { Badge, Body, Icon, Label, Notice, OddsRow, Screen, Surface, Title } from '../ui';
import { decodeAlmanac, emptyAlmanac, families, familyNames, readAlmanac, readFinds, recipeStrikes, recipeTotal, saveAlmanac,
  type Discovery, type Find } from './almanac';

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
  const mode = useGarden(state => state.mode);
  const connection = useGarden(state => state.connection);
  const accountId = useGarden(state => state.server?.accountId);
  const garden = useGarden(state => state.server?.snapshot.garden);
  const cursor = useGarden(state => state.server?.snapshot.cursor);
  const online = mode === 'server' && connection === 'online' && !!accountId;
  const cached = useMemo(() => accountId ? readAlmanac(storage, accountId) : undefined, [accountId]);
  const query = useQuery({ queryKey: ['almanac', accountId, cursor], enabled: online, staleTime: 15_000,
    queryFn: async ({ signal }) => {
      const almanac = await api.request('/v1/almanac', decodeAlmanac, { signal });
      if (accountId) {
        saveAlmanac(storage, accountId, almanac);
        recordWingMilestone(accountId, { recipes: almanac.discoveries.map(item => item.recipeId) });
      }
      return almanac;
    }, placeholderData: (previous, query) => query?.queryKey[1] === accountId ? previous : undefined });
  const dares = useQuery({ queryKey: sentDaresKey(accountId), enabled: online, staleTime: 15_000,
    queryFn: ({ signal }) => api.request('/v1/garden/dares', decodeSentDares, { signal }) });
  const almanac = query.data ?? cached ?? emptyAlmanac;
  const finds = useMemo(() => new Map((accountId ? readFinds(storage, accountId) : []).map(find => [find.recipeId, find])),
    [accountId, cursor]);
  const hints = almanac.hints.flatMap(hint => {
    const plant = garden?.plants.find(item => item.plantId === hint.plantId);
    const bed = garden?.beds.find(item => item.bedId === plant?.bedId);
    return plant ? [{ ...hint, name: displayName(speciesArtId(plant.speciesId, plant.rarity)), bed: bed?.number }] : [];
  });
  const answered = dares.data?.filter(dare => dareFeedback(dare)).slice(0, 5) ?? [];
  return <Screen compact gutter={16} scrollFade onBack={() => router.canGoBack() ? router.back() : router.replace('/')}>
    <Title>Almanac</Title>
    <Body>{almanac.discoveries.length} of {recipeTotal} recipes found</Body>
    <Body muted>The first gardener to finish a recipe gets #0001 for good. Everyone after gets the next number.</Body>
    {!online && <Notice>{cached || finds.size ? 'Showing your last saved Almanac.' : 'Go online to claim world numbers.'} Recipes only count in your online garden.</Notice>}
    {online && query.isError && <Notice>The Almanac isn’t loading. {cached ? 'Showing your last saved copy.' : 'Try again soon.'}</Notice>}
    {online && query.isPending && !cached && <Body muted>Opening the Almanac…</Body>}
    {almanac.foundingDiscovery && <Surface tone="raised" style={styles.founding}>
      <Badge label="Founding discovery" tone="gold" />
      <Body muted>You finished a recipe during First Front. Those don’t get a world number.</Body>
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
      return <View key={family} style={styles.family}>
        <View style={styles.heading}><Label>{family}</Label><Body muted>{found.length}/{total}</Body></View>
        <Body muted>{clue}</Body>
        <View style={styles.grid}>
          {found.map(discovery => <DiscoveryCard key={discovery.recipeId} discovery={discovery} find={finds.get(discovery.recipeId)} />)}
        </View>
        {found.length < total && <View style={styles.silhouettes} accessible accessibilityLabel={`${total - found.length} ${family} recipes still hidden`}>
          {Array.from({ length: total - found.length }, (_, index) => <View key={index} style={styles.silhouette}>
            <Icon name="leaf" size={24} color={colors.trace} /></View>)}
        </View>}
      </View>;
    })}
    {!!answered.length && <>
      <Label>Your dares</Label>
      {answered.map(dare => <OddsRow key={dare.code} label={`${dare.plantName} · ${dare.shatterPercent}% shatter`} value={dareFeedback(dare)!} />)}
    </>}
  </Screen>;
}

const styles = StyleSheet.create({
  family: { gap: space.sm, marginTop: space.sm },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  card: { width: '48%', padding: space.sm, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  cardBody: { alignItems: 'center', gap: 3 },
  worldFirst: { borderWidth: 1, borderColor: colors.gold },
  world: { color: colors.gold, fontSize: 12, letterSpacing: 1 },
  strikes: { flexDirection: 'row', gap: 6 },
  center: { textAlign: 'center' },
  small: { fontSize: 14 },
  silhouettes: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  silhouette: { width: 44, height: 52, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.deep,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, borderTopLeftRadius: 22, borderTopRightRadius: 22,
    borderBottomLeftRadius: 5, borderBottomRightRadius: 5 },
  hint: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.sm },
  founding: { padding: space.sm, gap: space.xs },
  fill: { flex: 1 },
});
