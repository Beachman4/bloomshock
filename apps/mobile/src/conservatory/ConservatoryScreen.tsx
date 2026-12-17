import { useQuery } from '@tanstack/react-query';
import { Redirect, useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { canonicalArtIdV1, utcDay, WEATHER, type GardenStormPayload, type StrikeWeather, type Wind } from '@bloomshock/engine';
import { strikeCues, weatherCue } from '../audio/events';
import { playCue } from '../audio/manager';
import { useAmbience, useAudioFocus, useScreenAudio } from '../audio/useAudio';
import { api, gardenStore, useGarden } from '../game/native-store';
import type { Seed } from '../game/model';
import type { GardenAction } from '../game/local-garden';
import {
  selectBellJar, selectBottledStorm, selectFirstFront, selectForecast, selectFtueComplete, selectGarden, selectOffline, selectPrompt, selectSeeds,
  selectStormRacks, selectSuncoins,
} from '../game/store';
import { readAlmanac, readFinds } from '../almanac/almanac';
import { DAY_MS, EPOCH_MS } from '../game/weather';
import { practiceCompanions, usePerchedCompanion } from '../hatchery/companion';
import { petArt } from '../hatchery/hatchery';
import { ApiError, record } from '../net/api';
import { haptic } from '../platform/haptics';
import { decodeInbox } from '../raid/service';
import { companionMood } from '../renderer/companion';
import { ConservatoryCanvas } from '../renderer/ConservatoryCanvas';
import { SpecimenImage, warmSpecimenSnapshot } from '../renderer/SpecimenImage';
import { spriteKey, visibleGridLabel } from '../renderer/scene';
import { serialName } from '../renderer/serial';
import { displayName, speciesAbility, speciesArtId } from '../renderer/species';
import type { CanvasDropPoint, CanvasPop, CanvasStrike } from '../renderer/types';
import { ReplayPlayer } from '../replay/ReplayPlayer';
import { decodeLatestReplay } from '../replay/latest';
import { PeakShareButton } from '../share/PeakShareButton';
import { starterOffer } from '../shop/starter-offer';
import { storage } from '../platform/native-storage';
import { Body, Button, Countdown, CurrencyGlyph, Icon, Label, Notice, Screen, Sheet, Surface, SurfaceBackdrop, Title } from '../ui';
import { colors, space } from '../theme';
import { BottleDetails, ForecastDetails, inspectSpecimenArt, inspectSpecimenSize, LoginDecision, RewardedButton, SpecimenDetails } from './Details';
import { decodeGardenStorm, isLocalStormFresh, localStorm, localStormId, takeStorm, withWaitingPlants } from './cascade';
import { HarvestHold } from './HarvestHold';
import { jarOdds, oddsPops, oddsSummary, type JarOdds } from './jar-odds';
import { useReducedMotion } from './preferences';
import { dareCodes, replantSeed, shatterLosses, type ShatterLoss } from './shatter';
import { ShatterCard } from './ShatterCard';
import { StormRack } from './StormRack';
import { useBreakage } from './useBreakage';
import { useCascade } from './useCascade';
import { recordWingMilestone, useWings } from './useWings';
import { WingDetails } from './WingDetails';
import { amount, boardView, compass, latestStrike, occupiedBeds, openBedsLabel, specimenOccupants, type PlantView } from './view';

const emptyEvents: readonly Record<string, unknown>[] = [];
const noBeds: readonly { number: number; cell: number }[] = [];
// Any of these means the hand on screen is out of date.
const staleJars = new Set(['STALE_HAND', 'JAR_UNAVAILABLE', 'JAR_COOLDOWN', 'FIRST_FRONT_ENDED', 'RACK_UNAVAILABLE',
  'QUEUED_STRIKE_PENDING', 'NO_ELIGIBLE_STRIKES']);
const discoveryFreshMs = 60_000;
type Page = 'forecast' | 'inspect' | 'bottle' | 'bellJar' | 'replay' | 'trophy' | 'reed' | 'wings';

function seedArt(seed: Seed) {
  return seed.kind === 'titan' ? 'starfruit_titan' : speciesArtId(seed.speciesId, seed.rarity);
}

function SeedTile({ seed, selected, reduced, onPress, drop }: {
  readonly seed: Seed; readonly selected: boolean; readonly reduced: boolean;
  readonly onPress: (seed: Seed) => void; readonly drop: (seed: Seed, point: CanvasDropPoint) => void;
}) {
  const offset = useSharedValue({ x: 0, y: 0 });
  const pan = useMemo(() => Gesture.Pan().activateAfterLongPress(160).enabled(!reduced)
    .onUpdate(event => { offset.value = { x: event.translationX, y: event.translationY }; })
    .onEnd(event => { scheduleOnRN(drop, seed, { x: event.absoluteX, y: event.absoluteY }); })
    .onFinalize(() => { offset.value = { x: 0, y: 0 }; }), [seed, reduced, offset, drop]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: offset.value.x }, { translateY: offset.value.y }] }));
  const artId = seedArt(seed);
  return <GestureDetector gesture={pan}>
    <Animated.View style={style}>
      <Pressable accessibilityRole="button" accessibilityState={{ selected }} accessibilityHint="Select a bed to plant"
        onPress={() => onPress(seed)} style={[styles.seed, selected && styles.selectedSeed]}>
        <SurfaceBackdrop rule={false} />
        <SpecimenImage artId={artId} width={60} height={50} />
        <Body numberOfLines={2} style={styles.seedName}>{displayName(artId)}</Body>
        <Label style={styles.seedRarity}>{displayName(seed.rarity)}</Label>
      </Pressable>
    </Animated.View>
  </GestureDetector>;
}

interface TrophyFeedback {
  readonly name: string; readonly appraisal: number; readonly suncoins: number; readonly preserved?: boolean;
  readonly artId?: string; readonly glassBreaker?: boolean;
}
function trophyFromReceipt(receipt: Record<string, unknown> | undefined, name: string): TrophyFeedback | undefined {
  const body = record(receipt?.harvest) ?? receipt;
  const trophy = record(body?.trophy);
  if (!trophy || typeof trophy.appraisal !== 'number') return undefined;
  return { name, appraisal: trophy.appraisal, suncoins: typeof body?.suncoins === 'number' ? body.suncoins : 0,
    preserved: body?.terminal === 'preserve' };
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
  const [viewport, setViewport] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  const [footerHeight, setFooterHeight] = useState(0);
  const [extrasHeight, setExtrasHeight] = useState(0);
  const radius = Math.max(1, windowWidth - space.md * 2);
  const availableHeight = viewport - headerHeight - footerHeight - extrasHeight;
  const firstFront = selectFirstFront(state);
  const racks = selectStormRacks(state);
  // With jars out, the seed tray scrolls below the fold before the board gets too small to read.
  const canvasHeight = Math.floor(Math.max(firstFront || racks.length ? 250 : 152, viewport ? availableHeight : windowHeight * 0.46));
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
  // The roof gives way after the storm has played, not while the player is still watching for it.
  const heldBreakage = useRef(currentBreakage);
  const seenStorms = useRef(new Set<string>());
  const serverStorms = useMemo(() => serverEvents.flatMap(event =>
    event.topic === 'garden.storm' ? decodeGardenStorm(event.payload)?.stormId ?? [] : []), [serverEvents]);
  const hasStorm = serverStorms.length > 0;
  const demoStrike = demo.events.at(-1);
  // The garden updates one render before its cascade starts.
  const stormPending = offline ? !!demoStrike && isLocalStormFresh(demoStrike, Date.now()) && !seenStorms.current.has(localStormId(demoStrike))
    : serverStorms.some(id => !seenStorms.current.has(id));
  if (!frame?.playing && !stormPending) heldBreakage.current = currentBreakage;
  useEffect(() => {
    const requests = garden?.plants.map(plant => {
      const { artId, reactions, weightBucket } = inspectSpecimenArt(plant);
      return warmSpecimenSnapshot({ id: plant.plantId, artId, reactions, weightBucket, key: spriteKey(artId, reactions, weightBucket) }, inspectSpecimenSize);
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
  const prompt = selectPrompt(state);
  const jar = selectBellJar(state);
  const selected = seeds?.find(seed => seed.id === seedId);
  const selectedAbility = selected && speciesAbility(seedArt(selected));
  const plant = garden?.plants.find(item => item.plantId === selection?.plantId);
  const [onlineStrike, setOnlineStrike] = useState<readonly CanvasStrike[]>();
  const [onlinePop, setOnlinePop] = useState<readonly CanvasPop[]>();
  const priorOccupants = useRef(living);
  const seen = useRef<number | undefined>(undefined);
  const online = state.mode === 'server' && state.connection === 'online';
  const [starterAccount, setStarterAccount] = useState<string>();
  const account = online ? state.server?.accountId : undefined;
  const replay = useQuery({ queryKey: ['latest-garden-replay', account], enabled: page === 'replay' && !!account,
    staleTime: 0, queryFn: ({ signal }) => api.request('/v1/garden/replays/latest', decodeLatestReplay, { signal }) });
  const firstHarvest = state.server?.firstHarvestAtMs;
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

  // A shattered plant is already gone from the garden that reports it, so keep the last look at each one.
  const lastSeen = useRef(new Map<string, PlantView>());
  const beginStorm = useCallback((storm: GardenStormPayload) => {
    const latest = gardenStore.getState();
    const { profile, snapshot } = latest.mode === 'server' && latest.server ? latest.server : {};
    // Friends can't open a dare from a private profile, so the card shares without a link to one.
    const broken = shatterLosses(storm, lastSeen.current, snapshot && !profile?.privacyEnabled ? dareCodes(snapshot.events) : undefined);
    if (broken.length) setLosses(broken);
    setOnlineStrike(undefined);
    setOnlinePop(undefined);
    startCascade(storm, new Set(selectGarden(latest)?.plants.flatMap(plant => plant.glassShell ? [Math.min(...plant.cells)] : [])));
  }, [startCascade]);
  // Run before paint, or a shattered plant would vanish for a frame and then come back for its cascade.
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
    }
  }, [offline, serverEvents]);

  // Every storm also arrives as one garden.strike per plant. Those only play for servers without garden.storm.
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
  }, [offline, demoStrike, beginStorm]);
  // Runs after both storm effects above, which still need the plants as they were.
  useLayoutEffect(() => {
    for (const plant of garden?.plants ?? []) {
      if (plant.state === 'GROWING' || plant.state === 'LOCKED' || plant.state === 'COMMITTED') lastSeen.current.set(plant.plantId, plant);
    }
  }, [garden]);
  useEffect(() => {
    if (!shattered) return;
    const feedback = setTimeout(() => setShattered(false), 6400);
    return () => clearTimeout(feedback);
  }, [shattered]);

  const perform = useCallback((action: GardenAction, success?: () => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setError('');
    const before = gardenStore.getState();
    const targetId = action.type === 'resolvePrompt' ? selectPrompt(before)?.plantId :
      action.type === 'harvest' || action.type === 'preserve' ? action.plantId : undefined;
    const target = targetId ? selectGarden(before)?.plants.find(item => item.plantId === targetId) : undefined;
    void before.dispatch(action).then(receipt => {
      success?.();
      if (action.type === 'plant') { setSeedId(undefined); sound(['garden_plant']); }
      if (action.type === 'move') sound(['garden_move']);
      if (action.type === 'unleashBottle') playCue('jar_uncork');
      if ((action.type === 'fireFirstFront' && !action.discard) || action.type === 'fireStormRack') {
        playCue('jar_uncork');
        // Normally the sync has already delivered this storm. If it hasn't, play it from the receipt.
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
        const after = gardenStore.getState();
        const local = after.demo.trophies.length > before.demo.trophies.length ? after.demo.trophies.at(-1) : undefined;
        const artId = target ? (target.kind === 'titan' ? 'starfruit_titan' : speciesArtId(target.speciesId, target.rarity)) :
          local ? speciesArtId(local.speciesId, 'mythic') : undefined;
        const name = artId ? displayName(artId) : 'Plant';
        const feedback = local ? { name, appraisal: local.appraisal, suncoins: after.demo.suncoins - before.demo.suncoins } :
          trophyFromReceipt(receipt, name);
        haptic('success');
        const appraisalPop = target?.rarity === 'mythic' || target?.rarity === 'prismatic';
        sound(appraisalPop
          ? [action.type === 'preserve' ? 'cloche_place' : 'harvest_coins', 'multiplier_pop']
          : [action.type === 'preserve' ? 'cloche_place' : 'harvest_coins']);
        if (feedback) {
          setTrophy({ ...feedback, ...(artId ? { artId } : {}), glassBreaker: (target?.weightGrams ?? 0) >= 250_000 });
          setPage('trophy');
        }
      } else if (action.type === 'plant' || action.type === 'move') haptic('select');
    }).catch(value => {
      setError(value instanceof Error ? value.message : 'That didn’t work. Try again.');
      if (value instanceof ApiError && staleJars.has(value.code)) void gardenStore.getState().sync();
    })
      .finally(() => { inFlight.current = false; });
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
      garden?.plants.some(plant => plant.plantId === item.id && plant.cells.includes(cell)));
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
  const onDrop = useCallback((cell: number) => { if (drop) plantAt(drop.seed, cell); }, [drop, plantAt]);
  const onSeed = useCallback((seed: Seed) => setSeedId(prior => prior === seed.id ? undefined : seed.id), []);
  const close = useCallback(() => { setPage(undefined); setError(''); }, []);
  const pick = (value: Page) => () => { setError(''); setPage(value); };
  const redirectReed = (wind: Wind) => {
    if (reed) perform({ type: 'plant', bed: reed.bed, seedId: reed.seed.id, redirect: wind }, close);
  };

  const jarBoard = useMemo(() => offline ? demo.offline.board : garden && boardView(garden), [offline, demo.offline.board, garden]);
  const jarSpecies = useMemo(() => new Map(garden?.plants.map(plant => [plant.plantId, plant.speciesId])), [garden]);
  const jarPreviews = new Map<StrikeWeather, readonly JarOdds[]>();
  const readJar = (weather: StrikeWeather) => {
    const cached = jarPreviews.get(weather);
    if (cached) return cached;
    const odds = jarBoard ? jarOdds(jarBoard, weather, jarWind, state.nowMs, firstFront ? 'first_front' : 'ordinary',
      offline ? undefined : plant => canonicalArtIdV1(jarSpecies.get(plant.id) ?? 'flora', plant.rarity)) : [];
    jarPreviews.set(weather, odds);
    return odds;
  };
  const bedName = (cell: number) => `Bed ${garden?.beds.find(bed => bed.cell === cell)?.number ?? cell + 1}`;
  const cosmeticsAccount = (offline ? undefined : state.server?.accountId) ?? practiceCompanions;
  const pet = usePerchedCompanion(cosmeticsAccount);
  const wing = useWings(cosmeticsAccount).chosen;
  const mood = companionMood(frame);
  const companion = useMemo(() => pet ? { artId: petArt(pet), mood } : undefined, [pet, mood]);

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
  // The next waiting strike holds until this cascade has landed.
  const livePrompt = !page && !loss && !frame?.playing && prompt && declinedPrompt !== prompt.promptId ? prompt : null;
  const name = plant ? displayName(plant.kind === 'titan' ? 'starfruit_titan' : speciesArtId(plant.speciesId, plant.rarity)) : 'Plant';
  const layout = garden?.rows === 4 ? '4x4' : garden?.rows === 3 ? '3x4' : '2x2';
  const summary = garden ? visibleGridLabel(layout, unlocked, occupiedBeds(garden.beds, garden.plants)) : undefined;
  const title = { forecast: 'Storm forecast', inspect: name, bottle: 'Storm Bottling', bellJar: 'Bell Jar',
    replay: 'Strike replay', trophy: trophy?.glassBreaker && !trophy.preserved ? 'Glass-Breaker Harvest'
      : trophy?.preserved ? 'Plant preserved' : 'Harvest trophy', reed: 'Aim the Copper Reed', wings: 'Glasshouse wings' };
  const showPage = page && (page !== 'inspect' || !!plant);
  const showCard = loss && !frame && !stormPending && !showPage;
  return <Screen scroll={false} compact gutter={space.md}>
    <ScrollView style={styles.fill} keyboardShouldPersistTaps="handled"
      onLayout={event => setViewport(event.nativeEvent.layout.height)}>
      <View onLayout={event => setHeaderHeight(event.nativeEvent.layout.height)} style={styles.chrome}>
        <View style={styles.header}>
          <Title style={styles.title}>Conservatory</Title>
          <Pressable accessibilityRole="button" accessibilityLabel="Settings" onPress={() => router.push('/settings')} style={styles.settings}>
            <Icon name="settings" />
          </Pressable>
        </View>
        <Pressable accessibilityRole="button" accessibilityHint="Opens storm forecast" onPress={pick('forecast')} style={styles.weatherBar}>
          <SurfaceBackdrop />
          <Icon name="wind" size={18} />
          <Label numberOfLines={1} adjustsFontSizeToFit style={[styles.weatherLabel, styles.fill]}>
            {current ? displayName(current.weather) + ' · ' + compass[current.wind] + ' wind' : 'Loading weather…'}
          </Label>
          {current && <Countdown label="Current weather ends in" endsAtMs={current.startsAtMs + EPOCH_MS} nowMs={now} />}
          <Icon name="chevron" size={14} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityHint="Opens the Daily Storm" onPress={() => router.push('/(tabs)/daily-storm')}
          style={styles.weatherBar}>
          <SurfaceBackdrop tone="risk" />
          <Icon name="daily" size={18} />
          <Label numberOfLines={1} adjustsFontSizeToFit style={[styles.weatherLabel, styles.fill]}>Daily Storm</Label>
          <Countdown label="Next Daily Storm in" endsAtMs={(utcDay(now) + 1) * DAY_MS} nowMs={now} />
          <Icon name="chevron" size={14} />
        </Pressable>
      </View>
      <View style={styles.hero}>
        {page === 'replay' ? <View style={{ width: radius, height: canvasHeight }} /> :
        <ConservatoryCanvas width={radius} height={canvasHeight} boardSize={layout} occupants={occupants} unlockedCells={unlocked}
          weather={current?.weather} wind={current?.wind} threat={armedJar ? { weather: armedJar, wind: jarWind } : threat}
          companion={companion} wing={wing}
          pops={(armedJar && !frame?.playing ? oddsPops(readJar(armedJar)) : undefined) ?? frame?.pops ?? (offline ? undefined : onlinePop)} strikeEvents={frame ? cascade.strikes : offline ? undefined : onlineStrike}
          cascade={frame} onCascadeSkip={frame?.playing ? cascade.skip : undefined} breakage={heldBreakage.current}
          selectedCell={selection?.cell} onCellPress={onCell} onCellDrop={onDrop} dropPoint={drop?.point}
          paused={Boolean(showPage || livePrompt || showCard)} reducedMotion={reducedMotion} />}
      </View>
      <View onLayout={event => setFooterHeight(event.nativeEvent.layout.height)} style={styles.chrome}>
        <Surface style={styles.footer}>
          <Body muted style={styles.gridSummary}>{summary ? `${summary.grid} · ${openBedsLabel(summary.openBeds)}` : 'Loading beds…'}</Body>
          <Body accessibilityLabel={amount(selectSuncoins(state)) + ' Suncoins'} style={styles.balance}>
            <CurrencyGlyph kind="suncoins" /> {amount(selectSuncoins(state))}
          </Body>
        </Surface>
        <StormRack firstFront={firstFront} racks={racks} nowMs={now} wind={jarWind} onWind={setJarWind} reducedMotion={reducedMotion}
          disabled={state.pending || !!frame?.playing || stormPending || !!loss || !!prompt} perform={perform}
          note={prompt ? 'Answer the waiting strike first.' : undefined} onArm={setArmedJar}
          hasTargets={weather => readJar(weather).length > 0}
          describe={weather => oddsSummary(readJar(weather), bedName)} />
        {seeds?.length ? <View style={styles.tray}>
          <View style={styles.header}>
            <Label>Seed tray</Label>
            <Body muted style={styles.small}>{selected ? 'Pick an empty bed' : 'Tap a seed or drag it to a bed'}</Body>
          </View>
          {selectedAbility && <Body style={styles.small}>{selectedAbility}</Body>}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} removeClippedSubviews={false}
            contentContainerStyle={styles.seedRow}>
            {seeds.map(seed => <SeedTile key={seed.id} seed={seed} selected={seed.id === seedId} onPress={onSeed}
              drop={onDrag} reduced={reducedMotion} />)}
          </ScrollView>
        </View> : seeds === null ? <Body muted>Loading your seeds…</Body> :
          <View style={styles.header}>
            <Body muted>Tray is empty</Body>
            <Button compact label="Get seeds" variant="secondary" onPress={() => router.push('/shop')} />
          </View>}
        <View style={styles.actionRow}>
          <Button fill compact stacked icon="jar" label="Bottle" accessibilityLabel="Storm Bottling"
            variant="secondary" onPress={pick('bottle')} />
          <Button fill compact stacked icon="shield" label="Bell Jar"
            accessibilityLabel={jar?.length ? `Bell Jar, ${jar.length} saved` : 'Bell Jar'}
            variant="secondary" onPress={pick('bellJar')} />
          <Button fill compact stacked icon="replay" label="Replay" accessibilityLabel="Strike replay"
            variant="secondary" onPress={pick('replay')} />
        </View>
        <View style={styles.actionRow}>
          <Button fill compact icon="star" label="Almanac" variant="secondary" onPress={() => router.push('/almanac')} />
          <Button fill compact icon="bolt" label="Gauntlet" variant="secondary" onPress={() => router.push('/gauntlet')} />
          <Button fill compact icon="dome" label="Wings" accessibilityLabel="Glasshouse wings" variant="secondary" onPress={pick('wings')} />
        </View>
      </View>
      <View style={styles.extras} onLayout={event => setExtrasHeight(event.nativeEvent.layout.height)}>
        {incoming && <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/raid/[id]', params: { id: incoming.id } })}
          style={styles.inbound}>
          <Label style={{ color: colors.crimson }}>Raid inbound ›</Label>
          {incoming.status === 'LOCKED' && incoming.commitAtMs !== undefined &&
            <Countdown label="Raid starts in" endsAtMs={incoming.commitAtMs} nowMs={now} />}
          {incoming.status === 'COMMITTED' && <Body>Under attack</Body>}
        </Pressable>}
        {shattered && <Notice tone="danger">A plant shattered.</Notice>}
        {discovery !== undefined && <Button label={`New recipe: ${serialName(discovery)}`} icon="star" variant="secondary"
          onPress={() => { setDiscovery(undefined); router.push('/almanac'); }} />}
        {state.error && state.mode === 'server' && <Notice>{state.error}<Body onPress={state.clearError}> Dismiss</Body></Notice>}
        {!!account && starterAccount === account && starterOffer(storage, account, firstHarvest, now).visible &&
          <Button label="View Starter offer" variant="quiet" onPress={() => router.push({ pathname: '/store', params: { offer: 'starter' } })} />}
        {error && !livePrompt && !showPage ? <Notice tone="danger">{error}</Notice> : null}
        {!!prompt && !livePrompt && !showPage && <Button label={displayName(prompt.weather) + ' strike waiting'}
          variant="secondary" onPress={() => setDeclinedPrompt(undefined)} />}
      </View>
    </ScrollView>

    {showCard && <ShatterCard key={loss.plantId} losses={losses} accountId={account} onReplant={replant} onClose={() => setLosses([])}
      replant={replacement && displayName(seedArt(replacement))} />}
    {livePrompt && <Sheet visible title={(() => {
      const bedId = garden?.plants.find(plant => plant.plantId === livePrompt.plantId)?.bedId;
      const bed = garden?.beds.find(item => item.bedId === bedId);
      return bed ? `Strike waiting · Bed ${bed.number}` : 'Strike waiting';
    })()} onClose={() => { setDeclinedPrompt(livePrompt.promptId); setError(''); }}
      footer={<HarvestHold harvestDisabled={state.pending} holdDisabled={state.pending} shatterPercent={livePrompt.shatterPercent}
        onHarvest={() => perform({ type: 'resolvePrompt', promptId: livePrompt.promptId, choice: 'harvest' })}
        onHold={() => perform({ type: 'resolvePrompt', promptId: livePrompt.promptId, choice: 'hold' })} />}>
      <LoginDecision prompt={livePrompt} />
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </Sheet>}
    {page === 'inspect' && plant && garden && <SpecimenDetails key={plant.plantId} title={name}
      state={state} plant={plant} garden={garden} forecast={forecast} perform={perform} close={close} error={error} />}
    {showPage && page && page !== 'inspect' && <Sheet visible title={title[page]} onClose={close}>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {page === 'forecast' && <ForecastDetails forecast={forecast} now={now} />}
      {page === 'wings' && <WingDetails account={cosmeticsAccount} />}
      {page === 'bottle' && <BottleDetails bottle={offline ? demo.bottle : state.server?.bottle} jar={selectBottledStorm(state)}
        forecast={forecast} now={now} pending={state.pending} perform={perform} close={close} />}
      {page === 'bellJar' && <>
        {jar?.length ? jar.map(item => <View key={item.reservationId} style={styles.bellJar}>
          <Label>{displayName(speciesArtId(item.speciesId, item.rarity))}</Label>
          <Countdown endsAtMs={item.expiresAtMs} nowMs={now} label="Saved for" />
          <Button label={<>Claim for {amount(item.price)} <CurrencyGlyph kind="suncoins" /></>}
            disabled={state.pending || selectSuncoins(state) < item.price || now >= item.expiresAtMs}
            onPress={() => perform({ type: 'buyBellJar', reservationId: item.reservationId })} />
        </View>) : <Body muted>{jar === null ? 'Checking your Bell Jar…' : 'No seeds saved.'}</Body>}
        <Button label="Open Seed Shop" variant="quiet" onPress={() => { close(); router.push('/shop'); }} />
      </>}
      {page === 'replay' && (offline ? demo.replayLog
        ? <ReplayPlayer encoded={demo.replayLog} width={radius} height={Math.round(canvasHeight * 0.88)} reducedMotion={reducedMotion} />
        : <Body muted>No replay saved yet.</Body>
        : !account ? <Notice>Connect to open your latest replay.</Notice>
        : replay.isFetching ? <Body muted>Opening your latest replay…</Body>
        : replay.isError ? <><Notice>{replay.error.message}</Notice>
          <Button label="Try again" variant="secondary" onPress={() => { void replay.refetch(); }} /></>
        : replay.data ? <ReplayPlayer key={replay.data.stormId} storm={replay.data} width={radius}
          height={Math.round(canvasHeight * 0.88)} reducedMotion={reducedMotion} />
        : <Body muted>No replay saved yet.</Body>)}
      {page === 'trophy' && trophy && <>
        <Label>{trophy.name}</Label>
        <Title style={{ color: colors.copper }}>{amount(trophy.appraisal)} <CurrencyGlyph kind="appraisal" /></Title>
        <PeakShareButton label="Share trophy" peak={{ kind: 'trophy', ...trophy }} />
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
    </Sheet>}
  </Screen>;
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
  title: { fontSize: 37, flexShrink: 1 },
  settings: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' },
  chrome: { gap: space.sm },
  extras: { gap: space.sm },
  actionRow: { flexDirection: 'row', gap: space.xs },
  hero: { borderTopColor: colors.copper, borderTopWidth: StyleSheet.hairlineWidth, backgroundColor: colors.panel },
  weatherBar: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 8, gap: 8, overflow: 'hidden' },
  weatherLabel: { letterSpacing: 0.8, fontSize: 14 },
  fill: { flex: 1 },
  small: { fontSize: 15 },
  footer: { minHeight: 44, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 12, gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.trace },
  gridSummary: { flexShrink: 1 },
  balance: { color: colors.copper, fontSize: 22 },
  inbound: { minHeight: 48, justifyContent: 'space-between', flexDirection: 'row', alignItems: 'center',
    paddingHorizontal: 12, backgroundColor: colors.deep, borderTopWidth: 1, borderTopColor: colors.crimson },
  tray: { gap: 8 },
  seedRow: { gap: 8 },
  seed: { width: 103, minHeight: 98, alignItems: 'center', justifyContent: 'flex-start', backgroundColor: colors.panel,
    padding: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, overflow: 'hidden' },
  selectedSeed: { borderColor: colors.gold },
  seedName: { minHeight: 34, fontSize: 16, lineHeight: 17, textAlign: 'center' },
  seedRarity: { fontSize: 11, letterSpacing: 1, marginTop: 2 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  bellJar: { gap: 8 },
});
