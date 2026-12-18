import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { readAlmanac, readFinds, recipeTotal, trophySerials } from '../almanac/almanac';
import { api, useGarden } from '../game/native-store';
import { selectOffline } from '../game/store';
import { storage } from '../platform/native-storage';
import { speciesArtId } from '../renderer/SpecimenImage';
import { displayName } from '../renderer/species';
import { TrophyCloche } from '../renderer/TrophyCloche';
import { ReplayPlayer } from '../replay/ReplayPlayer';
import { decodeLatestReplay } from '../replay/latest';
import { selectOwnedTrophies, speciesRarity } from '../social/trophies';
import { colors, space } from '../theme';
import { Badge, Body, Button, Currency, Icon, Label, Notice, SegmentedTabs, Sheet, Surface } from '../ui';
import { useReducedMotion } from './preferences';
import { WingDetails } from './WingDetails';

const museumTabs = [
  { key: 'dome', label: 'Dome', icon: 'dome' },
  { key: 'almanac', label: 'Almanac', icon: 'star' },
  { key: 'wings', label: 'Wings', icon: 'leaf' },
  { key: 'replays', label: 'Replays', icon: 'replay' },
] as const;

type MuseumTab = typeof museumTabs[number]['key'];

export function MuseumSheet({ visible, initialTab = 'dome', cosmeticsAccount, onClose }: {
  readonly visible: boolean;
  readonly initialTab?: MuseumTab;
  readonly cosmeticsAccount: string;
  readonly onClose: () => void;
}) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const state = useGarden(value => value);
  const offline = selectOffline(state);
  const account = !offline && state.connection === 'online' ? state.server?.accountId : undefined;
  const [tab, setTab] = useState<MuseumTab>(initialTab);
  const owned = selectOwnedTrophies(state);
  const hero = owned.find(item => item.mark === 'heirloom') ?? owned[0];
  const rest = owned.filter(item => item !== hero);
  const serials = useMemo(() => trophySerials(account ? readFinds(storage, account) : []), [account, state.server?.snapshot.cursor]);
  const almanac = useMemo(() => account ? readAlmanac(storage, account) : undefined, [account, state.server?.snapshot.cursor]);
  const replay = useQuery({
    queryKey: ['latest-garden-replay', account],
    enabled: visible && tab === 'replays' && !!account,
    staleTime: 0,
    queryFn: ({ signal }) => api.request('/v1/garden/replays/latest', decodeLatestReplay, { signal }),
  });
  const playerWidth = Math.min(360, Math.max(240, Math.floor(width - space.md * 4)));
  const playerHeight = Math.round(playerWidth * 0.72);

  return <Sheet visible={visible} title="Personal Museum" onClose={onClose} scrollCue>
    <SegmentedTabs items={museumTabs} value={tab} onChange={setTab} />

    {tab === 'dome' && <>
      {hero ? <Surface tone="raised" style={styles.heroCard}>
        <TrophyCloche artId={hero.speciesId ? speciesArtId(hero.speciesId, hero.rarity ?? speciesRarity(hero.speciesId)) : ''}
          size={172} lit serial={serials.get(hero.id)} />
        <Badge label={hero.mark === 'heirloom' ? 'Heirloom · Forever Yours' : displayName(hero.mark)} tone="gold" />
        <Body style={styles.heroName}>
          {hero.mark === 'heirloom' ? 'Starfruit Heirloom' : hero.speciesId ? displayName(speciesArtId(hero.speciesId, hero.rarity ?? speciesRarity(hero.speciesId))) : 'Specimen'}
        </Body>
        <Currency kind="appraisal" amount={hero.appraisal} />
      </Surface> : <Notice>Preserve a prized plant from your Conservatory to display it under glass.</Notice>}
      {rest.length > 0 && <View style={styles.grid}>
        {rest.map(item => {
          const art = item.speciesId ? speciesArtId(item.speciesId, item.rarity ?? speciesRarity(item.speciesId)) : '';
          return <Surface key={item.id} tone="raised" style={styles.trophyTile}>
            <TrophyCloche artId={art} size={74} lit serial={serials.get(item.id)} />
            <Body numberOfLines={1} style={styles.small}>{art ? displayName(art) : 'Specimen'}</Body>
            <Currency kind="appraisal" amount={item.appraisal} />
          </Surface>;
        })}
      </View>}
    </>}

    {tab === 'almanac' && <>
      <Surface tone="raised" style={styles.almanacCard}>
        <View style={styles.row}>
          <Icon name="star" size={22} color={colors.gold} />
          <View style={styles.flex}>
            <Label style={styles.gold}>#0001 World Recipe Almanac</Label>
            <Body>{almanac?.discoveries.length ?? 0} of {recipeTotal} storm recipes discovered</Body>
          </View>
        </View>
        <Body muted style={styles.small}>
          Finish unique weather-reaction recipes in your Conservatory to claim permanent world serial numbers and unlock milestone chests at 5, 15, 25, and 40 recipes.
        </Body>
        <Button label="Open Full Almanac & Chests" icon="star" onPress={() => { onClose(); router.push('/almanac'); }} />
      </Surface>
    </>}

    {tab === 'wings' && <WingDetails account={cosmeticsAccount} />}

    {tab === 'replays' && (offline
      ? (state.demo.replayLog
        ? <ReplayPlayer encoded={state.demo.replayLog} width={playerWidth} height={playerHeight} reducedMotion={reducedMotion} />
        : <Notice>No strike replay saved yet. Trigger a storm in your Conservatory to rewatch it here.</Notice>)
      : !account
        ? <Notice>Connect to load your latest Conservatory strike replay.</Notice>
        : replay.isFetching ? <Body muted>Opening your latest strike replay…</Body>
        : replay.isError ? <><Notice>{replay.error.message}</Notice>
            <Button compact variant="secondary" label="Try again" onPress={() => void replay.refetch()} /></>
        : replay.data ? <ReplayPlayer key={replay.data.stormId} storm={replay.data} width={playerWidth} height={playerHeight} reducedMotion={reducedMotion} />
        : <Notice>No strike replay saved yet. Trigger a storm in your Conservatory to rewatch it here.</Notice>)}
  </Sheet>;
}

const styles = StyleSheet.create({
  heroCard: { padding: space.md, alignItems: 'center', gap: 6, borderWidth: 1, borderColor: colors.brass, borderRadius: 10 },
  heroName: { fontSize: 20, color: colors.gold, textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  trophyTile: { width: '48%', padding: space.sm, alignItems: 'center', gap: 4, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  almanacCard: { padding: space.md, gap: space.sm, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  flex: { flex: 1, minWidth: 0 },
  gold: { color: colors.gold },
  small: { fontSize: 14, lineHeight: 19 },
});
