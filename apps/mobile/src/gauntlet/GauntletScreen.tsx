import { isFlora, pieceCell, type StormEvent, type StrikeWeather, type Wind } from '@bloomshock/engine';
import { Canvas, Circle, Group, Line, Path, vec } from '@shopify/react-native-skia';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { stormCues } from '../audio/events';
import { playCue } from '../audio/manager';
import { useScreenAudio } from '../audio/useAudio';
import { oddsPops, oddsSummary } from '../conservatory/jar-odds';
import { occupantsFromBoard } from '../conservatory/occupants';
import { useReducedMotion } from '../conservatory/preferences';
import { JarRack } from '../conservatory/StormRack';
import { recordWingMilestone, useWings } from '../conservatory/useWings';
import { wings } from '../conservatory/wings';
import { amount, strikeFeedback } from '../conservatory/view';
import { useMetaRewardActions, useMetaRewards } from '../game/meta-client';
import { useGarden } from '../game/native-store';
import { practiceCosmetics } from '../net/cosmetics';
import { haptic } from '../platform/haptics';
import { storage } from '../platform/native-storage';
import { useCanvasFit } from '../renderer/canvas-fit';
import { ConservatoryCanvas } from '../renderer/ConservatoryCanvas';
import { displayName } from '../renderer/species';
import { PeakShareButton } from '../share/PeakShareButton';
import { colors, space } from '../theme';
import { Badge, Body, Button, CurrencyGlyph, Label, navigationBottomInset, Notice, Screen, Surface, Title } from '../ui';
import { emitMilestone } from '../ui/MilestoneBanner';
import { emitRewardBurst } from '../ui/RewardBurst';
import {
  bankPlant, bankValue, bosses, chooseInstrument, currentBoss, fireGauntletJar, GAUNTLET, gauntletOdds, instruments, restoreGauntlet,
  startGauntlet, target, type GauntletRun, type InstrumentId,
} from './engine';

const landMs = 1_700;
const feedbackMs = 2_600;
const bedName = (cell: number) => `Bed ${cell + 1}`;
const emblemSize = 46;

function savedBest(key: string) {
  const best = Number(storage.getString(key));
  return Number.isSafeInteger(best) && best > 0 ? best : 0;
}

function Points({ value }: { readonly value: number }) {
  return <><CurrencyGlyph kind="appraisal" /> {amount(value)}</>;
}

const InstrumentEmblem = memo(function InstrumentEmblem({ id }: { readonly id: InstrumentId }) {
  const fit = useCanvasFit(emblemSize, emblemSize);
  return <View style={styles.emblemBox}>
    <Canvas style={styles.emblemCanvas}>
      <Group transform={fit.transform}>
        <Circle cx={23} cy={23} r={20} color="#141E24" />
        <Circle cx={23} cy={23} r={19} color={colors.brass} style="stroke" strokeWidth={1.6} />
        {id === 'storm_capacitor' && <>
          <Path path="M16 12 H30 V34 H16 Z" color="#26343C" />
          <Path path="M16 12 H30 V34 H16 Z" color={colors.gold} style="stroke" strokeWidth={1.4} />
          <Path path="M25 14 L18 24 H24 L20 32 L29 21 H23 Z" color={colors.gold} />
        </>}
        {id === 'echo_coil' && <>
          <Circle cx={23} cy={23} r={12} color={colors.gold} style="stroke" strokeWidth={1.5} />
          <Circle cx={23} cy={23} r={7.5} color={colors.copper} style="stroke" strokeWidth={1.4} />
          <Circle cx={23} cy={23} r={3} color={colors.gold} />
        </>}
        {id === 'alchemists_prism' && <>
          <Path path="M23 10 L35 32 H11 Z" color="#352048" />
          <Path path="M23 10 L35 32 H11 Z" color={colors.gold} style="stroke" strokeWidth={1.6} />
          <Line p1={vec(23, 14)} p2={vec(23, 30)} color={colors.water} strokeWidth={1.5} />
        </>}
        {id === 'barometer_of_greed' && <>
          <Circle cx={23} cy={24} r={12} color="#261D12" />
          <Circle cx={23} cy={24} r={12} color={colors.gold} style="stroke" strokeWidth={1.5} />
          <Line p1={vec(23, 24)} p2={vec(31, 17)} color={colors.crimson} strokeWidth={2} />
          <Circle cx={23} cy={24} r={2.5} color={colors.gold} />
        </>}
        {id === 'prismatic_loupe' && <>
          <Circle cx={20} cy={20} r={9} color="#1A2E38" />
          <Circle cx={20} cy={20} r={9} color={colors.gold} style="stroke" strokeWidth={2} />
          <Line p1={vec(27, 27)} p2={vec(35, 35)} color={colors.brass} strokeWidth={3} />
          <Circle cx={17} cy={17} r={2.5} color="#A6F0FF" />
        </>}
        {id === 'gale_vane' && <>
          <Line p1={vec(23, 10)} p2={vec(23, 36)} color={colors.brass} strokeWidth={2} />
          <Path path="M11 19 H33 L28 14 M33 19 L28 24" color={colors.gold} style="stroke" strokeWidth={2} />
        </>}
      </Group>
    </Canvas>
  </View>;
});

function InstrumentCard({ id, onPress }: { readonly id: InstrumentId; readonly onPress: () => void }) {
  const { name, rule } = instruments[id];
  return <Pressable accessibilityRole="button" accessibilityLabel={`${name}. ${rule}`} accessibilityHint="Takes this instrument" onPress={onPress}>
    <Surface tone="raised" style={styles.instrumentCard}>
      <InstrumentEmblem id={id} />
      <View style={styles.instrumentCopy}>
        <Label style={styles.gold}>{name}</Label>
        <Body style={styles.small}>{rule}</Body>
      </View>
    </Surface>
  </Pressable>;
}

export default function GauntletScreen() {
  const account = useGarden(state => state.server?.accountId) ?? practiceCosmetics;
  return <Gauntlet key={account} account={account} />;
}

function Gauntlet({ account }: { readonly account: string }) {
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const sound = useScreenAudio();
  const meta = useMetaRewards();
  const metaActions = useMetaRewardActions();
  const runKey = `gauntlet.run.v1:${account}`;
  const bestKey = `gauntlet.best.v1:${account}`;
  const [run, setRun] = useState(() => restoreGauntlet(storage.getString(runKey)));
  const [best, setBest] = useState(() => savedBest(bestKey));
  const [landed, setLanded] = useState<GauntletRun>();
  const [strike, setStrike] = useState<{ id: string; atMs: number; weather: StrikeWeather; events: readonly StormEvent[]; echoed: boolean }>();
  const [armed, setArmed] = useState<StrikeWeather>();
  const [wind, setWind] = useState<Wind>('N');
  const [cell, setCell] = useState<number>();
  const [error, setError] = useState('');
  const [chestBusy, setChestBusy] = useState(false);
  const [chestNote, setChestNote] = useState('');
  const claimedSeed = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!landed) return;
    const timer = setTimeout(() => setLanded(undefined), landMs);
    return () => clearTimeout(timer);
  }, [landed]);
  useEffect(() => {
    if (!strike) return;
    const timer = setTimeout(() => setStrike(undefined), feedbackMs);
    return () => clearTimeout(timer);
  }, [strike]);

  const won = run?.phase === 'won';
  const wingUp = useWings(account).chosen === 'brass_skylight';
  useEffect(() => {
    if (won) recordWingMilestone(account, { gauntletCleared: true });
  }, [account, won]);

  const chestClaimed = meta.data.gauntletDaily.claimed;

  async function claimDailyChest() {
    if (!run || chestBusy || chestClaimed) return;
    setChestBusy(true);
    setChestNote('');
    try {
      const res = await metaActions.claimGauntletDaily(run.seed, Math.max(1, run.total));
      claimedSeed.current = run.seed;
      if (!res.alreadyClaimed) {
        emitRewardBurst({ kind: 'suncoins', amount: 150, label: 'Speed-Grow + Contract +1' });
        emitMilestone({ title: 'Daily Gauntlet Chest Opened!', subtitle: '+150 ☀ · Speed-Grow Fertilizer · +1 Contract Credit', icon: 'gift', sound: false });
      }
      setChestNote('Daily Gauntlet Chest claimed: +150 ☀, 1× Speed-Grow Fertilizer, +1 Contract Credit.');
    } catch (err) {
      setChestNote(err instanceof Error ? err.message : 'Couldn’t open Daily Chest right now.');
    } finally {
      setChestBusy(false);
    }
  }

  const save = (next: GauntletRun) => {
    storage.set(runKey, JSON.stringify(next));
    setRun(next);
    setCell(undefined);
    setArmed(undefined);
    setError('');
    if ((next.phase === 'won' || next.phase === 'lost') && next.total > best) {
      storage.set(bestKey, String(next.total));
      setBest(next.total);
    }
  };
  const attempt = (move: () => void) => {
    try { move(); } catch (value) { setError(value instanceof Error ? value.message : 'That didn’t work. Try again.'); }
  };
  const begin = () => { setStrike(undefined); setChestNote(''); save(startGauntlet(randomUUID())); };
  const pick = (id: InstrumentId) => attempt(() => { if (run) { setStrike(undefined); save(chooseInstrument(run, id)); playCue('reward_comp'); } });
  const fire = (jar: number) => attempt(() => {
    const weather = run?.hand[jar];
    if (!run || !weather) return;
    const result = fireGauntletJar(run, jar, wind);
    const lost = result.events.some(event => event.kind === 'resolution' && event.result.outcome === 'shattered');
    playCue('jar_uncork');
    sound(stormCues(result.events), 0, 230);
    haptic(lost ? 'warning' : 'strike');
    setStrike({ id: `gauntlet:${run.seed}:${run.shots}`, atMs: Date.now(), weather, events: result.events, echoed: result.echoed });
    if (result.run.phase !== 'play') setLanded(result.landed);
    save(result.run);
  });
  const bank = (bed: number) => attempt(() => {
    if (!run) return;
    const next = bankPlant(run, bed);
    sound(['harvest_coins']);
    haptic('success');
    setStrike(undefined);
    save(next);
  });

  const view = landed ?? run;
  const board = view?.board;
  const occupants = useMemo(() => view ? occupantsFromBoard(view.board, view.species) : [], [board, view?.species]);
  const odds = useMemo(() => armed && run?.phase === 'play' ? gauntletOdds(run, armed, wind) : undefined, [armed, run, wind]);
  const feedback = useMemo(() => strike && strikeFeedback(strike.events, strike.id, true), [strike]);
  const strikes = useMemo(() => strike && [{ atMs: strike.atMs, weather: strike.weather, events: strike.events }], [strike]);
  const back = () => router.canGoBack() ? router.back() : router.replace('/');

  const rewardBanner = <Surface tone="raised" style={styles.chestCard}>
    <View style={styles.row}>
      <Label style={styles.gold}>Daily First-Clear Chest</Label>
      <Badge label={chestClaimed ? 'Claimed Today' : 'Ready'} tone={chestClaimed ? 'emerald' : 'gold'} />
    </View>
    <Body muted style={styles.small}>
      Clear all 3 Antes once per UTC day for <CurrencyGlyph kind="suncoins" /> 150 + 1× Speed-Grow Fertilizer + 1 Daily Contract credit. Never earns #0001 discoveries.
    </Body>
  </Surface>;

  if (!run || !view) return <Screen compact gutter={space.md} onBack={back}>
    <Title>The Gauntlet</Title>
    {rewardBanner}
    <Body>Three Antes. Four plants, all 1 kg. Six jars to hit each target.</Body>
    <Body muted>Hold a jar to strike. Bank a plant before it shatters. Draft a Brass Instrument before each Ante to bend the storm rules.</Body>
    <Button label="Start a Gauntlet Run" icon="jar" onPress={begin} />
    <View style={{ height: navigationBottomInset(bottom) }} />
  </Screen>;

  const playing = view.phase === 'play';
  const boss = currentBoss(view);
  const canvasWidth = Math.min(520, Math.floor(width - space.md * 2));
  const selected = playing && !landed ? view.board.pieces.filter(isFlora).find(piece => pieceCell(piece) === cell) : undefined;
  const spent = (id: InstrumentId) => playing && ((id === 'storm_capacitor' && view.capacitorSpent) || (id === 'echo_coil' && view.echoSpent));
  const carried = view.instruments.length > 0 && <View style={styles.carried}>
    <Label>Carried Brass Instruments</Label>
    {view.instruments.map(id => <Surface key={id} style={[styles.carriedRow, spent(id) && styles.spent]}>
      <InstrumentEmblem id={id} />
      <View style={styles.instrumentCopy}>
        <Label style={styles.gold}>{instruments[id].name}</Label>
        <Body style={styles.small}>{spent(id) ? 'Used this Ante.' : instruments[id].rule}</Body>
      </View>
    </Surface>)}
  </View>;

  return <Screen compact gutter={space.md} scrollFade onBack={back}>
    <View style={styles.row}>
      <Title style={styles.title}>The Gauntlet</Title>
      {best > 0 && <Badge label={`Best ✦ ${amount(best)}`} tone="brass" />}
    </View>
    {playing && <>
      <Surface style={styles.card}>
        <View style={styles.row}>
          <Label>Ante {view.ante + 1} of {GAUNTLET.antes}</Label>
          <Body muted style={styles.small}>{view.jarsLeft === 1 ? 'Last jar' : `${view.jarsLeft} jars left`}</Body>
        </View>
        <View accessible accessibilityLabel={`Banked ${amount(view.score)} of ${amount(target(view))}`}>
          <Body style={styles.score}><Points value={view.score} /> / {amount(target(view))}</Body>
          <View style={styles.track}><View style={[styles.fill, { width: `${Math.min(100, view.score / target(view) * 100)}%` }]} /></View>
        </View>
        {boss && <Body style={styles.boss}>{bosses[boss].name}. {bosses[boss].rule}</Body>}
      </Surface>
      <ConservatoryCanvas boardSize="2x2" width={canvasWidth} height={Math.floor(Math.max(190, Math.min(height * 0.36, canvasWidth)))}
        occupants={occupants} weather={armed ?? strike?.weather} wind={wind} threat={armed && { weather: armed, wind }}
        pops={odds ? oddsPops(odds) : feedback?.pops} arc={feedback?.arc} strikeEvents={strikes} selectedCell={selected ? cell : undefined}
        onCellPress={setCell} reducedMotion={reducedMotion} />
      {!landed && <>
        {selected ? <Button label={<>Bank {displayName(view.species[selected.plant.id] ?? 'flora')} for <Points value={bankValue(view, selected.plant)} /></>}
          icon="check" cue={false} onPress={() => bank(pieceCell(selected))} /> :
          <Body muted style={styles.center}>{strike?.echoed ? 'Echo Coil caught the jar. It’s back in your hand.' : 'Tap a plant to bank it.'}</Body>}
        <JarRack title="Your jars" aside={<Body muted style={styles.small}>{view.deck.length} in the deck</Body>} jars={view.hand} wind={wind}
          onWind={setWind} disabled={false} reducedMotion={reducedMotion}
          describe={weather => oddsSummary(gauntletOdds(view, weather, wind), bedName)} onArm={setArmed} onRelease={fire} />
      </>}
    </>}
    {error !== '' && <Notice tone="danger">{error}</Notice>}
    {view.phase === 'choose' && <>
      <Label>{view.ante === 0 ? 'Draft your first Brass Instrument' : `Ante ${view.ante} cleared! Draft another.`}</Label>
      <Body muted>Ante {view.ante + 1} target: <Points value={target(view)} /></Body>
      {boss && <Body style={styles.boss}>{bosses[boss].name}. {bosses[boss].rule}</Body>}
      {view.offers.map(id => <InstrumentCard key={id} id={id} onPress={() => pick(id)} />)}
    </>}
    {(view.phase === 'won' || view.phase === 'lost') && <Surface tone={view.phase === 'won' ? 'raised' : 'risk'} style={styles.card}>
      <Title accessibilityLiveRegion="assertive">{view.phase === 'won' ? 'Gauntlet Cleared!' : 'Run Over'}</Title>
      {view.phase === 'lost' && <Body>Ante {view.ante + 1} needed <Points value={target(view)} />. You banked <Points value={view.score} />.</Body>}
      <Body style={styles.score}>Run total <Points value={view.total} /></Body>
      {view.phase === 'won' && !chestClaimed && claimedSeed.current !== run.seed && (
        <Button icon="gift" label={chestBusy ? 'Opening Chest…' : 'Open Daily Clear Chest (+150 ☀ + Speed-Grow)'}
          disabled={chestBusy} onPress={() => void claimDailyChest()} />
      )}
      {chestNote ? <Notice>{chestNote}</Notice> : null}
      {view.phase === 'won' && !wingUp && <Body muted style={styles.small}>{wings.brass_skylight.name} unlocked! Equip it in your Personal Museum → Wings.</Body>}
      {view.total > 0 && view.total === best && <Badge label="New Personal Best" tone="gold" />}
      {view.phase === 'won' && <PeakShareButton label="Share Gauntlet clear"
        peak={{ kind: 'gauntlet', score: view.total, instruments: view.instruments.map(id => instruments[id].name) }} />}
      <Button label="Run it again" icon="replay" variant={view.phase === 'won' && !chestClaimed ? 'secondary' : 'primary'} onPress={begin} />
    </Surface>}
    {carried}
    {rewardBanner}
    <View style={{ height: navigationBottomInset(bottom) + 12 }} />
  </Screen>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  title: { flexShrink: 1, fontSize: 32 },
  small: { fontSize: 14, lineHeight: 19 },
  center: { minHeight: 40, textAlign: 'center', textAlignVertical: 'center' },
  card: { padding: space.sm, gap: space.xs, borderRadius: 8 },
  chestCard: { padding: space.sm, gap: 6, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  instrumentCard: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.sm,
    borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass,
  },
  carriedRow: {
    flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: 8,
    borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  emblemBox: { width: emblemSize, height: emblemSize, flexShrink: 0 },
  emblemCanvas: { width: emblemSize, height: emblemSize },
  instrumentCopy: { flex: 1, minWidth: 0, gap: 2 },
  gold: { color: colors.gold },
  score: { fontSize: 22, color: colors.copper },
  track: { height: 6, backgroundColor: colors.deep, overflow: 'hidden', borderRadius: 3 },
  fill: { height: 6, backgroundColor: colors.gold },
  boss: { color: colors.crimson, fontSize: 14 },
  carried: { gap: space.xs },
  spent: { opacity: 0.5 },
});
