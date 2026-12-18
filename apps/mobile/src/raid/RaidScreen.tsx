import { Circle, Group, LinearGradient, Path, Rect, vec } from '@shopify/react-native-skia';
import { randomUUID } from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { RAID, raidAttackerView, type RaidState } from '@bloomshock/engine';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Share, StyleSheet, TextInput, View, useWindowDimensions } from 'react-native';
import { PeakShareButton } from '../share/PeakShareButton';
import { raidCutCues } from '../audio/events';
import { playCue } from '../audio/manager';
import { useAudioFocus, useLiveSiren, useScreenAudio } from '../audio/useAudio';
import { api, gardenStore, serverClock, useGarden } from '../game/native-store';
import { randomBotanicalHandle } from '../game/meta-client';
import { ApiError, record, type ApiPath } from '../net/api';
import { haptic } from '../platform/haptics';
import { useReducedMotion } from '../conservatory/preferences';
import { storage } from '../platform/native-storage';
import { colors, fonts, space } from '../theme';
import { Body, Button, Countdown, Badge, Currency, CurrencyGlyph, formatCountdown, Label, Notice, NpcBadge, NpcName, Panel, Screen, Sheet, Surface, Title } from '../ui';
import { emitRewardBurst } from '../ui/RewardBurst';
import { actPracticeRaid, inboundStatus, practiceRaidId, raidDurationMs, startPracticeRaid, type RaidReveal } from './controller';
import { DefenderReplay } from './DefenderReplay';
import { cutServerRaid, decodeInbox, decodeRaid, decodeReplay, decodeTargets, refreshRaid, type RaidInbox, type RaidTargets, type RaidView, type Revenge } from './service';
import { useRewardedAd } from '../ads/useRewardedAd';
import { recordPicture, specimenPicture } from '../renderer/artwork';
import { drawVine } from '../renderer/vine-art';
import { speciesArtId } from '../renderer/SpecimenImage';
import { WEB_BASE_URL } from '../links/web-url';
import { displayName } from '../renderer/species';
import { speciesRarity } from '../social/trophies';
import { isReportableHandle, PlayerSafetySheet, SafetyIconButton } from '../social/PlayerSafetySheet';
import { ArtworkSnapshot } from '../shop/StoreArtwork';
import { RaidVines } from './Vines';

const explain = (failure: unknown) => failure instanceof Error ? failure.message : 'That didn’t work. Try again.';
const raidKey = (action: string, id: string) => action + ':' + id;

function useRaidClock(offline: boolean) {
  const read = offline ? Date.now : () => serverClock.now();
  const [now, setNow] = useState(read);
  useEffect(() => {
    const tick = () => setNow(offline ? Date.now() : serverClock.now());
    tick();
    const timer = setInterval(tick, 200);
    return () => clearInterval(timer);
  }, [offline]);
  return now;
}

const tells = [
  { kind: 'real', label: 'Steady glow', note: 'Real vine' },
  { kind: 'decoy', label: 'Flicker', note: 'Decoy' },
  { kind: 'trap', label: 'Tremor', note: 'Trap' },
] as const;
const tellArt = Object.fromEntries(tells.map(({ kind }) => [kind, () => recordPicture(100, 100, canvas => {
  drawVine(canvas, 100, 0, kind, 'cell');
  drawVine(canvas, 100, 0, kind, 'plant');
  drawVine(canvas, 100, 0, kind, 'tell');
})]));
const cutLabels = { real: 'Clean cut', decoy: 'Decoy', trap: 'Trap' };
const raidStatusLabels: Record<RaidView['status'], string> = {
  LOCKED: 'Starting soon', COMMITTED: 'On now', CANCELLED: 'Called off', RESOLVED: 'Over',
};
const cancelReasons: Record<string, string> = {
  harvest: 'Raid called off. The plant was harvested.',
  shatter: 'Raid called off. The plant shattered.',
  preserve: 'Raid called off. The plant was preserved.',
  graft: 'Raid called off. The plant was grafted.',
  shield: 'Raid called off. A shield blocked it.',
};
const npcPrefix = /^\[NPC\]\s*/i;

const gateArch = 'M28 112V62Q28 28 110 10Q192 28 192 62V112Z';
const gateVine = 'M30 113Q67 93 51 70Q40 48 77 35Q99 27 103 15';
const gateLeaves = 'M47 99Q43 80 29 79Q27 96 47 99Z M54 82Q73 74 80 61Q61 59 54 82Z M53 63Q48 48 36 45Q33 61 53 63Z M68 40Q90 45 100 33Q83 29 68 40Z';
const gateDrawing = <>
  <Rect x={0} y={0} width={220} height={128}>
    <LinearGradient start={vec(110, 0)} end={vec(110, 128)} colors={[colors.slate, colors.deep, colors.obsidian]} />
  </Rect>
  <Circle cx={110} cy={46} r={16} color={colors.gold} opacity={0.22} />
  <Circle cx={110} cy={46} r={11} color={colors.gold} opacity={0.5} />
  <Path path={gateArch} color={colors.panel} opacity={0.65} />
  <Path path={gateArch} color={colors.brass} style="stroke" strokeWidth={1.6} />
  <Path path="M36 112V63Q36 33 110 17Q184 33 184 63V112 M18 112H202 M12 119H208 M110 18V112 M70 31V112 M150 31V112 M36 62H184 M36 91H184"
    color={colors.copper} opacity={0.7} style="stroke" strokeWidth={1} />
  {[false, true].map(mirror => <Group key={String(mirror)}
    transform={mirror ? [{ translateX: 220 }, { scaleX: -1 }] : []}>
    <Path path={gateVine} color={colors.emerald} style="stroke" strokeWidth={2.2} />
    <Path path={gateLeaves} color={colors.raised} />
    <Path path={gateLeaves} color={colors.emerald} style="stroke" strokeWidth={0.8} />
  </Group>)}
</>;

function RaidGate() {
  const { width: windowWidth, height } = useWindowDimensions();
  const width = Math.min(340, windowWidth - 64, height * 0.45);
  return <ArtworkSnapshot name="raid-gate" width={width} height={width * 128 / 220}
    sourceWidth={220} sourceHeight={128} artwork={gateDrawing} />;
}

function RaidTargetArtwork({ artId }: { artId: string }) {
  const record = useCallback(() => specimenPicture({ artId, reactions: [] }, 64), [artId]);
  return <ArtworkSnapshot name={`raid-target-${artId}`} width={64} height={64}
    sourceWidth={64} sourceHeight={64} record={record} />;
}

function PracticeCard({ onPress, start = false, again = false }: { onPress: () => void; start?: boolean; again?: boolean }) {
  return <Surface tone="raised" style={styles.hero}>
    <RaidGate />
    <Label>Risk-free practice</Label>
    <NpcName name="Baroness Mara" style={styles.name} />
    <View style={styles.tellRow}>{tells.map(tell => <View key={tell.kind} style={styles.tell}>
      <ArtworkSnapshot name={`raid-tell-${tell.kind}`} width={64} height={64}
        sourceWidth={100} sourceHeight={100} record={tellArt[tell.kind]!} />
      <Body style={styles.tellName}>{tell.label}</Body>
      <Body muted style={styles.tellName}>{tell.note}</Body>
    </View>)}</View>
    <Body muted>Cut up to {RAID.maxCuts} vines ({RAID.cutPercents.join('% → ')}%). Vines can bluff — tap Run now before hitting a trap to keep your haul.</Body>
    <Button label={start ? again ? 'Practice again' : 'Start practice' : 'Practice raid on Mara'} onPress={onPress} />
  </Surface>;
}

function PracticeRaid() {
  const router = useRouter();
  const now = useRaidClock(true);
  const sound = useScreenAudio();
  const [practice, setPractice] = useState<RaidState>();
  const [reveals, setReveals] = useState<Partial<Record<number, RaidReveal['revealed']>>>({});
  const raid = practice?.raids[practiceRaidId];
  const game = raid ? raidAttackerView(raid) : undefined;
  useEffect(() => {
    if (!practice || !game || now < game.startAt + raidDurationMs) return;
    const next = actPracticeRaid(practice, now, 'tick').state;
    setPractice(next);
    const result = next.raids[practiceRaidId];
    if (result?.status === 'RESOLVED' && result.immediate > 0 && now - game.startAt - raidDurationMs < 1500) {
      sound(['harvest_coins']);
    }
  }, [game, now, practice, sound]);
  const act = (action: 'run' | number) => {
    if (!practice) return;
    const next = actPracticeRaid(practice, Date.now(), action);
    setPractice(next.state);
    const result = next.state.raids[practiceRaidId];
    const sounds = next.cut ? raidCutCues(next.cut.revealed) : [];
    if (next.cut) {
      haptic(next.cut.revealed === 'trap' ? 'warning' : 'strike');
      setReveals({ ...reveals, [next.cut.slot]: next.cut.revealed });
    }
    if (action === 'run' && result?.status === 'RESOLVED' && practice.raids[practiceRaidId]?.status === 'COMMITTED') sounds.push('raid_flee');
    if (result?.status === 'RESOLVED' && result.immediate > 0) sounds.push('harvest_coins');
    sound(sounds);
  };
  return <Screen compact gutter={16} onBack={() => router.canGoBack() ? router.back() : router.replace('/raid/targets')}>
    <Title>Raid practice</Title>
    {game && <NpcName name="Baroness Mara" />}
    {game && <RaidVines game={game} now={now} reveals={reveals} reserve={raid?.baseReserve}
      onCut={act} onRun={() => act('run')} />}
    {raid?.status === 'RESOLVED' && <>
      <Notice>{raid.replay?.trapped ? 'Trap sprung. Haul lost.' : 'Practice over.'}</Notice>
      {raid.replay && <DefenderReplay replay={raid.replay} />}
    </>}
    {!game && <PracticeCard start again={!!raid} onPress={() => {
      setReveals({});
      setPractice(startPracticeRaid(Date.now(), Math.random));
    }} />}
    <Button label="Raid targets" variant="quiet" onPress={() => router.replace('/raid/targets')} />
  </Screen>;
}

export default function RaidScreen() {
  const { id, settled } = useLocalSearchParams<{ id: string; settled?: string }>();
  if (id === 'practice') return <PracticeRaid />;
  return <ServerRaid id={typeof id === 'string' ? id : 'targets'} settled={settled === '1'} />;
}

function ServerRaid({ id, settled }: { id: string; settled: boolean }) {
  const router = useRouter();
  const state = useGarden(value => value);
  const offline = state.mode !== 'server';
  const reduced = useReducedMotion();
  const audible = useAudioFocus();
  const sound = useScreenAudio();
  const shieldAd = useRewardedAd('post_raid_shield');
  const now = useRaidClock(offline);
  const [inbox, setInbox] = useState<RaidInbox>();
  const [targets, setTargets] = useState<RaidTargets>();
  const [reply, setReply] = useState<RaidView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pactHandle, setPactHandle] = useState('');
  const [breakTarget, setBreakTarget] = useState<string>();
  const [pactTarget, setPactTarget] = useState<string>();
  const [ownHandle, setOwnHandle] = useState(() => randomBotanicalHandle());
  const [rulesOpen, setRulesOpen] = useState(false);
  const [safetyHandle, setSafetyHandle] = useState<string | null>(null);
  const op = useRef(false);
  const revision = useRef(0);
  const timeoutHandled = useRef('');
  const keys = useRef(new Map<string, string>());
  const targetList = id === 'targets';
  const defender = inbox?.inbound.find(item => item.id === id);
  const current = reply?.id === id ? reply : undefined;
  const raid = current ?? defender ?? inbox?.outbound.find(item => item.id === id) ?? inbox?.npcRaids.find(item => item.id === id);
  const defense = !!defender;
  const game = raid?.game;
  const commitAt = raid?.commitAtMs ?? defender?.commitAtMs;
  const countdown = commitAt === undefined ? undefined : inboundStatus(commitAt, now);
  const locked = raid?.status === 'LOCKED' && (countdown?.remainingMs ?? 0) > 0;
  const committed = raid?.status === 'COMMITTED' || (raid?.status === 'LOCKED' && !locked);
  const revenge = inbox?.revenge ?? [];
  const pactKey = state.server ? 'raid.pact.target.' + state.server.accountId : undefined;
  const [trapBed, setTrapBed] = useState<string>();
  const defenseBeds = state.server?.snapshot.garden.beds ?? [];

  useEffect(() => { setPactTarget(pactKey ? storage.getString(pactKey) : undefined); }, [pactKey]);
  useLiveSiren(id, audible && defense && locked && Boolean(countdown?.siren) && !reduced);
  useEffect(() => { if (defense && countdown?.siren) haptic('warning'); }, [defense, countdown?.siren, reduced]);
  const observed = useRef<{ id: string; audible: boolean; status: RaidView['status'] | undefined }>(undefined);
  const reason = raid?.reason;
  useEffect(() => {
    const previous = observed.current;
    observed.current = { id, audible, status: raid?.status };
    if (!audible || previous?.id !== id || !previous.audible || !previous.status) return;
    if (raid?.status === 'CANCELLED' && previous.status !== 'CANCELLED' && reason === 'shatter') playCue('raid_shatter');
  }, [id, audible, raid?.status, reason]);

  useEffect(() => {
    setReply(undefined);
    setMessage('');
  }, [id]);

  useEffect(() => {
    if (offline) return;
    const abort = new AbortController();
    const load = () => {
      if (op.current) return;
      const polledAt = revision.current;
      void api.request('/v1/raid/inbound', decodeInbox, { signal: abort.signal }).then(next => {
        if (polledAt !== revision.current || abort.signal.aborted) return;
        setInbox(next);
        if (!op.current) setReply(previous => previous && refreshRaid(previous, next));
      }).catch(failure => { if (!abort.signal.aborted) setError(explain(failure)); });
    };
    load();
    if (targetList) void api.request('/v1/raid/targets', decodeTargets, { signal: abort.signal })
      .then(setTargets).catch(failure => { if (!abort.signal.aborted) setError(explain(failure)); });
    const timer = setInterval(load, targetList ? 8_000 : 1_500);
    return () => { abort.abort(); clearInterval(timer); };
  }, [offline, targetList]);

  const perform = async (action: () => Promise<void>) => {
    if (op.current) return;
    revision.current++;
    op.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try { await action(); }
    catch (failure) { setError(explain(failure)); }
    finally { op.current = false; setBusy(false); }
  };

  const alter = (action: 'commit' | 'resolve' | 'shield' | 'cut', slot?: number, run = false) => perform(async () => {
    if (action === 'cut') {
      if (!raid || slot === undefined) return;
      const result = await cutServerRaid(api, raid, slot);
      setReply(result);
      if (!result || raid.game?.cuts.includes(slot)) return;
      if (result.lastCut || result.game?.cuts.includes(slot) || result.replay?.cuts.includes(slot)) {
        const cut = result.lastCut?.revealed ?? result.reveals?.[slot];
        if (result.game?.cuts.includes(slot)) haptic('strike');
        const cues = raidCutCues(cut);
        if (result.status === 'RESOLVED' && (result.immediate ?? result.amount ?? 0) > 0) cues.push('harvest_coins');
        sound(cues);
      }
      return;
    }
    const result = await api.request(('/v1/raid/' + action) as ApiPath, decodeRaid, {
      method: 'POST', body: { raidId: id },
    });
    setReply(result);
    if (action === 'shield' && result.status === 'CANCELLED' && result.reason === 'shield') sound(['shield_up']);
    if (action === 'resolve' && raid?.status === 'COMMITTED' && result.status === 'RESOLVED') {
      const loot = (result.immediate ?? result.amount ?? 0);
      if (loot > 0) emitRewardBurst({ kind: 'suncoins', amount: loot, label: 'Raid Haul', sound: false });
      if (run) sound(loot > 0 ? ['raid_flee', 'harvest_coins'] : ['raid_flee']);
      else if (loot > 0) sound(['harvest_coins']);
    }
  });

  useEffect(() => {
    if (!game || offline || now < game.startAt + raidDurationMs || busy || timeoutHandled.current === id) return;
    timeoutHandled.current = id;
    void alter('resolve');
    // Timeout is submitted once for the current raid. The server also settles it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [game, now, busy, offline, id]);

  const queue = (plantId?: string, receiptId?: string, breakPact = false) => perform(async () => {
    const route = breakPact ? 'pact' : receiptId ? 'revenge' : 'lock';
    const keyId = raidKey(route, receiptId ?? plantId ?? 'random');
    const key = keys.current.get(keyId) ?? randomUUID();
    keys.current.set(keyId, key);
    try {
      const next = await api.request(('/v1/raid/' + route) as ApiPath, decodeRaid, {
        method: 'POST', idempotencyKey: key,
        body: { ...(plantId ? { plantId } : {}), ...(receiptId ? { receiptId } : {}), ...(breakPact ? { action: 'break' } : {}) },
      });
      keys.current.delete(keyId);
      setBreakTarget(undefined);
      if (breakPact && pactKey) {
        storage.delete(pactKey);
        setPactTarget(undefined);
      }
      setReply(next);
      router.push({ pathname: '/raid/[id]', params: { id: next.id } });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status < 500) keys.current.delete(keyId);
      if (plantId && !breakPact && failure instanceof ApiError && /pact/i.test(failure.message)) setBreakTarget(plantId);
      throw failure;
    }
  });

  const shareSos = (raidId?: string) => perform(async () => {
    const keyId = raidKey('sos', raidId ?? 'guard');
    const key = keys.current.get(keyId) ?? randomUUID();
    keys.current.set(keyId, key);
    const link = await api.request('/v1/raid/sos/token', record, { method: 'POST', idempotencyKey: key,
      body: raidId ? { raidId } : {} });
    if (typeof link?.token !== 'string') throw new Error('Couldn’t make the link. Try again.');
    await Share.share({ message: WEB_BASE_URL + '/s/' + link.token });
  });

  const playerHandle = state.server?.profile.handle;

  const recovery = (item: Revenge) => <View key={item.receiptId} style={styles.revenge}>
    <View style={styles.heroRow}>
      <Body style={styles.fill}>{item.handle ?? 'Rival'}{item.assist ? ' · A friend helped' : ''}</Body>
      {isReportableHandle(item.handle, playerHandle) &&
        <SafetyIconButton handle={item.handle} onPress={setSafetyHandle} />}
    </View>
    <Body muted>{item.beaconPlantId ? 'They have a plant you can raid.' : 'Nothing to raid yet. Check back soon.'}</Body>
    <Countdown endsAtMs={item.beaconPlantId ? item.hardExpiresAtMs : item.expiresAtMs} nowMs={now} label="Time left for revenge" />
    <Button label="Get revenge" variant="secondary" disabled={!item.beaconPlantId || busy}
      onPress={() => { if (item.beaconPlantId) void queue(item.beaconPlantId, item.receiptId); }} />
  </View>;

  const shieldReason = !inbox?.shields ? 'You’re out of shields.' : undefined;
  const sosReason = raid?.extended ? 'A friend already bought you extra time.' : undefined;
  const replay = decodeReplay(raid?.replay);
  const cutOutcomes = replay?.cutOutcomes ?? raid?.cutOutcomes ?? [];
  const raidWinnings = raid?.immediate ?? raid?.amount ?? 0;
  const raidVictory = raid?.status === 'RESOLVED' && !defense && raidWinnings > 0;
  const rivalName = raid?.handle ?? raid?.rival ?? 'Raid';
  const npc = !!raid && (npcPrefix.test(rivalName) || inbox?.npcRaids.some(item => item.id === raid.id));
  const inbound = !settled && !targetList && countdown?.siren && defense;
  const cleanCuts = cutOutcomes.length ? cutOutcomes.filter(cut => cut === 'real').length : undefined;
  const title = settled ? (raidVictory ? 'Raid victory' : 'Raid over') : targetList ? 'Raid targets'
    : inbound ? 'RAID INBOUND' : rivalName.replace(npcPrefix, '');
  return <Screen compact gutter={16} onBack={() => router.canGoBack() ? router.back() : router.replace(targetList ? '/' : '/raid/targets')}>
    {targetList ? <>
      <View style={styles.heroRow}>
        <Title style={styles.fill}>{title}</Title>
        <Button compact variant="quiet" label="ⓘ Rules" onPress={() => setRulesOpen(true)} />
      </View>
      {inbox && <View style={styles.badges}>
        <Badge label={`⚡ ${inbox.charges}/${RAID.rewardedRaidsPerDay} Raids`} tone="gold" />
        <Badge label={`🛡 ${inbox.shields} Shields`} tone="emerald" />
      </View>}
    </> : <>
      <Label>{defense ? 'Your garden' : 'Your raid'}</Label>
      <View style={styles.heroRow}>
        <Title style={[styles.fill, inbound ? styles.red : undefined]}>
          {title}{inbound && commitAt !== undefined && <Body style={styles.sirenTimer}> {formatCountdown(commitAt, now)}</Body>}
        </Title>
        {npc ? <NpcBadge /> : isReportableHandle(raid?.handle, playerHandle) ? (
          <SafetyIconButton handle={raid.handle} onPress={setSafetyHandle} />
        ) : null}
      </View>
    </>}
    {error ? <Notice tone="danger">{error}</Notice> : null}
    {message ? <Notice>{message}</Notice> : null}
    {(offline || state.connection !== 'online') && targetList ? <>
      <Body>Go online to raid other players.</Body>
      <PracticeCard onPress={() => router.push('/raid/practice')} />
    </> : targetList ? <>
      <PracticeCard onPress={() => router.push('/raid/practice')} />
      {!playerHandle && <Panel heading="Claim your handle to Raid">
        <View style={styles.heroRow}>
          <TextInput placeholder="Botanist handle" placeholderTextColor={colors.muted} accessibilityLabel="Player handle"
            autoCapitalize="none" value={ownHandle} onChangeText={setOwnHandle} style={[styles.input, styles.fill]} />
          <Button compact variant="quiet" label="Reroll" onPress={() => setOwnHandle(randomBotanicalHandle())} />
        </View>
        <Button label="Save Handle & Unlock Raids" disabled={!ownHandle.trim() || busy} onPress={() => void perform(async () => {
          await api.request('/v1/profile/handle', record, { method: 'POST', body: { handle: ownHandle.trim() } });
          await gardenStore.getState().sync();
        })} />
      </Panel>}
      {revenge.length > 0 && <Surface tone="raised" style={[styles.hero, { borderColor: colors.crimson, borderWidth: 1.5 }]}>
        <Label style={styles.red}>Revenge Ready ({revenge.length})</Label>
        {revenge.map(recovery)}
      </Surface>}
      {targets?.weeklyNemesis?.handle && <Surface tone="raised" style={[styles.hero, { borderColor: colors.gold, borderWidth: 1 }]}>
        <View style={styles.heroRow}>
          <Label style={{ color: colors.gold, flex: 1 }}>Weekly Nemesis Spotlight</Label>
          <Badge label="Day-1 Rival" tone="gold" />
        </View>
        {npcPrefix.test(targets.weeklyNemesis.handle) ? <NpcName name={targets.weeklyNemesis.handle} style={styles.name} />
          : <View style={styles.heroRow}>
              <Body style={[styles.name, styles.fill]}>{targets.weeklyNemesis.handle}</Body>
              {isReportableHandle(targets.weeklyNemesis.handle, playerHandle) &&
                <SafetyIconButton handle={targets.weeklyNemesis.handle} onPress={setSafetyHandle} />}
            </View>}
        <Body muted>Track your Weekly Nemesis and cut their exposed storm blooms for bonus Suncoins.</Body>
        <Button compact icon="bolt" label="Match & Raid Rival" disabled={busy || !playerHandle || !inbox?.charges}
          onPress={() => { void queue(); }} />
      </Surface>}
      {playerHandle && <Panel heading="Set a free trap">
        <Body muted>Defend your own glasshouse: pick a bed and hide a trap on one of its 6 vines. If a rival cuts it, they lose their whole haul.</Body>
        {defenseBeds.map(bed => <Button key={bed.bedId} compact label={`Bed ${bed.number}`}
          variant={trapBed === bed.bedId ? 'secondary' : 'quiet'} onPress={() => setTrapBed(bed.bedId)} />)}
        {trapBed && Array.from({ length: RAID.vines.real + RAID.vines.decoy + RAID.vines.trap }, (_, trapSlot) =>
          <Button key={trapSlot} label={`Vine ${trapSlot + 1}`} compact variant="secondary" disabled={busy}
            onPress={() => void perform(async () => {
              await api.request('/v1/raid/defense', record, { method: 'POST', body: { bedId: trapBed, trapSlot } });
              setMessage(`Trap set on vine ${trapSlot + 1}.`);
            })} />)}
      </Panel>}
      {!!inbox?.inbound.length && <Panel heading="Inbound raids">{inbox.inbound.map(item => <View key={item.id} style={styles.heroRow}>
        <View style={styles.fill}><Button
          label={(item.handle ?? 'Rival') + ' · ' + raidStatusLabels[item.status]} variant="secondary"
          onPress={() => router.push({ pathname: '/raid/[id]', params: { id: item.id } })} /></View>
        {isReportableHandle(item.handle, playerHandle) &&
          <SafetyIconButton handle={item.handle} onPress={setSafetyHandle} />}
      </View>)}</Panel>}
      {!![...(inbox?.outbound ?? []), ...(inbox?.npcRaids ?? [])].length && <Panel heading="Your raids">
        {[...(inbox?.outbound ?? []), ...(inbox?.npcRaids ?? [])].map(item => {
          const name = item.handle ?? item.rival ?? 'Raid';
          const isNpc = npcPrefix.test(name) || inbox?.npcRaids.some(value => value.id === item.id);
          const label = name.replace(npcPrefix, '') + ' · ' + raidStatusLabels[item.status];
          return <View key={item.id} style={styles.heroRow}>
            <View style={styles.fill}><Button label={label} variant="secondary"
              accessibilityLabel={isNpc ? `NPC ${label}` : label}
              onPress={() => router.push({ pathname: '/raid/[id]', params: { id: item.id } })} /></View>
            {isNpc && <NpcBadge />}
          </View>;
        })}
      </Panel>}
      <Body muted>Match with a random rival holding an exposed {RAID.beaconStacks}+ storm plant.</Body>
      <Button label="Find a rival" disabled={busy || !playerHandle || !inbox?.charges} onPress={() => { void queue(); }} />
      {targets?.targets.map(target => {
        const art = speciesArtId(target.speciesId, speciesRarity(target.speciesId));
        return <Panel key={target.plantId}>
          <View style={styles.heroRow}>
            <Label style={styles.fill}>{target.handle}</Label>
            {isReportableHandle(target.handle, playerHandle) &&
              <SafetyIconButton handle={target.handle} onPress={setSafetyHandle} />}
          </View>
          <View style={styles.heroRow}>
            <RaidTargetArtwork artId={art} />
            <Body style={styles.fill}>{displayName(art)} · {target.stacks} storms stacked · Exposed</Body>
          </View>
          <Button label="Raid this plant" variant="secondary" disabled={busy || !playerHandle || !inbox?.charges} onPress={() => { void queue(target.plantId); }} />
        </Panel>;
      })}
      {breakTarget && <Button label="Break Pact & raid" variant="secondary" disabled={busy} onPress={() => {
        Alert.alert('Break this Pact?', 'You’ll be branded an OATHBREAKER and stay on a Wanted Poster for ' + RAID.pact.oathbreakerDays + ' days.',
          [{ text: 'Keep Pact', style: 'cancel' }, { text: 'Break Pact & raid', style: 'destructive', onPress: () => { void queue(breakTarget, undefined, true); } }]);
      }} />}
      <Panel heading="No-Raid Pact">
        <Body muted>No raids between you for {RAID.pact.days} days. Earn {RAID.pact.bonusPercent}% extra from contracts.</Body>
        <TextInput placeholder="Rival handle" placeholderTextColor={colors.muted} accessibilityLabel="Rival handle"
          autoCapitalize="none" value={pactHandle} onChangeText={setPactHandle} style={styles.input} />
        <Button label="Make Pact" variant="secondary" disabled={!pactHandle.trim() || busy || !playerHandle}
          onPress={() => void perform(async () => {
            await api.request('/v1/raid/pact', record, { method: 'POST', idempotencyKey: randomUUID(),
              body: { action: 'create', handle: pactHandle.trim() } });
            const target = targets?.targets.find(item => item.handle.toLowerCase().replace(/^@/, '') ===
              pactHandle.trim().toLowerCase().replace(/^@/, ''));
            if (target && pactKey) {
              storage.set(pactKey, target.plantId);
              setPactTarget(target.plantId);
            }
            setMessage('Pact made.');
            setPactHandle('');
          })} />
        {pactTarget && <Button label="Break Pact" variant="quiet" disabled={busy}
          onPress={() => setBreakTarget(pactTarget)} />}
      </Panel>
      {!!targets?.wanted.length && <Panel heading="Wanted Posters">{targets.wanted.map(wanted => <View key={wanted.id} style={styles.revenge}>
        <Label style={styles.red}>OATHBREAKER</Label>
        <View style={styles.heroRow}>
          <Body style={styles.fill}>{wanted.handle} · Bounty Hunter reward</Body>
          {isReportableHandle(wanted.handle, playerHandle) &&
            <SafetyIconButton handle={wanted.handle} onPress={setSafetyHandle} />}
        </View>
        <Countdown endsAtMs={wanted.expiresAtMs} nowMs={now} />
      </View>)}</Panel>}
      <Panel heading="Standing Guard">
        <Body muted>A friend can buy you {RAID.sos.minutes} extra minutes to react to your next raid.</Body>
        <Button label="Ask a friend" variant="secondary" disabled={busy || !playerHandle} onPress={() => { void shareSos(); }} />
      </Panel>
    </> : raid ? <>
      {locked && <>
        <Label>Raid starts in</Label>
        <Countdown nowMs={now} endsAtMs={commitAt!} label="Raid starts in" />
        {defense ? <Panel heading="Defend your plant">
          <Button cue={false} label="Harvest" disabled={busy || !raid.fruitId} onPress={() => void perform(async () => {
            if (!raid.fruitId) return;
            await state.dispatch({ type: 'harvest', plantId: raid.fruitId });
            sound(['harvest_coins']);
            setMessage('Harvested. The raid is off.');
            setReply({ ...raid, status: 'CANCELLED', reason: 'harvest' });
          })} />
          <Button cue={false} label="Shield" variant="secondary" disabled={busy || Boolean(shieldReason)} onPress={() => { void alter('shield'); }} />
          {shieldReason && <Body muted>{shieldReason}</Body>}
          <Button label="Call for help" variant="secondary" disabled={busy || Boolean(sosReason)} onPress={() => { void shareSos(id); }} />
          {sosReason && <Body muted>{sosReason}</Body>}
          <Button label="Ask a guard" variant="secondary" disabled={busy} onPress={() => { void shareSos(); }} />
          <Body muted>Guards help with your next raid, not this one.</Body>
          <Body muted>Or leave it planted and take the risk.</Body>
        </Panel> : <Body>They can still harvest, shield, or call for help.</Body>}
      </>}
      {committed && <>
        <Label>Raid is on</Label>
        {defense ? <Notice>Too late to harvest, shield, or call for help.</Notice> : game ?
          <RaidVines game={game} now={now} reveals={raid.reveals ?? {}} reserve={game.raidReserve ?? raid.raidReserve ?? undefined} busy={busy}
            onCut={slot => { void alter('cut', slot); }} onRun={() => { void alter('resolve', undefined, true); }} /> : <>
            {commitAt !== undefined && <Countdown nowMs={now} endsAtMs={commitAt + RAID.playWindowMinutes * 60_000} label="Start raid by" />}
            <Button label={`Start ${RAID.miniGameSeconds}-second raid`} disabled={busy} onPress={() => { void alter('commit'); }} />
          </>}
      </>}
      {raid.status === 'CANCELLED' && <Notice>{cancelReasons[raid.reason ?? ''] ?? 'Raid called off.'}</Notice>}
      {raid.status === 'RESOLVED' && <>
        {!settled && <Label>{raidVictory ? 'Raid victory' : 'Raid over'}</Label>}
        {typeof (raid.immediate ?? raid.amount) === 'number' && <Currency kind="suncoins" amount={(raid.immediate ?? raid.amount)!} />}
        {cutOutcomes.length > 0 && <Panel heading="Cuts">
          {cutOutcomes.map((outcome, index) => <Body key={index}>
            {replay?.cuts[index] !== undefined ? `Vine ${replay.cuts[index]! + 1}` : `Cut ${index + 1}`} · {cutLabels[outcome]}
          </Body>)}
        </Panel>}
        {raidVictory && <PeakShareButton label="Share raid victory"
          peak={{ kind: 'raid', suncoins: raidWinnings, ...(cleanCuts === undefined ? {} : { cleanCuts }) }} />}
        {defense && shieldAd.available && <Button label="Watch ad to extend raid protection" icon="shield" variant="secondary"
          disabled={shieldAd.status === 'loading' || shieldAd.status === 'showing'}
          onPress={() => { void shieldAd.show().catch(() => undefined); }} />}
        {defense && shieldAd.error && (shieldAd.available
          ? <Notice>{shieldAd.error}</Notice> : <Body muted>{shieldAd.error}</Body>)}
        {replay && <DefenderReplay replay={replay} autoplay={settled} />}
      </>}
      <Button label="Raid targets" variant="quiet" onPress={() => router.replace('/raid/targets')} />
    </> : <Notice>{inbox ? 'This raid is gone.' : 'Checking your raid…'}</Notice>}
    {!offline && (defense || settled) && <Panel heading="Revenge">
      {revenge.length ? revenge.map(recovery) : <Body muted>No one to get back at.</Body>}
    </Panel>}
    <Sheet visible={rulesOpen} title="How Raids Work" onClose={() => setRulesOpen(false)}>
      <Body muted>• Holding a plant past {RAID.beaconStacks} storms exposes up to {RAID.reservePercent}% of its <CurrencyGlyph kind="suncoins" /> Suncoins.</Body>
      <Body muted>• Cut up to {RAID.maxCuts} glowing vines in {RAID.miniGameSeconds}s ({RAID.cutPercents.join('% → ')}%), or tap Run now before hitting a Trap vine.</Body>
      <Body muted>• Steady glow = Real vine · Flicker = Decoy · Tremor = Trap (vines can occasionally bluff).</Body>
    </Sheet>
    <PlayerSafetySheet handle={safetyHandle} onClose={() => setSafetyHandle(null)} />
  </Screen>;
}

const styles = StyleSheet.create({
  hero: { padding: 12, gap: 8 },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fill: { flex: 1, minWidth: 0 },
  name: { fontSize: 25 },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  tellRow: { flexDirection: 'row', gap: 6 },
  tell: { flex: 1, minWidth: 0, alignItems: 'center', padding: 4, gap: 2, backgroundColor: colors.deep,
    borderRadius: 6, borderColor: colors.trace, borderWidth: 1 },
  tellName: { textAlign: 'center', fontSize: 15 },
  red: { color: colors.crimson, fontVariant: ['tabular-nums'] },
  sirenTimer: { color: colors.gold },
  revenge: { gap: space.sm, paddingVertical: 6 },
  input: { minHeight: 44, borderColor: colors.trace, borderWidth: StyleSheet.hairlineWidth,
    color: colors.text, fontFamily: fonts.body, fontSize: 17, paddingHorizontal: 8 },
});
