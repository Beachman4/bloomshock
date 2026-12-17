import { isFlora, plantAppraisal, REACTION_CLASSES } from '@bloomshock/engine';
import { Redirect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View, useWindowDimensions, type TextInputProps } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, interpolate, runOnJS, useAnimatedProps, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import { HarvestHold } from '../conservatory/HarvestHold';
import { useReducedMotion } from '../conservatory/preferences';
import { FTUE_ACCELERATED_GROWTH_MS, FTUE_CONSIGNMENT_MS, FTUE_SIREN_MS, FTUE_WHAT_IF_MS,
  tutorialRaidReveals, tutorialRaidView, type FtueAction } from '../game/ftue';
import type { GardenAction } from '../game/local-garden';
import type { FtueStep } from '../game/model';
import { useGarden } from '../game/native-store';
import { selectForecast, selectFtueComplete } from '../game/store';
import { MINUTE_MS } from '../game/weather';
import { clearTutorialDestination, readTutorialDestination } from '../links/route-screen';
import { dailyEntryAfterTutorialKey } from '../links/routes';
import { haptic } from '../platform/haptics';
import { showFirstFrame } from '../platform/first-frame';
import { storage } from '../platform/native-storage';
import { requestPushAfterFtue } from '../platform/notifications';
import { prewarmVinePictures, RaidVines } from '../raid/Vines';
import { ConservatoryCanvas, type CanvasDropPoint, type ConservatoryOccupant } from '../renderer/ConservatoryCanvas';
import { boardCellAt, boardScene } from '../renderer/scene';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { TrophyCloche } from '../renderer/TrophyCloche';
import { colors, fonts, space } from '../theme';
import { Body, Button, Currency, CurrencyGlyph, formatCountdown, Label, Notice, NpcName, OfflineLabel, SurfaceBackdrop, Title } from '../ui';
import { weatherNames, windNames } from '../ui/weather';
import { recordTutorialStep } from './telemetry';

const titles: Record<FtueStep, string> = {
  plant: 'Plant it.', first_storm: 'The first storm', lightning: 'Order & layout matter.',
  blood_moon: 'Conducted', siren: 'Raid inbound', aurora: 'Aurora approaches',
  what_if: 'What if you held?', harvest: 'Eclipse', north_wing: 'The North Wing',
  raid_ready: 'Baroness Mara', raid: 'Cut deeper or run?', consignment: 'Welcome Consignment',
  welcome_plant: 'Plant your new seeds', push: 'Your next storm', complete: 'Your conservatory',
};
const AppraisalText = Animated.createAnimatedComponent(TextInput);
const startingBeds = [0, 1] as const;
const unlockedWing = [0, 1, 2, 3] as const;

function FirstStormGlyphs() {
  return <Body style={styles.center}>❄︎ FROST → <CurrencyGlyph kind="dewdrops" /> WET</Body>;
}

function Draggable({ onDrop, children, enabled }: PropsWithChildren<{
  onDrop: (point: CanvasDropPoint, displacement: CanvasDropPoint) => void; enabled: boolean;
}>) {
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const pan = Gesture.Pan().enabled(enabled).minDistance(8)
    .onChange(e => { x.value = e.translationX; y.value = e.translationY; })
    .onEnd(e => { runOnJS(onDrop)({ x: e.absoluteX, y: e.absoluteY }, { x: e.translationX, y: e.translationY }); })
    .onFinalize(() => { x.value = withTiming(0); y.value = withTiming(0); });
  const motion = useAnimatedStyle(() => ({ zIndex: 5, transform: [{ translateX: x.value }, { translateY: y.value }] }));
  return <GestureDetector gesture={pan}><Animated.View style={motion}>{children}</Animated.View></GestureDetector>;
}

export default function Tutorial() {
  const state = useGarden(state => state);
  const { width, height, fontScale } = useWindowDimensions();
  const [stageHeight, setStageHeight] = useState(0);
  const [stageReady, setStageReady] = useState(false);
  const stageFrame = useRef<number | undefined>(undefined);
  const firstLayout = useCallback(() => {
    showFirstFrame();
    if (stageFrame.current !== undefined) return;
    stageFrame.current = requestAnimationFrame(() => {
      stageFrame.current = requestAnimationFrame(() => setStageReady(true));
    });
  }, []);
  useEffect(() => () => { if (stageFrame.current !== undefined) cancelAnimationFrame(stageFrame.current); }, []);
  const [error, setError] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [dailyEntry] = useState(() => storage.getString(dailyEntryAfterTutorialKey));
  const [landing, setLanding] = useState<CanvasDropPoint>();
  const reduced = useReducedMotion();
  const [bloomReady, setBloomReady] = useState(false);
  const [firstStormFrame, setFirstStormFrame] = useState<'frost' | 'rain'>();
  const pullback = useSharedValue(0);
  const siren = useSharedValue(0);
  const seedGlow = useSharedValue(0);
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
  const raid = tutorialRaidView(garden);
  useEffect(() => {
    if (step === 'raid_ready') return prewarmVinePictures();
  }, [step]);
  const forecast = step === 'push' ? selectForecast(state)?.exact.find(epoch => epoch.weather !== 'clear') : undefined;
  const stageWidth = Math.min(450, width - 32);
  const clocheSize = Math.max(1, Math.min(stageWidth * 0.46, stageHeight - 64));
  const seedSize = 74;
  const occupants = useMemo((): ConservatoryOccupant[] => board.pieces.flatMap(piece => {
    if (!isFlora(piece)) return [];
    const reactions = garden.events.flatMap(log => log.events.flatMap(event =>
      event.kind === 'resolution' && event.candidate.plant.id === piece.plant.id &&
        event.result.outcome === 'accepted' && event.candidate.plan.reaction.id ? [event.candidate.plan.reaction.id] : []));
    return [{
      id: piece.plant.id, cellId: piece.cells[0]!, speciesId: garden.species[piece.plant.id] ?? 'sp_common_01',
      rarity: piece.plant.rarity,
      strikes: firstStormFrame === 'frost' && piece.plant.id === garden.ftue.primaryId ? ['frost'] : piece.plant.strikes,
      reactions,
    }];
  }), [board, garden.events, garden.species, garden.ftue.primaryId, firstStormFrame]);
  const dispatch = state.dispatch;
  const perform = useCallback((action: GardenAction) => {
    setError('');
    void dispatch(action).catch(value => setError(value instanceof Error ? value.message : 'Action unavailable.'));
  }, [dispatch]);
  const tutorial = useCallback((action: FtueAction) => perform({ type: 'ftue', action }), [perform]);
  const dropAction = step === 'plant' ? 'plant' : step === 'lightning' && !firstStormFrame ? 'lightning' : undefined;
  const motion = useAnimatedStyle(() => ({ transform: [{ scale: interpolate(pullback.value, [0, 1], [1.05, 1]) }] }));
  const visibleEvents = useMemo(() => firstStormFrame === 'frost' ? garden.events.filter(event => event.weather !== 'rain')
    : garden.events, [firstStormFrame, garden.events]);
  const current = visibleEvents.at(-1);
  const sirenStyle = useAnimatedStyle(() => ({ opacity: siren.value }));
  const seedStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 + seedGlow.value * 0.13 }] }));
  const weather = step === 'plant' ? 'rain' : current?.weather;
  const performDrop = useCallback((cell: number) => {
    setLanding(undefined);
    if (cell === 0 && dropAction) tutorial({ kind: dropAction });
  }, [dropAction, tutorial]);
  const unlockedCells = garden.unlockedBeds === 2 ? startingBeds : unlockedWing;
  const stageLayout = useMemo(() => stageHeight > 0 ? boardScene('2x2', stageWidth, stageHeight, [], [], unlockedCells)
    : undefined, [stageWidth, stageHeight, unlockedCells]);
  const seedBed = stageLayout?.hitRects[0];
  const seedAnchor = { x: (seedBed?.x ?? 0) + (seedBed?.width ?? 0) / 2,
    y: Math.max(seedSize / 2 + 4, (seedBed?.y ?? 0) - seedSize / 2) };
  const conducted = step === 'blood_moon';
  const conductedPops = useMemo(() => conducted ? [{
    id: 'tutorial-conducted', cell: 0, text: '✦ ' + appraisal.toLocaleString(), tone: 'gold' as const,
  }] : undefined, [conducted, appraisal]);
  const elapsedConsignment = (deadlineMs ?? 0) <= state.nowMs;
  const countdownLength = step === 'siren' ? FTUE_SIREN_MS : step === 'what_if' ? FTUE_WHAT_IF_MS : FTUE_CONSIGNMENT_MS;
  const deadline = deadlineMs ?? 0;
  const countdown = formatCountdown(deadline, Math.max(state.nowMs, deadline - countdownLength));
  const phaseIsRaid = step === 'raid' || step === 'raid_ready';
  const complete = selectFtueComplete(state);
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
  useEffect(() => {
    if (step === 'siren') haptic('warning');
    if (step === 'aurora' || step === 'what_if') haptic('strike');
    pullback.value = withTiming(pullBack ? 1 : 0,
      { duration: reduced ? 0 : 500 });
    if (step === 'aurora') {
      const timer = setTimeout(() => {
        void state.dispatch({ type: 'ftue', action: { kind: 'aurora' } }).catch(() => undefined);
      }, 500);
      return () => clearTimeout(timer);
    }
    if (step === 'harvest') {
      setBloomReady(false);
      const timer = setTimeout(() => setBloomReady(true), 500);
      return () => clearTimeout(timer);
    }
  }, [step, pullBack, pullback, reduced, state.dispatch]);
  useEffect(() => {
    if (step !== 'siren') return;
    siren.value = reduced ? 0.24 : withRepeat(withTiming(0.50, { duration: 500 }), -1, true);
    let stopSound: (() => void) | undefined;
    let active = true;
    if (!reduced) void import('../platform/siren').then(({ playSiren }) => { if (active) stopSound = playSiren(); });
    return () => { active = false; stopSound?.(); cancelAnimation(siren); siren.value = 0; };
  }, [step, reduced, siren]);
  useEffect(() => {
    if (step !== 'plant' || reduced) return;
    seedGlow.value = withRepeat(withTiming(1, { duration: 900 }), -1, true);
    return () => { cancelAnimation(seedGlow); seedGlow.value = 0; };
  }, [step, reduced, seedGlow]);
  useEffect(() => {
    if (!firstStormFrame) return;
    const timer = setTimeout(() => setFirstStormFrame(firstStormFrame === 'frost' ? 'rain' : undefined),
      firstStormFrame === 'frost' ? 800 : 550);
    return () => clearTimeout(timer);
  }, [firstStormFrame]);
  useEffect(() => {
    appraisalValue.value = reduced ? appraisal : withTiming(appraisal, { duration: 650 });
    return () => cancelAnimation(appraisalValue);
  }, [appraisal, appraisalValue, reduced]);
  if (complete) return <Redirect href={destination ?? (dailyEntry ? {
    pathname: '/(tabs)/daily-storm', params: dailyEntry === 'archive' ? { fromArchive: '1' } : { entryTicket: dailyEntry },
  } : '/')} />;
  const headline = step === 'siren' ? 'RAID INBOUND ' + countdown
    : firstStormFrame === 'frost' ? 'Frost' : firstStormFrame === 'rain' ? 'Wet' : titles[step];
  return <SafeAreaView style={styles.screen} onLayout={firstLayout}>
    <SurfaceBackdrop tone="screen" rule={false} />
    <View style={styles.page}>
      <View style={[styles.heading, { minHeight: Math.min(height * 0.24, 36 + 69 * fontScale) }]}>
        <OfflineLabel compact />
        {step === 'raid_ready' ? <View style={styles.npc}><NpcName name={headline} style={styles.npcTitle} /></View>
          : <Title style={step === 'siren' ? styles.alertTitle : styles.title}>{headline}</Title>}
      </View>
      <View style={[styles.stage, { width: stageWidth }]} onLayout={event => setStageHeight(event.nativeEvent.layout.height)}>
        <SurfaceBackdrop />
        {step === 'raid' && raid ? <ScrollView contentContainerStyle={styles.raid} style={styles.stageContent}>
          <RaidVines game={raid} initialWidth={stageWidth} now={state.nowMs} compact maxHeight={stageHeight - Math.ceil(96 * fontScale)} reveals={tutorialRaidReveals(garden)}
            onCut={slot => tutorial({ kind: 'cut', slot })} />
        </ScrollView> : stageReady && (step === 'consignment' ? <View style={styles.consignment}>
          <View style={styles.consignmentSeeds}>
            <SurfaceBackdrop tone="raised" />
            <View accessible accessibilityLabel="Welcome Mythic seed">
              <TrophyCloche artId="night_sail" size={clocheSize} />
            </View>
            <View accessible accessibilityLabel="Accelerated Sprout seed">
              <TrophyCloche artId="brinewick" size={clocheSize} />
            </View>
          </View>
          <Title style={styles.count}>{elapsedConsignment ? 'Live' : countdown}</Title>
        </View> : stageLayout && <Animated.View style={[styles.stageContent, motion]}>
          <ConservatoryCanvas width={stageWidth} height={stageHeight} boardSize="2x2" occupants={occupants}
            unlockedCells={unlockedCells}
            arc={conducted ? { fromCell: 0, toCell: 1 } : undefined} pops={conductedPops}
            strikeEvents={visibleEvents} reducedMotion={reduced}
            {...(weather ? { weather } : {})} {...(landing ? { dropPoint: landing } : {})}
            {...(dropAction ? { selectedCell: 0, onCellPress: performDrop, onCellDrop: performDrop } : {})} />
          {step === 'siren' && <Animated.View pointerEvents="none" style={[styles.siren, sirenStyle]} />}
          {step === 'plant' && <View style={[styles.seedAnchor, { left: seedAnchor.x - seedSize / 2, top: seedAnchor.y - seedSize / 2 }]}>
            <Draggable enabled={!reduced} onDrop={(_windowPoint, displacement) => {
              if (boardCellAt(stageLayout, seedAnchor.x + displacement.x, seedAnchor.y + displacement.y) === 0) {
                tutorial({ kind: 'plant' });
              }
            }}>
              <Pressable onPress={() => tutorial({ kind: 'plant' })} accessibilityRole="button"
                accessibilityLabel="Starfruit seed" accessibilityHint="Drag to Bed 1 or tap to plant" style={styles.seedTarget}>
                <Animated.View pointerEvents="none" style={seedStyle}><SpecimenImage artId="starfruit_titan" size={seedSize} /></Animated.View>
              </Pressable>
            </Draggable>
          </View>}
        </Animated.View>)}
        <View style={styles.readout} pointerEvents="none">
          {fruit && !conducted && (reduced ? <Currency kind="appraisal" amount={appraisal} /> :
            <AppraisalText editable={false} caretHidden accessibilityLabel={`${appraisal.toLocaleString()} Appraisal`}
              defaultValue="✦ 0" animatedProps={appraisalProps} style={{ color: colors.copper, fontFamily: fonts.body,
                fontSize: 18, padding: 0, fontVariant: ['tabular-nums'] }} />)}
          {step === 'north_wing' && trophy && <><Label>Heirloom trophy</Label><Currency kind="appraisal" amount={trophy.appraisal} />
            <Currency kind="suncoins" amount={garden.suncoins} /></>}
          {step === 'siren' && <NpcName name="Baroness Mara" />}
        </View>
      </View>
      <ScrollView style={{ flexGrow: 0, maxHeight: height * 0.42 }}
        contentContainerStyle={styles.controls} keyboardShouldPersistTaps="handled">
        {error ? <Notice tone="danger">{error}</Notice> : null}
        {step === 'plant' && <Button label="Plant in Bed 1" onPress={() => tutorial({ kind: 'plant' })} />}
        {step === 'first_storm' && <>
          <FirstStormGlyphs />
          <Button label="Open Storm Jar" onPress={() => {
            setFirstStormFrame('frost');
            haptic('strike');
            tutorial({ kind: 'first_storm' });
          }} />
        </>}
        {step === 'lightning' && (firstStormFrame ? <FirstStormGlyphs />
          : <Draggable enabled={!reduced} onDrop={setLanding}>
            <Button label="ϟ Lightning Jar · Strike Bed 1" onPress={() => {
              haptic('strike');
              tutorial({ kind: 'lightning' });
            }} />
          </Draggable>)}
        {conducted && <>
          <Title accessibilityLabel={`${appraisal.toLocaleString()} Appraisal`} style={styles.payout}>
            <CurrencyGlyph kind="appraisal" /> {appraisal.toLocaleString()}
          </Title>
          <Body style={styles.center}>Lightning arced to the Wet sprout in Bed 2.</Body>
          <Button label="Open Blood Jar" onPress={() => tutorial({ kind: 'blood_moon' })} />
        </>}
        {step === 'siren' && <>
          <Label style={styles.center}>OVERLOAD ×{REACTION_CLASSES.good.appraisalMultiplier}</Label>
          <Body style={styles.center}>First storm protected: 0% shatter.</Body>
          <HarvestHold onHarvest={() => tutorial({ kind: 'siren_choice', choice: 'harvest' })}
            onHold={() => tutorial({ kind: 'siren_choice', choice: 'hold' })} />
        </>}
        {step === 'what_if' && <Body style={styles.center}>Eclipse preview · {countdown}</Body>}
        {step === 'harvest' && <Button label="Harvest Heirloom" disabled={!bloomReady} onPress={() => tutorial({ kind: 'harvest' })} />}
        {step === 'north_wing' && <>
          <Body style={styles.center}>Bigger house. Bigger storms.</Body>
          <Button label="Use North Wing Key" onPress={() => tutorial({ kind: 'north_wing' })} />
        </>}
        {step === 'raid_ready' && <Button label="Start raid" onPress={() => tutorial({ kind: 'start_raid' })} />}
        {phaseIsRaid && step === 'raid' && <>
          <View style={styles.npc}><NpcName name="Baroness Mara" /><Body muted>Tells can mislead.</Body></View>
          <Button label="Run now" variant="secondary" onPress={() => tutorial({ kind: 'leave_raid' })} />
        </>}
        {step === 'consignment' && <>
          <Body style={styles.center}>Welcome Mythic Seed + {FTUE_ACCELERATED_GROWTH_MS / MINUTE_MS}m Accelerated Sprout</Body>
          <Button label={elapsedConsignment ? 'Claim seeds' : 'Consignment opening'} disabled={!elapsedConsignment}
            onPress={() => tutorial({ kind: 'claim_consignment' })} />
        </>}
        {step === 'welcome_plant' && garden.seeds.map(seed => <Button key={seed.id}
          label={seed.growthOverrideMs ? 'Plant Accelerated Sprout · Bed 4' : 'Plant Welcome Mythic · Bed 3'}
          onPress={() => perform({ type: 'plant', seedId: seed.id, bed: seed.growthOverrideMs ? 4 : 3 })} />)}
        {step === 'push' && <>
          {forecast && <Body style={styles.center}>{weatherNames[forecast.weather]} from {windNames[forecast.wind]} in {Math.max(0, Math.ceil((forecast.startsAtMs - state.nowMs) / MINUTE_MS))}m</Body>}
          {!forecast && <Body style={styles.center}>No storms in the visible forecast.</Body>}
          <Body style={styles.center}>Get storm alerts. Free Quiet Hours included.</Body>
          <View style={styles.actions}>
            <View style={styles.action}><Button label="Skip" variant="secondary" disabled={requesting} onPress={() => tutorial({ kind: 'complete' })} /></View>
            <View style={styles.action}><Button label="Confirm" disabled={requesting} onPress={() => {
              setRequesting(true);
              void requestPushAfterFtue().catch(() => undefined).finally(() => {
                setRequesting(false);
                tutorial({ kind: 'complete' });
              });
            }} /></View>
          </View>
        </>}
      </ScrollView>
    </View>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.obsidian, paddingHorizontal: space.md },
  page: { flex: 1, gap: space.xs },
  heading: { gap: 4, alignItems: 'stretch', justifyContent: 'center', paddingTop: space.xs },
  title: { textAlign: 'center', fontSize: 33 },
  npc: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: space.sm },
  npcTitle: { fontFamily: fonts.title, fontSize: 30 },
  payout: { fontSize: 37, color: colors.gold, textAlign: 'center' },
  alertTitle: { color: colors.crimson, fontSize: 32, textAlign: 'center', fontVariant: ['tabular-nums'] },
  stage: { flex: 1, overflow: 'hidden', alignSelf: 'center', backgroundColor: colors.panel, borderColor: colors.trace,
    borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  stageContent: { ...StyleSheet.absoluteFillObject },
  siren: { ...StyleSheet.absoluteFillObject, borderColor: colors.crimson, borderWidth: 2, backgroundColor: colors.crimson + '15' },
  seedAnchor: { position: 'absolute', zIndex: 4 },
  seedTarget: { alignItems: 'center', justifyContent: 'center' },
  readout: { position: 'absolute', left: 0, right: 0, bottom: space.sm, alignItems: 'center', gap: 4 },
  consignment: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  consignmentSeeds: { flexDirection: 'row', justifyContent: 'center', width: '100%',
    overflow: 'hidden', paddingTop: 8, borderBottomWidth: 4, borderBottomColor: colors.brass },
  count: { color: colors.cyan, fontVariant: ['tabular-nums'] },
  raid: { flexGrow: 1, paddingVertical: space.xs },
  controls: { flexGrow: 1, justifyContent: 'center', gap: space.xs, paddingBottom: space.xs },
  center: { textAlign: 'center' },
  actions: { flexDirection: 'row', gap: space.sm },
  action: { flex: 1 },
});
