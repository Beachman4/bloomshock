import { useQuery } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { canonicalArtIdV1, RAID, WEATHER, type GardenStormPayload, type GenePattern, type GeneVariant, type StrikeWeather,
  type Wind } from '@bloomshock/engine';
import { geneFields } from '../game/server-sync';
import { harvestCues, strikeCues, weatherCue } from '../audio/events';
import { playCue } from '../audio/manager';
import { useAmbience, useAudioFocus, useScreenAudio } from '../audio/useAudio';
import { readAlmanac, readFinds } from '../almanac/almanac';
import { BED_EXPANSION_TIERS } from '../game/meta-client';
import type { GardenAction } from '../game/local-garden';
import type { Seed } from '../game/model';
import { api, gardenStore, useGarden } from '../game/native-store';
import {
  selectBottledStorm, selectFirstFront, selectForecast, selectFtueComplete, selectGarden, selectOffline, selectPrompt, selectSeeds,
  selectStormRacks, selectSuncoins,
} from '../game/store';
import { EPOCH_MS } from '../game/weather';
import { practiceCompanions, usePerchedCompanion } from '../hatchery/companion';
import { petArt, petPerk } from '../hatchery/hatchery';
import { ApiError, record } from '../net/api';
import { haptic } from '../platform/haptics';
import { storage } from '../platform/native-storage';
import { decodeInbox } from '../raid/service';
import { companionMood } from '../renderer/companion';
import { ConservatoryCanvas } from '../renderer/ConservatoryCanvas';
import { boardScene, spriteKey, visibleGridLabel } from '../renderer/scene';
import { serialName } from '../renderer/serial';
import { displayName, speciesAbility, speciesArtId } from '../renderer/species';
import { SpecimenImage, warmSpecimenSnapshot } from '../renderer/SpecimenImage';
import { windTravelIcon } from '../renderer/storm-geometry';
import type { CanvasDropPoint, CanvasPop, CanvasStrike } from '../renderer/types';
import { PeakShareButton } from '../share/PeakShareButton';
import { consumeWebHandoffSource } from '../links/route-screen';
import { starterOffer } from '../shop/starter-offer';
import { colors, fonts, space } from '../theme';
import { Badge, Body, Button, Countdown, CurrencyGlyph, formatCountdown, Icon, Label, Notice, Screen, Sheet, Surface, SurfaceBackdrop, Title } from '../ui';
import { DailyQuestsSheet } from '../ui/DailyQuestsSheet';
import { emitMilestone } from '../ui/MilestoneBanner';
import { emitRewardBurst } from '../ui/RewardBurst';
import { decodeGardenStorm, isLocalStormFresh, localStorm, localStormId, takeStorm, withWaitingPlants } from './cascade';
import { ForecastDetails, inspectSpecimenArt, inspectSpecimenSize, LoginDecision, RewardedButton, SpecimenDetails } from './Details';
import { conservatoryHint } from './guide';
import { GuideSheet } from './GuideSheet';
import { HarvestHold } from './HarvestHold';
import { jarOdds, oddsSummary, richOddsPops, type JarOdds } from './jar-odds';
import { MuseumSheet } from './MuseumSheet';
import { GeneReveal, useGeneReveal } from './GeneReveal';
import { OverchargeBar } from './OverchargeBar';
import { GeneBadge } from '../ui/GeneBadge';
import { ProvenanceCard } from '../ui/ProvenanceCard';
import { useReducedMotion } from './preferences';
import { dareCodes, replantSeed, shatterLosses, type ShatterLoss } from './shatter';
import { ShatterCard } from './ShatterCard';
import { StormRack } from './StormRack';
import { useBreakage } from './useBreakage';
import { useCascade } from './useCascade';
import { recordWingMilestone, useWings } from './useWings';
import { amount, boardView, compass, latestStrike, occupiedBeds, specimenOccupants, type PlantView } from './view';

const emptyEvents: readonly Record<string, unknown>[] = [];
const noBeds: readonly { number: number; cell: number }[] = [];
const staleJars = new Set(['STALE_HAND', 'JAR_UNAVAILABLE', 'JAR_COOLDOWN', 'FIRST_FRONT_ENDED', 'RACK_UNAVAILABLE',
  'QUEUED_STRIKE_PENDING', 'NO_ELIGIBLE_STRIKES']);
const discoveryFreshMs = 60_000;
type Page = 'forecast' | 'inspect' | 'trophy' | 'reed' | 'guide' | 'museum' | 'quests' | 'expand';

function seedArt(seed: Seed) {
  return seed.kind === 'titan' ? 'starfruit_titan' : speciesArtId(seed.speciesId, seed.rarity);
}

interface SeedStack {
  readonly key: string;
  readonly seed: Seed;
  readonly count: number;
}

function groupTraySeeds(seeds: readonly Seed[]): readonly SeedStack[] {
  const byKey = new Map<string, SeedStack>();
  for (const seed of seeds) {
    const key = `${seed.speciesId}:${seed.rarity}:${seed.kind}:${seed.growthOverrideMs ?? 'std'}:${seed.mysteryBulb ? 'bulb' : ''}`;
    const existing = byKey.get(key);
    if (existing) byKey.set(key, { ...existing, count: existing.count + 1 });
    else byKey.set(key, { key, seed, count: 1 });
  }
  return [...byKey.values()];
}

function SeedTile({ stack, selected, reduced, onPress, drop }: {
  readonly stack: SeedStack; readonly selected: boolean; readonly reduced: boolean;
  readonly onPress: (seed: Seed) => void; readonly drop: (seed: Seed, point: CanvasDropPoint) => void;
}) {
  const { seed, count } = stack;
  const offset = useSharedValue({ x: 0, y: 0 });
  const pan = useMemo(() => Gesture.Pan().activateAfterLongPress(160).enabled(!reduced)
    .onUpdate(event => { offset.value = { x: event.translationX, y: event.translationY }; })
    .onEnd(event => { scheduleOnRN(drop, seed, { x: event.absoluteX, y: event.absoluteY }); })
    .onFinalize(() => { offset.value = { x: 0, y: 0 }; }), [seed, reduced, offset, drop]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value.x }, { translateY: offset.value.y }] }));
  const artId = seedArt(seed);
  const accent = colors.rarity[seed.rarity];
  return <GestureDetector gesture={pan}>
    <Animated.View style={style}>
      <Pressable accessibilityRole="button" accessibilityState={{ selected }} accessibilityHint="Select a bed to plant"
        onPress={() => onPress(seed)} style={[styles.seed, { borderTopColor: accent }, selected && styles.selectedSeed]}>
        <SurfaceBackdrop rule={false} />
        {count > 1 && <View style={styles.stackBadge}><Text style={styles.stackText}>×{count}</Text></View>}
        {seed.mysteryBulb && <View style={styles.bulbBadge}><Text style={styles.bulbText}>✦ GENE</Text></View>}
        <SpecimenImage artId={artId} width={54} height={46} />
        <Body numberOfLines={1} style={styles.seedName}>{seed.mysteryBulb ? 'Mystery Bulb' : displayName(artId)}</Body>
        <Label numberOfLines={1} style={[styles.seedRarity, { color: seed.mysteryBulb ? '#eae4d5' : accent }]}>
          {seed.mysteryBulb ? 'Guaranteed gene' : displayName(seed.rarity)}
        </Label>
      </Pressable>
    </Animated.View>
  </GestureDetector>;
}

interface TrophyFeedback {
  readonly name: string; readonly appraisal: number; readonly suncoins: number; readonly preserved?: boolean;
  readonly artId?: string; readonly glassBreaker?: boolean;
  readonly gene?: GeneVariant; readonly genePattern?: GenePattern; readonly serial?: number;
  readonly weightGrams?: number; readonly strikes?: number; readonly peakShatterPercent?: number;
}
function trophyFromReceipt(receipt: Record<string, unknown> | undefined, name: string): TrophyFeedback | undefined {
  const body = record(receipt?.harvest) ?? receipt;
  const trophy = record(body?.trophy);
  if (!trophy || typeof trophy.appraisal !== 'number') return undefined;
  return { name, appraisal: trophy.appraisal, suncoins: typeof body?.suncoins === 'number' ? body.suncoins : 0,
    preserved: body?.terminal === 'preserve', ...geneFields(trophy),
    ...(typeof trophy.serial === 'number' ? { serial: trophy.serial } : {}),
    ...(typeof body?.weightGrams === 'number' ? { weightGrams: body.weightGrams } : {}) };
}

export function ConservatoryScreen() {
  const state = useGarden(value => value);
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const router = useRouter();
  const reducedMotion = useReducedMotion();
  const ftueComplete = selectFtueComplete(state);
  useAmbience(ftueComplete);
  const audible = useAudioFocus();
  const sound = useScreenAudio();
  const [page, setPage] = useState<Page>();
  const [dockTab, setDockTab] = useState<'seeds' | 'jars'>('seeds');
  const [userPickedDock, setUserPickedDock] = useState(false);
  const [error, setError] = useState('');
  const [shattered, setShattered] = useState(false);
  const [losses, setLosses] = useState<readonly ShatterLoss[]>([]);
  const [jarWind, setJarWind] = useState<Wind>('N');
  const [armedJar, setArmedJar] = useState<StrikeWeather>();
  const [discovery, setDiscovery] = useState<number>();
  const [seedId, setSeedId] = useState<string>();
  const [selection, setSelection] = useState<{ plantId?: string; cell: number }>();
  const [declinedPrompt, setDeclinedPrompt] = useState<string>();
  const [drop, setDrop] = useState<{ seed: Seed; point: CanvasDropPoint }>();
  const [trophy, setTrophy] = useState<TrophyFeedback>();
  const [reed, setReed] = useState<{ seed: Seed; bed: number }>();
  const inFlight = useRef(false);
  const pageRef = useRef<Page | undefined>(page);
  pageRef.current = page;
  const trophyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => {
    if (trophyTimer.current) clearTimeout(trophyTimer.current);
  }, []);
  const [stageBox, setStageBox] = useState({ width: Math.max(1, Math.floor(windowWidth)), height: Math.max(240, Math.floor(windowHeight * 0.56)) });

  const firstFront = selectFirstFront(state);
  const racks = selectStormRacks(state);
  const demo = state.demo;
  const snapshotGarden = state.server?.snapshot.garden;
  const serverEvents = state.server?.snapshot.events ?? emptyEvents;
  const offline = selectOffline(state);
  const garden = useMemo(() => selectGarden(state),
    [offline, snapshotGarden, demo.offline.board, demo.unlockedBeds, demo.overnightBeds, demo.lanternBed, demo.species]);
  const living = useMemo(() => garden ? specimenOccupants(garden.plants, garden.beds, offline ? emptyEvents : serverEvents) : [],
    [garden, offline, serverEvents]);
  const cascade = useCascade({ reducedMotion, audible, sound });
  const { start: startCascade, frame } = cascade;
  const waiting = frame?.waiting;
  const occupants = useMemo(() => waiting && garden ? withWaitingPlants(living, waiting, garden.columns) : living,
    [living, waiting, garden]);
  const currentBreakage = useBreakage(offline ? demo.userId : state.server?.accountId, living, garden?.beds ?? noBeds,
    offline ? undefined : demo.userId);
  const heldBreakage = useRef(currentBreakage);
  const seenStorms = useRef(new Set<string>());
  const serverStorms = useMemo(() => serverEvents.flatMap(event =>
    event.topic === 'garden.storm' ? decodeGardenStorm(event.payload)?.stormId ?? [] : []), [serverEvents]);
  const hasStorm = serverStorms.length > 0;
  const demoStrike = demo.events.at(-1);
  const stormPending = offline ? !!demoStrike && isLocalStormFresh(demoStrike, Date.now()) && !seenStorms.current.has(localStormId(demoStrike))
    : serverStorms.some(id => !seenStorms.current.has(id));
  if (!frame?.playing && !stormPending) heldBreakage.current = currentBreakage;

  useEffect(() => {
    const requests = garden?.plants.map(plant => {
      const { artId, reactions, weightBucket, gene, genePattern } = inspectSpecimenArt(plant);
      return warmSpecimenSnapshot({ id: plant.plantId, artId, reactions, weightBucket,
        key: spriteKey(artId, reactions, weightBucket, gene, genePattern),
        ...(gene ? { gene, ...(genePattern == null ? {} : { genePattern }) } : {}) }, inspectSpecimenSize);
    });
    return () => requests?.forEach(cancel => cancel());
  }, [garden]);

  const unlockedKey = garden?.beds.map(bed => bed.cell).join(',');
  const unlocked = useMemo(() => unlockedKey === undefined ? undefined : unlockedKey ? unlockedKey.split(',').map(Number) : [], [unlockedKey]);
  const forecast = selectForecast(state);
  const current = forecast?.current;
  const weatherSource = offline ? demo.userId : state.server?.accountId;
  const weatherAudio = useRef<{ audible: boolean; source: typeof weatherSource; weather: typeof current }>(undefined);
  useEffect(() => {
    const previous = weatherAudio.current;
    weatherAudio.current = { audible, source: weatherSource, weather: current };
    if (!audible || !previous?.audible || previous.source !== weatherSource || !previous.weather ||
        !current || previous.weather.weather === current.weather || previous.weather.startsAtMs >= current.startsAtMs ||
        Math.abs(gardenStore.getState().nowMs - current.startsAtMs) > 5000) return;
    const cue = weatherCue(current.weather);
    if (cue) playCue(cue);
  }, [audible, weatherSource, current?.weather, current?.startsAtMs]);

  const seeds = selectSeeds(state);
  const seedStacks = useMemo(() => groupTraySeeds(seeds ?? []), [seeds]);
  const prompt = selectPrompt(state);
  const selected = seeds?.find(seed => seed.id === seedId);
  const selectedAbility = selected && speciesAbility(seedArt(selected));
  const plant = garden?.plants.find(item => item.plantId === selection?.plantId)
    ?? (selection?.plantId?.startsWith('optimistic:')
      ? garden?.plants.find(item => (item.state === 'GROWING' || item.state === 'LOCKED' || item.state === 'COMMITTED') &&
        item.cells.includes(selection.cell))
      : undefined);
  const [onlineStrike, setOnlineStrike] = useState<readonly CanvasStrike[]>();
  const [onlinePop, setOnlinePop] = useState<readonly CanvasPop[]>();
  const priorOccupants = useRef(living);
  const seen = useRef<number | undefined>(undefined);
  const online = state.mode === 'server' && state.connection === 'online';
  const [starterAccount, setStarterAccount] = useState<string>();
  const account = online ? state.server?.accountId : undefined;
  const firstHarvest = state.server?.firstHarvestAtMs;
  const geneReveal = useGeneReveal(offline ? 'demo:' + demo.userId : state.server?.accountId, garden?.plants, state.nowMs);

  useEffect(() => {
    if (!ftueComplete) return;
    const handoff = consumeWebHandoffSource();
    if (!handoff) return;
    emitMilestone({
      title: 'Welcome from bloomshock.app!',
      subtitle: '1× Welcome Hatch Ticket waiting in Hatchery · Starter Row ready',
      icon: 'gift',
    });
    if (online && !state.server?.profile.rowId && state.server?.profile.handle) {
      void api.request('/v1/row/join', record, { method: 'POST', body: {} })
        .then(() => gardenStore.getState().sync())
        .catch(() => undefined);
    }
  }, [ftueComplete, online, state.server?.profile.rowId, state.server?.profile.handle]);

  useEffect(() => {
    if (!account || firstHarvest === undefined) return;
    const offer = starterOffer(storage, account, firstHarvest, gardenStore.getState().nowMs, true);
    if (!offer.visible) return;
    offer.shown();
    setStarterAccount(account);
  }, [account, firstHarvest]);

  const inbox = useQuery({ queryKey: ['conservatory-inbound', state.server?.accountId, state.server?.snapshot.cursor],
    queryFn: ({ signal }) => api.request('/v1/raid/inbound', decodeInbox, { signal }), enabled: online, staleTime: 30_000 });
  const incoming = inbox.data?.inbound.find(raid => raid.status === 'LOCKED' || raid.status === 'COMMITTED');
  const handledNotification = useRef(0);
  useEffect(() => {
    if (!online || state.notificationRefresh === handledNotification.current) return;
    let active = true;
    void inbox.refetch().then(({ data }) => {
      if (!active || !data) return;
      handledNotification.current = state.notificationRefresh;
      if (!data.inbound.some(item => item.status === 'LOCKED' || item.status === 'COMMITTED')) setPage('forecast');
    });
    return () => { active = false; };
  }, [online, state.notificationRefresh, inbox.refetch]);

  const lastSeen = useRef(new Map<string, PlantView>());
  const beginStorm = useCallback((storm: GardenStormPayload) => {
    const latest = gardenStore.getState();
    const { profile, snapshot } = latest.mode === 'server' && latest.server ? latest.server : {};
    const broken = shatterLosses(storm, lastSeen.current, snapshot && !profile?.privacyEnabled ? dareCodes(snapshot.events) : undefined);
    if (broken.length) setLosses(broken);
    setOnlineStrike(undefined);
    setOnlinePop(undefined);
    startCascade(storm, new Set(selectGarden(latest)?.plants.flatMap(item => item.glassShell ? [Math.min(...item.cells)] : [])));
  }, [startCascade]);

  useLayoutEffect(() => {
    if (offline) return;
    const storm = takeStorm(serverEvents, seenStorms.current, gardenStore.getState().nowMs);
    if (storm) beginStorm(storm);
  }, [offline, serverEvents, beginStorm]);

  useEffect(() => {
    if (offline) return;
    for (const { topic, payload, createdAtMs } of serverEvents) {
      const serial = topic === 'garden.discovery' ? record(payload)?.serial : undefined;
      if (typeof serial !== 'number' || typeof createdAtMs !== 'number' ||
          gardenStore.getState().nowMs - createdAtMs > discoveryFreshMs) continue;
      setDiscovery(serial);
      emitMilestone({ title: `World Recipe ${serialName(serial)}!`, subtitle: 'Logged in your Personal Almanac', icon: 'star' });
    }
  }, [offline, serverEvents]);

  useEffect(() => {
    if (offline || hasStorm) return;
    const targets = [...living, ...priorOccupants.current];
    priorOccupants.current = living;
    const hit = latestStrike(serverEvents, targets, gardenStore.getState().nowMs);
    if (!hit || seen.current === hit.id) return;
    seen.current = hit.id;
    setOnlineStrike([hit.animation]);
    setOnlinePop(hit.pop ? [hit.pop] : undefined);
    setShattered(hit.shattered);
    haptic(hit.shattered ? 'warning' : 'strike');
  }, [offline, hasStorm, serverEvents, living]);

  const serverCursor = state.server?.snapshot.cursor;
  const recipeAccount = state.server?.accountId;
  useEffect(() => {
    if (!recipeAccount) return;
    recordWingMilestone(recipeAccount, { recipes: [...readAlmanac(storage, recipeAccount)?.discoveries ?? [],
      ...readFinds(storage, recipeAccount)].map(item => item.recipeId) });
  }, [recipeAccount, serverCursor]);

  const liveSource = offline ? 'demo:' + demo.userId
    : online && !state.server?.snapshot.catchingUp ? state.server?.accountId : undefined;
  const strikeAudio = useRef<{ source: typeof liveSource; cursor: typeof serverCursor; audible: boolean }>(undefined);
  useEffect(() => {
    const prior = strikeAudio.current;
    strikeAudio.current = { source: liveSource, cursor: serverCursor, audible };
    if (!audible || !liveSource || !prior?.audible || prior.source !== liveSource) return;
    if (offline || hasStorm) return;
    const previousCursor = prior.cursor;
    if (previousCursor === undefined || serverCursor === undefined || previousCursor >= serverCursor) return;
    const now = gardenStore.getState().nowMs;
    const strikes = serverEvents.flatMap(event => {
      if (event.topic !== 'garden.strike' || typeof event.id !== 'number' || event.id <= previousCursor ||
          typeof event.createdAtMs !== 'number' || Math.abs(now - event.createdAtMs) > 3500) return [];
      const data = record(event.payload);
      return data ? [{ weather: data.weather, reaction: data.reaction, outcome: data.outcome,
        depth: Array.isArray(data.strikes) ? data.strikes.length : 0 }] : [];
    });
    sound(strikeCues(strikes));
  }, [audible, liveSource, offline, hasStorm, serverCursor, serverEvents, sound]);

  useLayoutEffect(() => {
    if (!offline || !demoStrike || !isLocalStormFresh(demoStrike, Date.now()) ||
        seenStorms.current.has(localStormId(demoStrike))) return;
    seenStorms.current.add(localStormId(demoStrike));
    beginStorm(localStorm(demoStrike, demo, demoStrike.wind ?? current?.wind ?? 'N'));
  }, [offline, demoStrike, beginStorm, demo, current?.wind]);

  useLayoutEffect(() => {
    for (const item of garden?.plants ?? []) {
      if (item.state === 'GROWING' || item.state === 'LOCKED' || item.state === 'COMMITTED') lastSeen.current.set(item.plantId, item);
    }
  }, [garden]);

  useEffect(() => {
    if (!shattered) return;
    const feedback = setTimeout(() => setShattered(false), 6400);
    return () => clearTimeout(feedback);
  }, [shattered]);

  const perform = useCallback((action: GardenAction, success?: () => void) => {
    if (inFlight.current) return;
    const isPlant = action.type === 'plant';
    const isMove = action.type === 'move';
    if (!isPlant) inFlight.current = true;
    setError('');
    const before = gardenStore.getState();
    const targetId = action.type === 'resolvePrompt' ? selectPrompt(before)?.plantId :
      action.type === 'harvest' || action.type === 'preserve' ? action.plantId : undefined;
    const target = targetId ? selectGarden(before)?.plants.find(item => item.plantId === targetId) : undefined;
    const genetic = target && 'gene' in target ? target as { gene?: GeneVariant; genePattern?: GenePattern; peakShatterPercent?: number } : undefined;
    const flight = before.dispatch(action);
    if (isPlant) {
      setSeedId(undefined);
      success?.();
      sound(['garden_plant']);
      haptic('select');
    } else if (isMove) {
      success?.();
      sound(['garden_move']);
      haptic('select');
    }
    void flight.then(receipt => {
      if (!isPlant && !isMove) success?.();
      if (action.type === 'speedUp') {
        playCue('reward_comp');
        haptic('success');
      }
      if (action.type === 'unlockBeds') {
        emitMilestone({ title: 'Conservatory Expanded!', subtitle: 'New glasshouse beds ready for planting', icon: 'dome' });
      }
      if (action.type === 'unleashBottle') playCue('jar_uncork');
      if ((action.type === 'fireFirstFront' && !action.discard) || action.type === 'fireStormRack') {
        playCue('jar_uncork');
        const storm = decodeGardenStorm(receipt?.storm);
        const delivered = gardenStore.getState().server?.snapshot.events.some(event => record(event.payload)?.stormId === storm?.stormId);
        if (storm && !delivered && !seenStorms.current.has(storm.stormId)) {
          seenStorms.current.add(storm.stormId);
          beginStorm(storm);
        }
      }
      if (action.type === 'captureBottle') sound(['cloche_place']);
      if (action.type === 'buyBellJar') sound(['shop_buy']);
      if (action.type === 'harvest' || action.type === 'preserve' || (action.type === 'resolvePrompt' && action.choice === 'harvest')) {
        const fromModal = pageRef.current === 'inspect' || action.type === 'resolvePrompt';
        const after = gardenStore.getState();
        const local = after.demo.trophies.length > before.demo.trophies.length ? after.demo.trophies.at(-1) : undefined;
        const artId = target ? (target.kind === 'titan' ? 'starfruit_titan' : speciesArtId(target.speciesId, target.rarity)) :
          local ? speciesArtId(local.speciesId, 'mythic') : undefined;
        const name = artId ? displayName(artId) : 'Plant';
        const feedback = local ? { name, appraisal: local.appraisal, suncoins: after.demo.suncoins - before.demo.suncoins } :
          trophyFromReceipt(receipt, name);
        if (target?.rarity === 'prismatic') haptic('strike');
        haptic('success');
        sound(harvestCues(target?.rarity, action.type === 'preserve'));
        if (feedback) {
          if (feedback.suncoins > 0) emitRewardBurst({ kind: 'suncoins', amount: feedback.suncoins, sound: false });
          setTrophy({ ...feedback, ...(artId ? { artId } : {}),
            ...(target ? { strikes: target.strikes.length } : {}),
            ...(genetic?.peakShatterPercent !== undefined ? { peakShatterPercent: genetic.peakShatterPercent } : {}),
            ...(!feedback.gene && genetic?.gene ? { gene: genetic.gene, ...(genetic.genePattern === undefined ? {} : { genePattern: genetic.genePattern }) } : {}),
            glassBreaker: (target?.weightGrams ?? 0) >= 250_000 || (target?.strikes.length ?? 0) >= 4 });
          if (trophyTimer.current) {
            clearTimeout(trophyTimer.current);
            trophyTimer.current = undefined;
          }
          if (fromModal) {
            trophyTimer.current = setTimeout(() => {
              trophyTimer.current = undefined;
              setPage('trophy');
            }, 180);
          } else {
            setPage('trophy');
          }
        }
      }
    }).catch(value => {
      setError(value instanceof Error ? value.message : 'That didn’t work. Try again.');
      if (value instanceof ApiError && staleJars.has(value.code)) void gardenStore.getState().sync();
    })
      .finally(() => { if (!isPlant) inFlight.current = false; });
  }, [sound, beginStorm]);

  const plantAt = useCallback((seed: Seed, cell: number) => {
    const liveGarden = selectGarden(gardenStore.getState());
    const bed = liveGarden?.beds.find(item => item.cell === cell);
    if (!bed) return;
    if (liveGarden && occupiedBeds(liveGarden.beds, liveGarden.plants).has(cell)) {
      setError('Choose an empty bed.');
      return;
    }
    if (seed.kind === 'copper_reed') {
      setReed({ seed, bed: bed.number });
      setPage('reed');
      return;
    }
    perform({ type: 'plant', bed: bed.number, seedId: seed.id });
  }, [perform]);

  const onCell = useCallback((cell: number) => {
    const bed = garden?.beds.find(item => item.cell === cell);
    const occupant = bed && occupants.find(item => item.cellId === cell ||
      garden?.plants.some(itemPlant => itemPlant.plantId === item.id && itemPlant.cells.includes(cell)));
    if (occupant) {
      setSelection({ cell, plantId: occupant.id });
      setPage('inspect');
      haptic('select');
    } else if (selected) plantAt(selected, cell);
    else setSelection({ cell });
  }, [garden, occupants, selected, plantAt]);

  const onDrag = useCallback((seed: Seed, point: CanvasDropPoint) => {
    setSeedId(seed.id);
    setDrop({ seed, point });
  }, []);
  const onDrop = useCallback((cell: number) => {
    setDrop(undefined);
    if (drop) plantAt(drop.seed, cell);
  }, [drop, plantAt]);
  const onSeed = useCallback((seed: Seed) => setSeedId(prior => prior === seed.id ? undefined : seed.id), []);
  const close = useCallback(() => {
    if (trophyTimer.current) {
      clearTimeout(trophyTimer.current);
      trophyTimer.current = undefined;
    }
    setPage(undefined);
    setError('');
  }, []);
  const pick = (value: Page) => () => {
    if (trophyTimer.current) {
      clearTimeout(trophyTimer.current);
      trophyTimer.current = undefined;
    }
    setError('');
    setPage(value);
  };
  const redirectReed = (wind: Wind) => {
    if (reed) perform({ type: 'plant', bed: reed.bed, seedId: reed.seed.id, redirect: wind }, close);
  };

  const jarBoard = useMemo(() => offline ? demo.offline.board : garden && boardView(garden), [offline, demo.offline.board, garden]);
  const jarSpecies = useMemo(() => new Map(garden?.plants.map(item => [item.plantId, item.speciesId])), [garden]);
  const jarPreviews = new Map<StrikeWeather, readonly JarOdds[]>();
  const readJar = (weather: StrikeWeather) => {
    const cached = jarPreviews.get(weather);
    if (cached) return cached;
    const odds = jarBoard ? jarOdds(jarBoard, weather, jarWind, state.nowMs, firstFront ? 'first_front' : 'ordinary',
      offline ? undefined : item => canonicalArtIdV1(jarSpecies.get(item.id) ?? 'flora', item.rarity)) : [];
    jarPreviews.set(weather, odds);
    return odds;
  };
  const bedName = (cell: number) => `Bed ${garden?.beds.find(bed => bed.cell === cell)?.number ?? cell + 1}`;
  const cosmeticsAccount = (offline ? undefined : state.server?.accountId) ?? practiceCompanions;
  const pet = usePerchedCompanion(cosmeticsAccount);
  const wing = useWings(cosmeticsAccount).chosen;
  const mood = companionMood(frame);
  const companion = useMemo(() => pet ? { artId: petArt(pet), mood, perkLabel: petPerk(pet).short } : undefined, [pet, mood]);

  const activeJars = firstFront ? firstFront.hand : (racks[0]?.jars ?? []);
  const hasJars = activeJars.length > 0;
  const hasJarTargets = hasJars && activeJars.some(weather => readJar(weather).length > 0);
  const effectiveDock = !hasJars ? 'seeds' : userPickedDock ? dockTab : (hasJarTargets ? 'jars' : 'seeds');

  const layout = garden?.rows === 4 ? '4x4' : garden?.rows === 3 ? '3x4' : '2x2';
  const boardGeom = useMemo(() => boardScene(layout, stageBox.width, stageBox.height, [], undefined, unlocked), [layout, stageBox.width, stageBox.height, unlocked]);

  if (!ftueComplete) return <Redirect href="/ftue" />;

  const [loss] = losses;
  const lostBed = loss && garden?.beds.find(bed => bed.cell === loss.cell);
  const replacement = loss && lostBed && garden && !occupiedBeds(garden.beds, garden.plants).has(loss.cell)
    ? replantSeed(loss, seeds ?? []) : undefined;
  const replant = () => {
    setLosses([]);
    if (replacement && lostBed) perform({ type: 'plant', bed: lostBed.number, seedId: replacement.id });
  };

  const threat = current && current.weather !== 'clear' ? current : forecast?.exact.find(epoch => epoch.weather !== 'clear');
  const now = state.nowMs;
  const livePrompt = !page && !loss && !frame?.playing && prompt && declinedPrompt !== prompt.promptId ? prompt : null;
  const name = plant ? displayName(plant.kind === 'titan' ? 'starfruit_titan' : speciesArtId(plant.speciesId, plant.rarity)) : 'Plant';
  const summary = garden ? visibleGridLabel(layout, unlocked, occupiedBeds(garden.beds, garden.plants)) : undefined;
  const livingFlora = (garden?.plants ?? []).filter(item =>
    (item.kind === 'flora' || item.kind === 'titan') && (item.state === 'GROWING' || item.state === 'LOCKED' || item.state === 'COMMITTED'));
  const grownCount = livingFlora.filter(item => item.readyAtMs <= now).length;
  const growingCount = livingFlora.length - grownCount;
  const exposedCount = livingFlora.filter(item => item.readyAtMs <= now && item.strikes.length >= RAID.beaconStacks).length;
  const hintText = conservatoryHint({
    hasPrompt: Boolean(prompt), hasInboundRaid: Boolean(incoming), hasSelectedSeed: Boolean(selected),
    hasJars, hasJarTargets, grownCount, growingCount, exposedCount,
    openBeds: summary?.openBeds ?? 0, seedCount: seeds?.length ?? 0,
  });

  const unlockedCount = garden?.beds.length ?? 4;
  const nextBedTier = BED_EXPANSION_TIERS.find(tier => tier.beds > unlockedCount) ?? null;
  const contracts = state.server?.profile.dailyContracts ?? null;
  const suncoins = selectSuncoins(state);

  const showModalPage = page === 'forecast' || page === 'trophy' || page === 'reed' || page === 'expand';
  const showCard = loss && !frame && !stormPending && !page;
  const sheetTitle = page === 'forecast' ? 'Storm Forecast'
    : page === 'reed' ? 'Aim Copper Reed'
    : page === 'expand' ? 'Expand Conservatory'
    : trophy?.glassBreaker && !trophy.preserved ? 'Glass-Breaker Harvest'
    : trophy?.preserved ? 'Plant Preserved' : 'Harvest Trophy';

  return <Screen scroll={false} compact gutter={0}>
    <View style={styles.root}>
      {/* Full-bleed Glasshouse Stage (~62–68% viewport height) */}
      <View style={styles.stage} onLayout={event => {
        const w = Math.max(1, Math.floor(event.nativeEvent.layout.width));
        const h = Math.max(200, Math.floor(event.nativeEvent.layout.height));
        setStageBox(prev => prev.width === w && prev.height === h ? prev : { width: w, height: h });
      }}>
        <ConservatoryCanvas width={stageBox.width} height={stageBox.height} boardSize={layout} occupants={occupants} unlockedCells={unlocked}
          weather={current?.weather} wind={current?.wind} threat={armedJar ? { weather: armedJar, wind: jarWind } : threat}
          companion={companion} wing={wing}
          pops={(armedJar && !frame?.playing ? richOddsPops(readJar(armedJar)) : undefined) ?? frame?.pops ?? (offline ? undefined : onlinePop)}
          strikeEvents={frame ? cascade.strikes : offline ? undefined : onlineStrike}
          cascade={frame} onCascadeSkip={frame?.playing ? cascade.skip : undefined} breakage={heldBreakage.current}
          selectedCell={selection?.cell} onCellPress={onCell} onCellDrop={onDrop} dropPoint={drop?.point}
          paused={Boolean(page || livePrompt || showCard)} reducedMotion={reducedMotion} />

        {/* Diegetic On-Board Plant Badges & Growth Rings (Item 17) */}
        {!frame?.playing && garden && <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {livingFlora.map(item => {
            const cellIndex = item.cells[0] ?? garden.beds.find(b => b.bedId === item.bedId)?.cell;
            const rect = cellIndex === undefined ? undefined : boardGeom.trays[cellIndex];
            if (!rect) return null;
            const growing = item.readyAtMs > now;
            const span = item.plantedAtMs != null && item.readyAtMs > item.plantedAtMs ? item.readyAtMs - item.plantedAtMs : 1;
            const pct = growing ? Math.min(96, Math.max(6, Math.round(((now - (item.plantedAtMs ?? now)) / span) * 100))) : 100;
            return <View key={item.plantId} style={[styles.boardBadgeWrap, { left: rect.x, top: rect.y + rect.height - 28, width: rect.width }]}>
              {growing ? <View style={styles.growBadge}>
                <View style={styles.growMiniTrack}><View style={[styles.growMiniFill, { width: `${pct}%` }]} /></View>
                <Text style={styles.growMiniText}>{formatCountdown(item.readyAtMs, now)}</Text>
              </View> : <View style={styles.readyColumn}>
                {'gene' in item && item.gene && <GeneBadge gene={item.gene} compact style={styles.boardGene} />}
                <View style={[styles.readyBadge, item.strikes.length >= 2 && styles.stackReadyBadge]}>
                  <Text style={styles.readyBadgeText}>
                    {item.strikes.length >= 2 ? `⚡ ${item.strikes.length}-STACK` : 'READY'}
                    {item.glassShell ? ' 🛡' : ''}
                  </Text>
                </View>
              </View>}
            </View>;
          })}
        </View>}

        {/* Living Weather Circuit: Balatro-style OVERCHARGED bar when 2+ reactions chain in one storm */}
        {frame?.overcharged && <OverchargeBar chain={frame.chain} reducedMotion={reducedMotion} />}

        {/* Floating Top-Left Translucent Weather Pill (Item 7) */}
        <Pressable accessibilityRole="button" accessibilityLabel="Open Storm Forecast and Bottling"
          onPress={pick('forecast')} style={({ pressed }) => [styles.weatherPill, pressed && styles.pressed]}>
          <Icon name={current?.weather ?? 'clear'} size={16} color={colors.gold} />
          <Text numberOfLines={1} style={styles.pillText}>{current ? displayName(current.weather) : 'Weather'}</Text>
          {current && <>
            <Icon name={windTravelIcon(current.wind)} size={12} color={colors.brass} />
            <Text style={styles.pillMuted}>{current.wind}</Text>
            <Text style={styles.pillTimer}>{formatCountdown(current.startsAtMs + EPOCH_MS, now)}</Text>
          </>}
          <Icon name="chevron" size={11} color={colors.brass} />
        </Pressable>

        {/* Floating Top-Right Contract Pill (Item 21) */}
        <Pressable accessibilityRole="button" accessibilityLabel="Open Daily Contracts and Welcome Quests"
          onPress={pick('quests')} style={({ pressed }) => [styles.contractPill, pressed && styles.pressed]}>
          <Icon name={contracts?.completed ? 'check' : 'gift'} size={14} color={contracts?.completed ? colors.emerald : colors.gold} />
          <Text numberOfLines={1} style={styles.pillText}>
            {contracts
              ? (contracts.completed ? `Shift ${contracts.completedToday}/${contracts.totalToday}`
                : <>Harvest {contracts.harvests}/{contracts.target} · +{contracts.reward} <CurrencyGlyph kind="suncoins" /></>)
              : 'Daily Quests'}
          </Text>
        </Pressable>

        {/* Floating Bottom-Left Diegetic Museum Glass-Cabinet Trigger (Item 8) */}
        <Pressable accessibilityRole="button" accessibilityLabel="Open Personal Museum"
          onPress={pick('museum')} style={({ pressed }) => [styles.museumPill, pressed && styles.pressed]}>
          <Icon name="dome" size={15} color={colors.gold} />
          <Text style={styles.pillText}>Museum</Text>
        </Pressable>

        {/* Floating Bottom-Right Bed Expansion Milestone Chip (Item 24) */}
        {nextBedTier && <Pressable accessibilityRole="button" accessibilityLabel={`Expand to ${nextBedTier.beds} beds`}
          onPress={pick('expand')} style={({ pressed }) => [styles.expandPill, pressed && styles.pressed]}>
          <Icon name="garden" size={14} color={colors.gold} />
          <Text style={styles.pillText}>{unlockedCount}→{nextBedTier.beds} Beds</Text>
        </Pressable>}
      </View>

      {/* Actionable Alert Strip (only shown when something needs immediate attention) */}
      {(incoming || shattered || discovery !== undefined || (prompt && !livePrompt) || (error && !livePrompt && !page) ||
        (!!account && starterAccount === account && starterOffer(storage, account, firstHarvest, now).visible)) &&
        <View style={styles.alertBar}>
          {incoming && <Pressable onPress={() => router.push({ pathname: '/raid/[id]', params: { id: incoming.id } })} style={styles.inboundChip}>
            <Label style={styles.crimsonLabel}>RAID INBOUND ›</Label>
            {incoming.status === 'LOCKED' && incoming.commitAtMs !== undefined &&
              <Countdown label="Starts in" endsAtMs={incoming.commitAtMs} nowMs={now} />}
          </Pressable>}
          {shattered && <Notice tone="danger">A plant shattered.</Notice>}
          {discovery !== undefined && <Button compact label={`New Recipe ${serialName(discovery)} ›`} icon="star" variant="secondary"
            onPress={() => { setDiscovery(undefined); router.push('/almanac'); }} />}
          {!!prompt && !livePrompt && <Button compact label={`${displayName(prompt.weather)} strike waiting ›`}
            variant="risk" onPress={() => setDeclinedPrompt(undefined)} />}
          {error && !livePrompt && !page ? <Notice tone="danger">{error}</Notice> : null}
          {!!account && starterAccount === account && starterOffer(storage, account, firstHarvest, now).visible &&
            <Button compact label="View Welcome Crate ›" variant="secondary"
              onPress={() => router.push({ pathname: '/store', params: { offer: 'starter' } })} />}
        </View>}

      {/* Sticky Bottom Action Dock: [Seeds] | [Storm Jars] (Item 7) */}
      <Surface tone="panel" style={styles.dock}>
        <View style={styles.dockHeader}>
          <View style={styles.dockTabs}>
            <Pressable accessibilityRole="tab" accessibilityState={{ selected: effectiveDock === 'seeds' }}
              onPress={() => { setDockTab('seeds'); setUserPickedDock(true); }}
              style={[styles.dockTab, effectiveDock === 'seeds' && styles.dockTabActive]}>
              <Icon name="leaf" size={14} color={effectiveDock === 'seeds' ? colors.gold : colors.muted} />
              <Text style={[styles.dockTabText, effectiveDock === 'seeds' && styles.dockTabTextActive]}>
                Seeds ({seeds?.length ?? 0})
              </Text>
            </Pressable>
            {hasJars && <Pressable accessibilityRole="tab" accessibilityState={{ selected: effectiveDock === 'jars' }}
              onPress={() => { setDockTab('jars'); setUserPickedDock(true); }}
              style={[styles.dockTab, effectiveDock === 'jars' && styles.dockTabActive]}>
              <Icon name="jar" size={14} color={effectiveDock === 'jars' ? colors.gold : colors.muted} />
              <Text style={[styles.dockTabText, effectiveDock === 'jars' && styles.dockTabTextActive]}>
                Storm Jars ({activeJars.length})
              </Text>
              {hasJarTargets && <View style={styles.dockDot} />}
            </Pressable>}
          </View>
          <Text numberOfLines={1} style={styles.dockHint}>
            {selectedAbility ?? (selected ? 'Tap a bed' : effectiveDock === 'jars' ? 'Hold a jar' : 'Tap a bed')}
          </Text>
        </View>

        {effectiveDock === 'jars' && hasJars ? (
          <StormRack firstFront={firstFront} racks={racks} nowMs={now} wind={jarWind} onWind={setJarWind} reducedMotion={reducedMotion}
            disabled={state.pending || !!frame?.playing || stormPending || !!loss || !!prompt} perform={perform}
            note={prompt ? 'Answer the waiting strike first.' : undefined} onArm={setArmedJar}
            hasTargets={weather => readJar(weather).length > 0}
            describe={weather => oddsSummary(readJar(weather), bedName)} />
        ) : seedStacks.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} removeClippedSubviews={false}
            contentContainerStyle={styles.seedRow}>
            {seedStacks.map(stack => <SeedTile key={stack.key} stack={stack} selected={stack.seed.id === seedId}
              onPress={onSeed} drop={onDrag} reduced={reducedMotion} />)}
          </ScrollView>
        ) : (
          <View style={styles.emptyTray}>
            <Body muted style={styles.small}>{seeds === null ? 'Loading seeds…' : 'Seed tray empty'}</Body>
            <Button compact icon="shop" label="Get Seeds" variant="secondary" onPress={() => router.push('/(tabs)/shop')} />
          </View>
        )}
      </Surface>
    </View>

    {showCard && <ShatterCard key={loss.plantId} losses={losses} accountId={account} onReplant={replant} onClose={() => setLosses([])}
      replant={replacement && displayName(seedArt(replacement))} />}

    {livePrompt && <Sheet visible title={(() => {
      const bedId = garden?.plants.find(item => item.plantId === livePrompt.plantId)?.bedId;
      const bed = garden?.beds.find(item => item.bedId === bedId);
      return bed ? `Strike waiting · Bed ${bed.number}` : 'Strike waiting';
    })()} onClose={() => { setDeclinedPrompt(livePrompt.promptId); setError(''); }}
      footer={<HarvestHold harvestDisabled={state.pending} holdDisabled={state.pending} shatterPercent={livePrompt.shatterPercent}
        onHarvest={() => perform({ type: 'resolvePrompt', promptId: livePrompt.promptId, choice: 'harvest' })}
        onHold={() => perform({ type: 'resolvePrompt', promptId: livePrompt.promptId, choice: 'hold' })} />}>
      <LoginDecision prompt={livePrompt} gene={(() => {
        const target = garden?.plants.find(item => item.plantId === livePrompt.plantId);
        return target && 'gene' in target ? target.gene ?? null : null;
      })()} />
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </Sheet>}

    {page === 'inspect' && plant && garden && <SpecimenDetails key={plant.plantId} title={name}
      state={state} plant={plant} garden={garden} forecast={forecast} perform={perform} close={close} error={error} />}

    {showModalPage && <Sheet visible title={sheetTitle} onClose={close} scrollCue>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {page === 'forecast' && <ForecastDetails forecast={forecast} now={now}
        bottle={offline ? demo.bottle : state.server?.bottle} jar={selectBottledStorm(state)}
        pending={state.pending} perform={perform} close={close} />}
      {page === 'trophy' && trophy && <>
        <Label>{trophy.name}</Label>
        {trophy.gene && <GeneBadge gene={trophy.gene} latin />}
        <Title style={{ color: colors.copper }}>{amount(trophy.appraisal)} <CurrencyGlyph kind="appraisal" /></Title>
        {(() => {
          const provenance = { species: trophy.name, gene: trophy.gene, weightGrams: (trophy.strikes ?? 0) >= 2 ? trophy.weightGrams : null,
            stormsSurvived: trophy.strikes ?? null, peakShatterPercent: trophy.peakShatterPercent ?? null,
            cultivatedBy: state.server?.profile.privacyEnabled ? null : state.server?.profile.handle ?? null,
            recordedAtMs: now, serial: trophy.serial ?? null };
          return <>
            <ProvenanceCard card={provenance} />
            <PeakShareButton label="Share trophy" peak={{ kind: 'trophy', ...trophy, provenance }} />
          </>;
        })()}
        {!trophy.preserved && <>
          <Body><CurrencyGlyph kind="suncoins" /> {amount(trophy.suncoins)} earned</Body>
          <RewardedButton placement="harvest_bonus" />
        </>}
      </>}
      {page === 'reed' && <>
        <Body>Where should it send lightning?</Body>
        <View style={styles.tools}>{WEATHER.winds.map(wind => <Button key={wind} label={compass[wind]} variant="secondary"
          onPress={() => redirectReed(wind)} />)}</View>
      </>}
      {page === 'expand' && <>
        <Body muted>Unlock more glasshouse beds to chain larger storms and place 2×2 Titans.</Body>
        {BED_EXPANSION_TIERS.map(tier => {
          const owned = unlockedCount >= tier.beds;
          const isNext = nextBedTier?.beds === tier.beds;
          return <Surface key={tier.beds} tone={isNext ? 'raised' : 'panel'} style={[styles.tierRow, isNext && styles.tierNext]}>
            <View style={styles.tierCopy}>
              <Label style={isNext ? { color: colors.gold } : undefined}>{tier.grid} · {tier.label}</Label>
              <Body muted style={styles.small}>
                {owned ? 'Unlocked' : <>Unlock for {tier.suncoins.toLocaleString()} <CurrencyGlyph kind="suncoins" /></>}
              </Body>
            </View>
            {owned ? <Badge label="Owned" tone="emerald" />
              : isNext ? <Button compact label={<>Unlock · {tier.suncoins.toLocaleString()} <CurrencyGlyph kind="suncoins" /></>}
                  disabled={state.pending || suncoins < tier.suncoins}
                  onPress={() => perform({ type: 'unlockBeds' }, close)} />
              : <Badge label="Locked" tone="neutral" />}
          </Surface>;
        })}
      </>}
    </Sheet>}

    {geneReveal.reveal && !page && !livePrompt && !frame?.playing && !showCard &&
      <GeneReveal key={geneReveal.reveal.plantId} plant={geneReveal.reveal} onDone={geneReveal.dismiss} reducedMotion={reducedMotion} />}

    <MuseumSheet visible={page === 'museum'} cosmeticsAccount={cosmeticsAccount} onClose={close} />
    <DailyQuestsSheet visible={page === 'quests'} onClose={close} />
    <GuideSheet visible={page === 'guide'} onClose={close} />
  </Screen>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.obsidian },
  stage: { flex: 1, minHeight: 220, backgroundColor: colors.panel, overflow: 'hidden' },
  pressed: { opacity: 0.78 },
  weatherPill: {
    position: 'absolute', top: 8, left: 8, flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16,
    backgroundColor: 'rgba(10, 16, 20, 0.82)', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass,
  },
  contractPill: {
    position: 'absolute', top: 8, right: 8, maxWidth: '48%', flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16,
    backgroundColor: 'rgba(10, 16, 20, 0.82)', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.gold,
  },
  museumPill: {
    position: 'absolute', bottom: 8, left: 8, flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 11, paddingVertical: 6, borderRadius: 16,
    backgroundColor: 'rgba(10, 16, 20, 0.84)', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass,
  },
  expandPill: {
    position: 'absolute', bottom: 8, right: 8, flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16,
    backgroundColor: 'rgba(10, 16, 20, 0.84)', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.gold,
  },
  pillText: { color: colors.text, fontFamily: fonts.label, fontSize: 12, flexShrink: 1, includeFontPadding: false },
  pillMuted: { color: colors.brass, fontFamily: fonts.label, fontSize: 11, includeFontPadding: false },
  pillTimer: { color: colors.gold, fontFamily: fonts.label, fontSize: 12, fontVariant: ['tabular-nums'], includeFontPadding: false },
  boardBadgeWrap: { position: 'absolute', alignItems: 'center' },
  growBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8,
    backgroundColor: 'rgba(10, 16, 20, 0.86)', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass,
  },
  growMiniTrack: { width: 28, height: 4, borderRadius: 2, backgroundColor: colors.obsidian, overflow: 'hidden' },
  growMiniFill: { height: '100%', backgroundColor: colors.emerald },
  growMiniText: { color: colors.text, fontFamily: fonts.label, fontSize: 10, fontVariant: ['tabular-nums'], includeFontPadding: false },
  readyBadge: {
    paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8,
    backgroundColor: 'rgba(12, 34, 24, 0.92)', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.emerald,
  },
  stackReadyBadge: { backgroundColor: 'rgba(34, 24, 10, 0.92)', borderColor: colors.gold },
  readyBadgeText: { color: colors.gold, fontFamily: fonts.label, fontSize: 10, letterSpacing: 0.5, includeFontPadding: false },
  alertBar: { paddingHorizontal: space.sm, paddingVertical: 4, gap: 4, backgroundColor: colors.deep },
  inboundChip: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10, paddingVertical: 6,
    borderRadius: 6, borderWidth: 1, borderColor: colors.crimson, backgroundColor: 'rgba(55, 10, 16, 0.9)',
  },
  crimsonLabel: { color: colors.crimson },
  dock: {
    borderTopWidth: 1, borderTopColor: colors.brass, paddingHorizontal: space.sm, paddingTop: 6, paddingBottom: 8,
    gap: 6, backgroundColor: colors.deep,
  },
  dockHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  dockTabs: { flexDirection: 'row', gap: 6 },
  dockTab: {
    flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14,
    backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  dockTabActive: { backgroundColor: colors.raised, borderColor: colors.gold },
  dockTabText: { color: colors.muted, fontFamily: fonts.label, fontSize: 12, includeFontPadding: false },
  dockTabTextActive: { color: colors.gold },
  dockDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.gold },
  dockHint: { flex: 1, textAlign: 'right', color: colors.muted, fontFamily: fonts.body, fontSize: 12 },
  seedRow: { gap: 8, paddingVertical: 2 },
  seed: {
    width: 96, height: 92, padding: 6, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderTopWidth: 2,
    borderColor: colors.trace, alignItems: 'center', justifyContent: 'center', gap: 2, overflow: 'hidden',
  },
  selectedSeed: { borderColor: colors.gold, borderWidth: 1.5 },
  stackBadge: {
    position: 'absolute', top: 4, right: 4, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 7,
    backgroundColor: colors.gold, zIndex: 2,
  },
  stackText: { color: colors.obsidian, fontFamily: fonts.label, fontSize: 10, includeFontPadding: false },
  bulbBadge: {
    position: 'absolute', top: 4, left: 4, paddingHorizontal: 4, paddingVertical: 1, borderRadius: 6,
    backgroundColor: '#1d2a20', borderWidth: 1, borderColor: '#eae4d5', zIndex: 2,
  },
  bulbText: { color: '#eae4d5', fontFamily: fonts.label, fontSize: 8, letterSpacing: 0.6, includeFontPadding: false },
  readyColumn: { alignItems: 'center', gap: 2 },
  boardGene: { alignSelf: 'center' },
  seedName: { textAlign: 'center', fontSize: 12, lineHeight: 14 },
  seedRarity: { fontSize: 10, letterSpacing: 0.6 },
  emptyTray: { height: 74, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: space.sm },
  small: { fontSize: 14 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tierRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: space.sm,
    borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  tierNext: { borderColor: colors.gold, borderWidth: 1.5 },
  tierCopy: { flex: 1, minWidth: 0, gap: 2 },
});
