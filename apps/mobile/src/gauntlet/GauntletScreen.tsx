import { isFlora, pieceCell, type StormEvent, type StrikeWeather, type Wind } from '@bloomshock/engine';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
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
import { useGarden } from '../game/native-store';
import { practiceCosmetics } from '../net/cosmetics';
import { haptic } from '../platform/haptics';
import { storage } from '../platform/native-storage';
import { ConservatoryCanvas } from '../renderer/ConservatoryCanvas';
import { displayName } from '../renderer/species';
import { PeakShareButton } from '../share/PeakShareButton';
import { colors, space } from '../theme';
import { Body, Button, CurrencyGlyph, Label, Notice, Screen, Surface, Title } from '../ui';
import {
  bankPlant, bankValue, bosses, chooseInstrument, currentBoss, fireGauntletJar, GAUNTLET, gauntletOdds, instruments, restoreGauntlet,
  startGauntlet, target, type GauntletRun, type InstrumentId,
} from './engine';

const landMs = 1_700;
const feedbackMs = 2_600;
const bedName = (cell: number) => `Bed ${cell + 1}`;

function savedBest(key: string) {
  const best = Number(storage.getString(key));
  return Number.isSafeInteger(best) && best > 0 ? best : 0;
}

function Points({ value }: { readonly value: number }) {
  return <><CurrencyGlyph kind="appraisal" /> {amount(value)}</>;
}

function InstrumentCard({ id, onPress }: { readonly id: InstrumentId; readonly onPress: () => void }) {
  const { name, rule } = instruments[id];
  return <Pressable accessibilityRole="button" accessibilityLabel={`${name}. ${rule}`} accessibilityHint="Takes this instrument" onPress={onPress}>
    <Surface tone="raised" style={styles.card}>
      <Label style={styles.gold}>{name}</Label>
      <Body>{rule}</Body>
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
  const reducedMotion = useReducedMotion();
  const sound = useScreenAudio();
  const runKey = `gauntlet.run.v1:${account}`;
  const bestKey = `gauntlet.best.v1:${account}`;
  const [run, setRun] = useState(() => restoreGauntlet(storage.getString(runKey)));
  const [best, setBest] = useState(() => savedBest(bestKey));
  // Holds the last board on screen while a storm that ended the Ante lands.
  const [landed, setLanded] = useState<GauntletRun>();
  const [strike, setStrike] = useState<{ id: string; atMs: number; weather: StrikeWeather; events: readonly StormEvent[]; echoed: boolean }>();
  const [armed, setArmed] = useState<StrikeWeather>();
  const [wind, setWind] = useState<Wind>('N');
  const [cell, setCell] = useState<number>();
  const [error, setError] = useState('');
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
  useEffect(() => { if (won) recordWingMilestone(account, { gauntletCleared: true }); }, [account, won]);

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
  const begin = () => { setStrike(undefined); save(startGauntlet(randomUUID())); };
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
  const promise = <Body muted style={styles.small}>Just for the run. The Gauntlet never pays <CurrencyGlyph kind="suncoins" /> or earns #0001 discoveries.</Body>;

  if (!run || !view) return <Screen compact gutter={space.md} onBack={back}>
    <Title>The Gauntlet</Title>
    <Body>Three Antes. Four plants, all exactly 1 kg. Six jars to hit each target.</Body>
    <Body>Hold a jar to strike. Bank a plant before it breaks. Take a Brass Instrument before each Ante and let it bend the rules.</Body>
    <Button label="Start a run" icon="jar" onPress={begin} />
    {promise}
  </Screen>;

  const playing = view.phase === 'play';
  const boss = currentBoss(view);
  const canvasWidth = Math.min(520, Math.floor(width - space.md * 2));
  const selected = playing && !landed ? view.board.pieces.filter(isFlora).find(piece => pieceCell(piece) === cell) : undefined;
  const spent = (id: InstrumentId) => playing && ((id === 'storm_capacitor' && view.capacitorSpent) || (id === 'echo_coil' && view.echoSpent));
  const carried = view.instruments.length > 0 && <View style={styles.carried}>
    {view.instruments.map(id => <Body key={id} style={[styles.small, spent(id) && styles.spent]}>
      <Label style={styles.gold}>{instruments[id].name}</Label>{spent(id) ? ' Used this Ante.' : ` ${instruments[id].rule}`}
    </Body>)}
  </View>;
  return <Screen compact gutter={space.md} scrollFade onBack={back}>
    <View style={styles.row}>
      <Title style={styles.title}>The Gauntlet</Title>
      {best > 0 && <Body muted style={styles.small}>Best <Points value={best} /></Body>}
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
      <Label>{view.ante === 0 ? 'Pick your first instrument' : `Ante ${view.ante} cleared. Pick another.`}</Label>
      <Body muted>Ante {view.ante + 1} target: <Points value={target(view)} /></Body>
      {boss && <Body style={styles.boss}>{bosses[boss].name}. {bosses[boss].rule}</Body>}
      {view.offers.map(id => <InstrumentCard key={id} id={id} onPress={() => pick(id)} />)}
    </>}
    {(view.phase === 'won' || view.phase === 'lost') && <Surface tone={view.phase === 'won' ? 'raised' : 'risk'} style={styles.card}>
      <Title accessibilityLiveRegion="assertive">{view.phase === 'won' ? 'Gauntlet cleared' : 'Run over'}</Title>
      {view.phase === 'lost' && <Body>Ante {view.ante + 1} needed <Points value={target(view)} />. You banked <Points value={view.score} />.</Body>}
      <Body style={styles.score}>Run total <Points value={view.total} /></Body>
      {view.phase === 'won' && !wingUp && <Body>{wings.brass_skylight.name} unlocked. Put it up from Wings in your Conservatory.</Body>}
      {view.total > 0 && view.total === best && <Label style={styles.gold}>Your best run</Label>}
      {view.phase === 'won' && <PeakShareButton label="Share Gauntlet clear"
        peak={{ kind: 'gauntlet', score: view.total, instruments: view.instruments.map(id => instruments[id].name) }} />}
      <Button label="Run it again" icon="replay" onPress={begin} />
    </Surface>}
    {carried}
    {promise}
  </Screen>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  title: { flexShrink: 1, fontSize: 34 },
  small: { fontSize: 15 },
  center: { minHeight: 44, textAlign: 'center', textAlignVertical: 'center' },
  card: { padding: space.sm, gap: space.xs },
  gold: { color: colors.gold },
  score: { fontSize: 22, color: colors.copper },
  track: { height: 6, backgroundColor: colors.deep, overflow: 'hidden' },
  fill: { height: 6, backgroundColor: colors.gold },
  boss: { color: colors.crimson },
  carried: { gap: space.xs },
  spent: { opacity: 0.5 },
});
