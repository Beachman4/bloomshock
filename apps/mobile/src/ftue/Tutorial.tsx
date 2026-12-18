import type { RaidTellKind } from '@bloomshock/art-pipeline';
import { isFlora, plantAppraisal, RAID, REACTION_CLASSES, STRIKE_MATH, WEATHER } from '@bloomshock/engine';
import { Redirect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions, type TextInputProps } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, interpolate, runOnJS, useAnimatedProps, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { raidCutCues, stormCues, weatherCue } from '../audio/events';
import { playCue } from '../audio/manager';
import { useAmbience, useAudioFocus, useLiveSiren, useScreenAudio } from '../audio/useAudio';
import { logoutRevenueCat } from '../billing/revenuecat';
import { HarvestHold } from '../conservatory/HarvestHold';
import { useReducedMotion } from '../conservatory/preferences';
import { useBreakage } from '../conservatory/useBreakage';
import { revealedBucket } from '../renderer/breakage';
import { FTUE_CONSIGNMENT_MS, FTUE_RAID_SUNCOINS, FTUE_SIREN_MS, FTUE_WHAT_IF_MS,
  tutorialEclipseMultiplier, tutorialRaidOutcome, tutorialRaidReveals, tutorialRaidView, type FtueAction } from '../game/ftue';
import type { GardenAction } from '../game/local-garden';
import type { FtueStep } from '../game/model';
import { gardenStore, useGarden } from '../game/native-store';
import { selectForecast, selectFtueComplete } from '../game/store';
import { MINUTE_MS } from '../game/weather';
import { clearTutorialDestination, readTutorialDestination } from '../links/route-screen';
import { dailyEntryAfterTutorialKey } from '../links/routes';
import { queryClient } from '../net/query';
import { haptic } from '../platform/haptics';
import { showFirstFrame } from '../platform/first-frame';
import { storage } from '../platform/native-storage';
import { requestPushAfterFtue } from '../platform/notifications';
import { isAppleOAuthAvailable, requestAppleIdToken, requestGoogleIdToken, type OAuthProvider } from '../platform/oauth';
import { prepareRaidPreview, prewarmVinePictures, RaidVines, type RaidPreviewArt } from '../raid/Vines';
import { ConservatoryCanvas, type CanvasDropPoint, type ConservatoryOccupant } from '../renderer/ConservatoryCanvas';
import { useTotalPulse } from '../renderer/AppraisalPop';
import { boardCellAt, boardScene } from '../renderer/scene';
import { PeakShareButton } from '../share/PeakShareButton';
import { colors, fonts, space } from '../theme';
import { Body, Button, Currency, CurrencyGlyph, formatCountdown, Label, Notice, NpcName, Sheet, SurfaceBackdrop, Title } from '../ui';
import { weatherNames, windNames } from '../ui/weather';
import { cancelQueuedGardenTour, queueGardenTour } from '../tour/tour';
import { BedSpotlight, ConductedBadge, Consignment, HeadBotanistPortrait, IncomingWind, prewarmConsignment, StarfruitSeed, TutorialProgress } from './Details';
import { recordTutorialStep } from './telemetry';

const titles: Record<FtueStep, string> = {
  plant: 'Your glasshouse', first_storm: 'The first storm', lightning: 'Chain reactions',
  blood_moon: 'Conducted!', siren: 'Raid warning!', aurora: 'Eclipse incoming',
  what_if: 'What if you held?', harvest: 'Eclipse!', north_wing: 'Your first harvest',
  raid_ready: 'Baroness Mara', raid: 'Cut vines or run!', consignment: 'Welcome gift',
  welcome_plant: 'Plant your new seeds', push: 'Real-time storms', complete: 'Your conservatory',
};
const AppraisalText = Animated.createAnimatedComponent(TextInput);
const startingBeds = [0, 1] as const;
const unlockedWing = [0, 1, 2, 3] as const;
const tutorialBeds = unlockedWing.map(cell => ({ cell, number: cell + 1 }));

function Draggable({ onDrop, children, reduced }: PropsWithChildren<{
  onDrop: (point: CanvasDropPoint) => void; reduced: boolean;
}>) {
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const pan = Gesture.Pan().minDistance(8)
    .onChange(e => { x.value = e.translationX; y.value = e.translationY; })
    .onEnd(e => { runOnJS(onDrop)({ x: e.absoluteX, y: e.absoluteY }); })
    .onFinalize(() => {
      x.value = reduced ? 0 : withTiming(0);
      y.value = reduced ? 0 : withTiming(0);
    });
  const motion = useAnimatedStyle(() => ({ zIndex: 5, transform: [{ translateX: x.value }, { translateY: y.value }] }));
  return <GestureDetector gesture={pan}><Animated.View style={motion}>{children}</Animated.View></GestureDetector>;
}

export default function Tutorial() {
  const router = useRouter();
  const state = useGarden(state => state);
  const { width, fontScale } = useWindowDimensions();
  const stage = useRef<View>(null);
  const [stageHeight, setStageHeight] = useState(0);
  const [boardStageHeight, setBoardStageHeight] = useState(0);
  const [preparedRaid, setPreparedRaid] = useState<{ key: string; raster: boolean }>();
  const [raidPreview, setRaidPreview] = useState<{ key: string; art: RaidPreviewArt | undefined }>();
  const [boardPainted, setBoardPainted] = useState(false);
  const markBoardPainted = useCallback(() => setBoardPainted(true), []);
  const [error, setError] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [dailyEntry] = useState(() => storage.getString(dailyEntryAfterTutorialKey));
  const [landing, setLanding] = useState<CanvasDropPoint>();
  const reduced = useReducedMotion();
  const complete = selectFtueComplete(state);
  useAmbience(!complete);
  const audible = useAudioFocus();
  const sound = useScreenAudio();
  const [bloomReady, setBloomReady] = useState(false);
  const [firstStormFrame, setFirstStormFrame] = useState<'frost' | 'rain'>();
  const pullback = useSharedValue(0);
  const siren = useSharedValue(0);
  const appraisalValue = useSharedValue(0);
  const appraisalProps = useAnimatedProps<TextInputProps & { text: string }>(() => {
    const value = String(Math.round(appraisalValue.value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return { text: '✦ ' + value };
  });
  const garden = state.demo;
  const { step, deadlineMs } = garden.ftue;
  const board = garden.offline.board;
  const fruit = board.pieces.filter(isFlora).find(piece => piece.plant.id === garden.ftue.primaryId)?.plant;
  const appraisal = fruit ? plantAppraisal(fruit) : 0;
  const trophy = garden.trophies.find(entry => entry.heirloom);
  const raid = step === 'raid_ready' || step === 'raid' ? tutorialRaidView(garden) : undefined;
  const raidOutcome = step === 'consignment' ? tutorialRaidOutcome(garden) : undefined;
  const raidSummary = raidOutcome
    ? raidOutcome.trapped
      ? `Trap sprung! Practice raid — you still kept ☀ ${raidOutcome.reward} and earned 2 starter seeds.`
      : raidOutcome.cuts === 0
        ? `You ran safely! Practice raid bonus: ☀ ${raidOutcome.reward} plus 2 starter seeds.`
        : `Clean getaway! You earned ☀ ${raidOutcome.reward} from Mara’s garden plus 2 starter seeds.`
    : undefined;
  const usesBoard = step !== 'raid' && step !== 'raid_ready' && step !== 'consignment';
  const showBoardChrome = usesBoard;
  const scale = Math.max(1, fontScale);
  const raidHeight = stageHeight || boardStageHeight;
  const forecast = step === 'push' ? selectForecast(state)?.exact.find(epoch => epoch.weather !== 'clear') : undefined;
  const stageWidth = Math.min(450, width - 32);
  const raidWidth = stageWidth - 2 * space.sm;
  const raidContentHeight = Math.max(0, raidHeight - 2 * space.xs);
  const raidGeometryKey = [raidWidth, raidContentHeight, fontScale].join(':');
  const raidTells = raid?.vines.map(vine => vine.tell).join(',');
  const raidPreviewKey = raidGeometryKey + ':' + raidTells;
  const warmRaid = step === 'north_wing' || step === 'raid_ready' || step === 'raid';
  useEffect(() => {
    if (warmRaid && raidContentHeight > 0) return prewarmVinePictures(raidWidth, raidContentHeight, fontScale,
      raster => setPreparedRaid({ key: raidGeometryKey, raster }));
  }, [warmRaid, raidWidth, raidContentHeight, fontScale, raidGeometryKey]);
  useEffect(() => {
    if (!raidTells || raidContentHeight <= 0) return;
    const frame = requestAnimationFrame(() => {
      let art: RaidPreviewArt | undefined;
      try { art = prepareRaidPreview(raidTells.split(',') as RaidTellKind[], raidWidth, raidContentHeight, fontScale); }
      catch { /* The animated vector grid can still be used if the preview cannot be allocated. */ }
      setRaidPreview({ key: raidPreviewKey, art });
    });
    return () => cancelAnimationFrame(frame);
  }, [raidTells, raidWidth, raidContentHeight, fontScale, raidPreviewKey]);
  useEffect(() => {
    if (step === 'raid_ready' || step === 'raid') prewarmConsignment();
    if (step === 'raid_ready') {
      void state.dispatch({ type: 'ftue', action: { kind: 'start_raid' } }).catch(() => undefined);
    }
  }, [step, state.dispatch]);
  const occupants = useMemo((): ConservatoryOccupant[] => board.pieces.flatMap(piece => {
    if (!isFlora(piece)) return [];
    const reactions = garden.events.flatMap(log => log.events.flatMap(event =>
      event.kind === 'resolution' && event.candidate.plant.id === piece.plant.id &&
        event.result.outcome === 'accepted' && event.candidate.plan.reaction.id ? [event.candidate.plan.reaction.id] : []));
    const strikes = firstStormFrame === 'frost' && piece.plant.id === garden.ftue.primaryId ? ['frost'] : piece.plant.strikes;
    return [{
      id: piece.plant.id, cellId: piece.cells[0]!, speciesId: garden.species[piece.plant.id] ?? 'sp_common_01',
      rarity: piece.plant.rarity, strikes, reactions, weightBucket: revealedBucket(strikes.length, piece.plant.weightGrams),
    }];
  }), [board, garden.events, garden.species, garden.ftue.primaryId, firstStormFrame]);
  const breakage = useBreakage(garden.userId, occupants, tutorialBeds);
  const dispatch = state.dispatch;
  const perform = useCallback((action: GardenAction) => {
    setError('');
    const before = gardenStore.getState().demo;
    void dispatch(action).then(() => {
      const after = gardenStore.getState().demo;
      if (action.type === 'plant') { sound(['garden_plant']); return; }
      if (action.type !== 'ftue') return;
      const event = action.action;
      const storm = after.events.at(-1);
      const strikes = storm && storm !== before.events.at(-1) ? stormCues(storm.events) : [];
      switch (event.kind) {
        case 'plant': sound(['garden_plant']); break;
        case 'first_storm': playCue('jar_uncork'); break;
        case 'lightning': sound(['storm_lightning', ...strikes.filter(id => id !== 'storm_lightning')]); break;
        case 'blood_moon': sound(['jar_uncork', 'weather_blood_moon', ...strikes]); break;
        case 'siren_choice':
          if (event.choice === 'harvest') sound(['harvest_coins', 'weather_aurora', ...strikes]);
          break;
        case 'harvest': sound(['harvest_coins', 'multiplier_pop']); break;
        case 'leave_raid':
          sound(after.suncoins > before.suncoins ? ['raid_flee', 'harvest_coins'] : ['raid_flee']);
          break;
        case 'cut': {
          const raid = Object.values(after.ftue.raid?.raids ?? {})[0];
          const cut = raid?.status === 'COMMITTED' ? raid.game?.vines[event.slot]?.kind
            : raid?.status === 'RESOLVED' && raid.replay?.trapped ? 'trap' : undefined;
          const cues = raidCutCues(cut);
          if (after.suncoins > before.suncoins) cues.push('harvest_coins');
          sound(cues);
          break;
        }
      }
    }).catch(value => setError(value instanceof Error ? value.message : 'That didn’t work. Try again.'));
  }, [dispatch, sound]);
  const tutorial = useCallback((action: FtueAction) => perform({ type: 'ftue', action }), [perform]);
  const completeTutorial = useCallback(() => {
    setError('');
    const queued = queueGardenTour(storage);
    void dispatch({ type: 'ftue', action: { kind: 'complete' } }).catch(value => {
      if (queued) cancelQueuedGardenTour(storage);
      setError(value instanceof Error ? value.message : 'Couldn’t open your garden. Try again.');
    });
  }, [dispatch]);
  useEffect(() => {
    let mounted = true;
    void isAppleOAuthAvailable().then(available => { if (mounted) setAppleAvailable(available); }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);
  const restoreWith = useCallback((provider: OAuthProvider) => {
    if (restoring) return;
    setRestoring(true);
    setRestoreError('');
    void (async () => {
      const credential = provider === 'apple' ? await requestAppleIdToken() : await requestGoogleIdToken();
      if (!credential) return;
      await gardenStore.getState().signInWithOAuth(provider, credential.idToken, credential.nonce);
      await logoutRevenueCat();
      queryClient.clear();
      setRestoreOpen(false);
      router.replace('/');
    })().catch(value => {
      setRestoreError(value instanceof Error ? value.message : 'Couldn’t restore your garden. Try again.');
    }).finally(() => setRestoring(false));
  }, [restoring, router]);
  const lightningReady = step === 'lightning' && !firstStormFrame;
  const motion = useAnimatedStyle(() => ({ transform: [{ scale: interpolate(pullback.value, [0, 1], [1.05, 1]) }] }));
  const visibleEvents = useMemo(() => firstStormFrame === 'frost' ? garden.events.filter(event => event.weather !== 'rain')
    : garden.events, [firstStormFrame, garden.events]);
  const current = visibleEvents.at(-1);
  const sirenStyle = useAnimatedStyle(() => ({ opacity: siren.value }));
  const weather = step === 'plant' ? 'rain' : firstStormFrame ?? current?.weather;
  const performDrop = useCallback((cell: number) => {
    setLanding(undefined);
    if (cell === 0 && lightningReady) tutorial({ kind: 'lightning' });
  }, [lightningReady, tutorial]);
  const unlockedCells = garden.unlockedBeds === 2 ? startingBeds : unlockedWing;
  const stageLayout = useMemo(() => stageHeight > 0 ? boardScene('2x2', stageWidth, stageHeight, [], [], unlockedCells)
    : undefined, [stageWidth, stageHeight, unlockedCells]);
  const seedBed = stageLayout?.trays[0];
  const seedHit = stageLayout?.hitRects[0];
  const dropSeed = (point: CanvasDropPoint) => {
    if (!boardPainted || !stageLayout) return;
    stage.current?.measureInWindow((x, y) => {
      if (boardCellAt(stageLayout, point.x - x, point.y - y) === 0) tutorial({ kind: 'plant' });
    });
  };
  const conducted = step === 'blood_moon';
  const appraisalPulse = useTotalPulse(conducted ? appraisal : 0, reduced);
  const eclipse = useMemo(() => step === 'siren' ? tutorialEclipseMultiplier(garden) : undefined,
    [garden.offline.board, garden.ftue.primaryId, step]);
  const elapsedConsignment = (deadlineMs ?? 0) <= state.nowMs;
  const countdownLength = step === 'siren' ? FTUE_SIREN_MS : step === 'what_if' ? FTUE_WHAT_IF_MS : FTUE_CONSIGNMENT_MS;
  const deadline = deadlineMs ?? 0;
  const countdown = formatCountdown(deadline, Math.max(state.nowMs, deadline - countdownLength));
  const destination = complete ? readTutorialDestination() : undefined;
  const pullBack = garden.unlockedBeds > 2 || garden.events.some(event => event.weather === 'blood_moon');
  useEffect(() => {
    recordTutorialStep(storage, garden.userId, step, garden.updatedAtMs, garden.createdAtMs);
  }, [garden.userId, garden.updatedAtMs, garden.createdAtMs, step]);
  useEffect(() => {
    if (!complete) return;
    clearTutorialDestination();
    if (dailyEntry) storage.delete(dailyEntryAfterTutorialKey);
  }, [complete, dailyEntry]);
  const previousStep = useRef({ step, audible, elapsedConsignment });
  useEffect(() => {
    const previous = previousStep.current;
    previousStep.current = { step, audible, elapsedConsignment };
    if (!audible || !previous.audible) return;
    if ((previous.step !== step && (step === 'first_storm' || step === 'raid_ready' || step === 'consignment' ||
         step === 'welcome_plant' || step === 'push')) ||
        (step === 'consignment' && previous.step === step && !previous.elapsedConsignment && elapsedConsignment)) {
      playCue('ftue_reveal');
    }
  }, [step, audible, elapsedConsignment]);

  useLiveSiren(`tutorial:${garden.userId}:${deadline}`,
    audible && step === 'siren' && deadline > state.nowMs && !reduced);
  useEffect(() => {
    if (step === 'siren') haptic('warning');
    if (step === 'aurora' || step === 'what_if') haptic('strike');
    pullback.value = withTiming(pullBack ? 1 : 0,
      { duration: reduced ? 0 : 500 });
    if (step === 'aurora') {
      const timer = setTimeout(() => {
        const before = gardenStore.getState().demo.events.at(-1);
        void state.dispatch({ type: 'ftue', action: { kind: 'aurora' } }).then(() => {
          const storm = gardenStore.getState().demo.events.at(-1);
          if (storm && storm !== before) sound(['weather_aurora', ...stormCues(storm.events)]);
        }).catch(() => undefined);
      }, 500);
      return () => clearTimeout(timer);
    }
    if (step === 'harvest') {
      setBloomReady(false);
      const timer = setTimeout(() => setBloomReady(true), 500);
      return () => clearTimeout(timer);
    }
  }, [step, pullBack, pullback, reduced, state.dispatch, sound]);
  useEffect(() => {
    if (step !== 'siren') return;
    siren.value = reduced ? 0.24 : withRepeat(withTiming(0.50, { duration: 500 }), -1, true);
    return () => { cancelAnimation(siren); siren.value = 0; };
  }, [step, reduced, siren]);
  useEffect(() => {
    if (!firstStormFrame || step !== 'lightning') return;
    const timer = setTimeout(() => setFirstStormFrame(firstStormFrame === 'frost' ? 'rain' : undefined),
      firstStormFrame === 'frost' ? 1200 : 550);
    return () => clearTimeout(timer);
  }, [firstStormFrame, step]);
  const playedFrame = useRef<typeof firstStormFrame>(undefined);
  useEffect(() => {
    const previous = playedFrame.current;
    const frame = step === 'lightning' ? firstStormFrame : undefined;
    playedFrame.current = frame;
    const cue = weatherCue(frame);
    if (audible && frame !== previous && cue) playCue(cue);
  }, [firstStormFrame, step, audible]);
  useEffect(() => {
    appraisalValue.value = reduced ? appraisal : withTiming(appraisal, { duration: 650 });
    return () => cancelAnimation(appraisalValue);
  }, [appraisal, appraisalValue, reduced]);
  if (complete) return <Redirect href={destination ?? (dailyEntry ? {
    pathname: '/(tabs)/daily-storm', params: dailyEntry === 'archive' ? { fromArchive: '1' } : { entryTicket: dailyEntry },
  } : '/')} />;
  const headline = step === 'siren' ? 'Raid warning!'
    : firstStormFrame === 'frost' ? 'Frost' : firstStormFrame === 'rain' ? 'Wet' : titles[step];
  return <SafeAreaView style={styles.screen} onLayout={showFirstFrame}>
    <SurfaceBackdrop tone="screen" rule={false} />
    <View style={styles.page}>
      <View style={styles.heading}>
        <View style={styles.kicker}>
          {step === 'siren' ? <Label style={styles.sirenKicker}>INCOMING RAID · {countdown}</Label> : <View />}
          <TutorialProgress step={step} />
        </View>
        <View style={[styles.headline, { minHeight: 40 * scale }]}>
        {step === 'raid_ready' ? <View style={styles.npc}><NpcName name={headline} style={styles.npcTitle} /></View>
          : <Title numberOfLines={1} adjustsFontSizeToFit style={[styles.title, step === 'siren' && styles.sirenTitle]}>
            {headline}{step === 'siren' && <Body style={styles.sirenTimer}>  {countdown}</Body>}
          </Title>}
        </View>
      </View>
      <View ref={stage} collapsable={false} style={[styles.stage, { width: stageWidth }]}
        onLayout={event => {
          const { height } = event.nativeEvent.layout;
          setStageHeight(height);
          if (usesBoard) setBoardStageHeight(height);
        }}>
        <SurfaceBackdrop />
        {step === 'consignment' ? stageHeight > 0 &&
          <Consignment ready={elapsedConsignment} countdown={countdown} width={stageWidth} height={stageHeight} raidSummary={raidSummary} />
          : usesBoard && stageLayout && <Animated.View style={[styles.stageContent,
            pullBack && step !== 'push' && motion]}>
          <ConservatoryCanvas width={stageWidth} height={stageHeight} boardSize="2x2" occupants={occupants} breakage={breakage}
            unlockedCells={unlockedCells} foregroundFrost={step === 'first_storm' || firstStormFrame === 'frost'}
            arc={conducted ? { fromCell: 0, toCell: 1 } : undefined}
            strikeEvents={visibleEvents} reducedMotion={reduced} onBoardPaint={markBoardPainted} memoryArchitecture
            {...(weather ? { weather } : {})} {...(landing ? { dropPoint: landing } : {})}
            {...(lightningReady ? { onCellPress: performDrop, onCellDrop: performDrop } : {})} />
          {step === 'siren' && <Animated.View pointerEvents="none" style={[styles.siren, sirenStyle]} />}
          {boardPainted && step === 'plant' && seedBed && seedHit && <>
            <BedSpotlight tray={seedBed} reduced={reduced} />
            <Pressable accessibilityRole="button" accessibilityLabel="Plant Starfruit in Bed 1"
              onPress={() => tutorial({ kind: 'plant' })}
              style={{ position: 'absolute', left: seedHit.x, top: seedHit.y, width: seedHit.width, height: seedHit.height }} />
          </>}
          {forecast && <IncomingWind wind={forecast.wind} name={weatherNames[forecast.weather]} />}
        </Animated.View>}
        {raid && raidContentHeight > 0 && <ScrollView pointerEvents={step === 'raid' ? 'auto' : 'none'}
          importantForAccessibility={step === 'raid' ? 'auto' : 'no-hide-descendants'}
          scrollEnabled={step === 'raid'} contentContainerStyle={styles.raid}
          style={styles.stageContent}>
          <RaidVines game={raid} initialWidth={raidWidth} now={state.nowMs} compact preview={step === 'raid_ready'}
            reserve={FTUE_RAID_SUNCOINS}
            previewArt={raidPreview?.key === raidPreviewKey ? raidPreview.art : undefined}
            prepared={raidPreview?.key === raidPreviewKey && !raidPreview.art ? false
              : preparedRaid?.key === raidGeometryKey ? preparedRaid.raster : undefined}
            paused={deadlineMs === undefined} maxHeight={raidContentHeight} reveals={tutorialRaidReveals(garden)}
            onCut={slot => tutorial({ kind: 'cut', slot })} />
        </ScrollView>}
        {showBoardChrome && !boardPainted && <View style={styles.loading} accessibilityRole="progressbar"
          accessibilityLabel="Preparing the glasshouse">
          <ActivityIndicator color={colors.gold} />
          <Label>Preparing the glasshouse</Label>
        </View>}
        {showBoardChrome && boardPainted && <View style={styles.readout} pointerEvents="none">
          {fruit && <Animated.View style={[styles.appraisalPill, appraisalPulse]}>
            {reduced || conducted ? <Body accessibilityLabel={`${appraisal.toLocaleString()} trophy value`}
              style={styles.appraisal}><CurrencyGlyph kind="appraisal" /> {appraisal.toLocaleString()}</Body> :
              <AppraisalText editable={false} caretHidden accessibilityLabel={`${appraisal.toLocaleString()} trophy value`}
                defaultValue="✦ 0" animatedProps={appraisalProps} style={styles.appraisal} />}
          </Animated.View>}
          {step === 'north_wing' && trophy && <View style={styles.heirloomScrim}>
            <Label style={styles.heirloomLabel}>Heirloom trophy</Label>
            <View style={styles.heirloomRow}>
              <Currency kind="appraisal" amount={trophy.appraisal} />
              <Currency kind="suncoins" amount={garden.suncoins} />
            </View>
          </View>}
          {step === 'siren' && <View style={styles.maraPill}><NpcName name="Baroness Mara" /></View>}
        </View>}
      </View>
      <View style={[styles.controlRegion, { width: stageWidth }]}>
        <ScrollView bounces={false} showsVerticalScrollIndicator={false} contentContainerStyle={styles.controls}>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        {step === 'plant' && <>
          <View style={styles.curator}>
            <HeadBotanistPortrait size={46} />
            <View style={styles.curatorBody}>
              <Label style={styles.curatorName}>Head Botanist</Label>
              <Body style={styles.curatorCopy}>Storms multiply plant value. Plant Starfruit before it rains.</Body>
            </View>
          </View>
          <Draggable reduced={reduced} onDrop={dropSeed}>
            <Button label="Plant Starfruit in Bed 1" disabled={!stageLayout} icon={<StarfruitSeed />} accessibilityHint="Tap or drag the seed onto Bed 1"
              onPress={() => tutorial({ kind: 'plant' })} />
          </Draggable>
          <Button compact variant="quiet" label="Already have a garden? Restore"
            onPress={() => { setRestoreError(''); setRestoreOpen(true); }} />
        </>}
        {step === 'first_storm' && <>
          <View style={styles.curator}>
            <HeadBotanistPortrait size={46} />
            <View style={styles.curatorBody}>
              <Label style={styles.curatorName}>Head Botanist</Label>
              <Body style={styles.curatorCopy}>Open a Storm Jar to stack Frost and Rain on Bed 1.</Body>
            </View>
          </View>
          <Button cue={false} label="Open Storm Jar" onPress={() => {
            setFirstStormFrame('frost');
            haptic('strike');
            tutorial({ kind: 'first_storm' });
          }} />
        </>}
        {step === 'lightning' && <>
          <Label style={styles.centerGold}>FROST ×{STRIKE_MATH.g[1]} → WET ×{STRIKE_MATH.g[2]}</Label>
          <View style={styles.curator}>
            <HeadBotanistPortrait size={46} />
            <View style={styles.curatorBody}>
              <Body style={styles.curatorCopy}>Wet plants conduct Lightning — strike Bed 1 to arc into Bed 2.</Body>
            </View>
          </View>
          <Draggable reduced={reduced} onDrop={point => { if (!firstStormFrame) setLanding(point); }}>
            <Button cue={false} label="Strike Bed 1 with Lightning" disabled={Boolean(firstStormFrame)} onPress={() => {
              haptic('strike');
              tutorial({ kind: 'lightning' });
            }} />
          </Draggable>
        </>}
        {conducted && <>
          <ConductedBadge reduced={reduced} />
          <Body style={styles.copy}>Open Blood Moon next — Lightning + Blood Moon triggers Overload.</Body>
          <Button cue={false} label="Open Blood Moon Jar" onPress={() => tutorial({ kind: 'blood_moon' })} />
        </>}
        {step === 'siren' && <>
          <Label style={styles.centerGold}>OVERLOAD ×{REACTION_CLASSES.good.appraisalMultiplier} · MARA SPOTTED YOUR PLANT</Label>
          <Body style={styles.sirenCopy}>Holding past {RAID.beaconStacks} storms exposes up to {RAID.reservePercent}% of <CurrencyGlyph kind="suncoins" /> Suncoins. Safe tutorial storm.</Body>
          <HarvestHold harvestNote="Bank safely now"
            holdNote={`Risk raid for ×${eclipse === undefined ? '' : eclipse.toFixed(2)} ✦ Eclipse`}
            onHarvest={() => tutorial({ kind: 'siren_choice', choice: 'harvest' })}
            onHold={() => tutorial({ kind: 'siren_choice', choice: 'hold' })} />
        </>}
        {step === 'what_if' && <Body style={[styles.copy, styles.sirenTimer]}>You banked safely — here’s the Eclipse storm you skipped · {countdown}</Body>}
        {step === 'aurora' && <Body style={styles.copy}>Blood Moon + Aurora = Eclipse!</Body>}
        {step === 'harvest' && <>
          <Body style={styles.copy}>Eclipse triggered! Harvest to bank <CurrencyGlyph kind="suncoins" /> Suncoins and a permanent <CurrencyGlyph kind="appraisal" /> Trophy.</Body>
          <Button cue={false} label="Harvest Heirloom" disabled={!bloomReady} onPress={() => tutorial({ kind: 'harvest' })} />
        </>}
        {step === 'north_wing' && <>
          <Body style={styles.copy}><CurrencyGlyph kind="suncoins" /> Suncoins buy seeds. <CurrencyGlyph kind="appraisal" /> Trophies stay in your Museum. Open North Wing for 2 more beds.</Body>
          {trophy && <PeakShareButton label="Share Glass-Breaker Harvest" peak={{
            kind: 'trophy', name: 'Starfruit Heirloom', artId: 'ftue_starfruit', appraisal: trophy.appraisal, glassBreaker: true,
          }} />}
          <Button label="Open North Wing" onPress={() => tutorial({ kind: 'north_wing' })} />
        </>}
        {step === 'raid_ready' && <Button label="Raid Baroness Mara" onPress={() => tutorial({ kind: 'start_raid' })} />}
        {step === 'raid' && <Button cue={false} label="Run now" variant="secondary" onPress={() => tutorial({ kind: 'leave_raid' })} />}
        {step === 'consignment' && <Button label={elapsedConsignment ? 'Claim seeds' : 'Opening…'}
          disabled={!elapsedConsignment} onPress={() => tutorial({ kind: 'claim_consignment' })} />}
        {step === 'welcome_plant' && <>
          <Body style={styles.copy}>Plant both gifts: 3-Minute Sprout grows fast; Mythic grows into a high-value trophy.</Body>
          {garden.seeds.map(seed => <Button key={seed.id} cue={false}
            label={seed.growthOverrideMs ? 'Plant 3-Min Sprout · Bed 4' : 'Plant Mythic · Bed 3'}
            onPress={() => perform({ type: 'plant', seedId: seed.id, bed: seed.growthOverrideMs ? 4 : 3 })} />)}
        </>}
        {step === 'push' && <>
          {forecast && <Body style={styles.center}>Next storm: {weatherNames[forecast.weather]} from {windNames[forecast.wind]} in {Math.max(0, Math.ceil((forecast.startsAtMs - state.nowMs) / MINUTE_MS))}m</Body>}
          {!forecast && <Body style={styles.center}>Real-time storms roll through every {WEATHER.epochMinutes} minutes.</Body>}
          <Body style={styles.center}>Turn on alerts for rare storms and incoming raids. Set Quiet Hours anytime.</Body>
          <View style={styles.actions}>
            <View style={styles.action}><Button label="Skip" variant="secondary" disabled={requesting} onPress={completeTutorial} /></View>
            <View style={styles.primaryAction}><Button label="Turn on alerts" disabled={requesting} onPress={() => {
              setRequesting(true);
              void requestPushAfterFtue().catch(() => undefined).finally(() => {
                setRequesting(false);
                completeTutorial();
              });
            }} /></View>
          </View>
        </>}
        </ScrollView>
      </View>
    </View>
    <Sheet visible={restoreOpen} title="Restore your garden" onClose={() => { if (!restoring) setRestoreOpen(false); }}>
      <Body muted>Sign in with the account linked to your garden to skip the tutorial and pick up where you left off.</Body>
      {restoreError ? <Notice tone="danger">{restoreError}</Notice> : null}
      <Button label="Sign in with Google" variant="secondary" disabled={restoring} onPress={() => restoreWith('google')} />
      {appleAvailable && <Button label="Sign in with Apple" variant="secondary" disabled={restoring} onPress={() => restoreWith('apple')} />}
    </Sheet>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.obsidian, paddingHorizontal: space.md },
  page: { flex: 1, gap: space.xs },
  heading: { gap: space.xs, paddingTop: space.xs },
  kicker: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { textAlign: 'center', fontSize: 33 },
  headline: { justifyContent: 'center' },
  npc: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: space.sm },
  npcTitle: { fontFamily: fonts.title, fontSize: 30 },
  sirenKicker: { color: colors.crimson, fontSize: 12, letterSpacing: 1.2, backgroundColor: '#2E1115', paddingHorizontal: 8,
    paddingVertical: 2, borderRadius: 4, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.crimson },
  sirenTitle: { color: '#FFD6CE' },
  sirenTimer: { color: colors.gold, fontVariant: ['tabular-nums'] },
  appraisalPill: { backgroundColor: '#0B1416EE', borderColor: colors.brass, borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 5, paddingHorizontal: space.sm, paddingVertical: 2 },
  appraisal: { color: colors.gold, fontFamily: fonts.body, fontSize: 18, padding: 0, fontVariant: ['tabular-nums'] },
  heirloomScrim: { backgroundColor: '#081012EA', borderColor: colors.brass, borderWidth: 1, borderRadius: 10,
    paddingHorizontal: space.md, paddingVertical: space.xs + 2, alignItems: 'center', gap: 2 },
  heirloomLabel: { color: colors.gold, fontSize: 12, letterSpacing: 1.4 },
  heirloomRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  maraPill: { backgroundColor: '#0B1416E0', borderColor: colors.crimson, borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 6, paddingHorizontal: space.sm, paddingVertical: 2 },
  stage: { flex: 1, minHeight: 200, overflow: 'hidden', alignSelf: 'center', backgroundColor: colors.panel, borderColor: colors.trace,
    borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  stageContent: { ...StyleSheet.absoluteFillObject },
  loading: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: space.sm,
    backgroundColor: '#111D1F' },
  siren: { ...StyleSheet.absoluteFillObject, borderColor: colors.crimson, borderWidth: 4, backgroundColor: colors.crimson + '28' },
  readout: { position: 'absolute', left: 0, right: 0, bottom: space.sm, alignItems: 'center', gap: 4 },
  raid: { flexGrow: 1, paddingVertical: space.xs },
  controlRegion: { alignSelf: 'center', flexGrow: 0, flexShrink: 0, maxHeight: '46%', zIndex: 1, paddingBottom: space.xs },
  controls: { gap: space.xs, paddingVertical: space.xs },
  curator: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.sm, paddingVertical: space.xs,
    borderRadius: 8, backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  curatorBody: { flex: 1, gap: 1 },
  curatorName: { color: colors.gold, fontSize: 12, letterSpacing: 1.1 },
  curatorCopy: { color: colors.text, fontSize: 15, lineHeight: 19, textAlign: 'left' },
  copy: { color: colors.text, fontSize: 15, lineHeight: 20, textAlign: 'center' },
  sirenCopy: { color: colors.text, fontSize: 14, lineHeight: 18, textAlign: 'center' },
  centerGold: { color: colors.gold, fontSize: 14, textAlign: 'center' },
  center: { textAlign: 'center' },
  actions: { flexDirection: 'row', gap: space.sm },
  action: { flex: 1 },
  primaryAction: { flex: 2 },
});
