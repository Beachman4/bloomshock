import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, TextInput } from 'react-native';
import DailyStorm from '../daily/DailyStorm';
import { api, gardenStore, serverClock, useGarden } from '../game/native-store';
import { record } from '../net/api';
import { colors, fonts, space } from '../theme';
import { Body, Button, Label, Notice, Surface } from '../ui';
import {
  cupAttemptCap, readChampionship, readGuildCup, type CompetitionRound,
} from './client';
import {
  championshipAttemptCap, championshipCountingAttempts, championshipLoadout, championshipWindow, competitionFailure, cupLoadout,
} from './controller';
import { useCompetitionSubmission } from './submission';
import { AttemptBudget, BestAttempts, CompetitionHero, GuildMilestones, Standings, VirtualPool, scoreNumber } from './OverviewArtwork';

function useCompetitionStatus<T>(key: readonly unknown[], query: (signal: AbortSignal) => Promise<T>) {
  const account = useGarden(state => state.server?.accountId);
  const connection = useGarden(state => state.connection);
  const result = useQuery({
    queryKey: [...key, account],
    queryFn: ({ signal }) => query(signal),
    enabled: connection === 'online' && !!account,
    retry: false,
    refetchInterval: 30_000,
  });
  const failure = result.error ? competitionFailure(result.error)
    : connection === 'offline' ? { kind: 'offline', message: 'You’re offline. Reconnect to play ranked.' }
    : connection === 'error' ? { kind: 'unavailable', message: 'Couldn’t connect. Try again.' } : undefined;
  return {
    data: connection === 'online' && !result.error ? result.data : undefined,
    loading: connection === 'connecting' || (connection === 'online' && !!account && result.isFetching),
    failure,
    needsTutorial: connection === 'online' && !account,
    retry: () => {
      if (connection === 'online' && account) void result.refetch();
      else void gardenStore.getState().sync();
    },
  };
}

function relativeUnlock(unlocksAtMs: number, now: number) {
  const diffMs = Math.max(0, unlocksAtMs - now);
  const days = Math.ceil(diffMs / 86_400_000);
  if (days >= 2) return `Unlocks in ${days} days`;
  const hours = Math.ceil(diffMs / 3_600_000);
  if (hours >= 2) return `Unlocks in ${hours} hours`;
  const minutes = Math.max(1, Math.ceil(diffMs / 60_000));
  return `Unlocks in ${minutes}m`;
}
function useCompetitionTime() {
  const [now, setNow] = useState(() => serverClock.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(serverClock.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type StartRound = (round?: CompetitionRound) => void;

function PracticeAction({ start, starting, primary = false }: { start: StartRound; starting: boolean; primary?: boolean }) {
  return <Button label={starting ? 'Getting ready…' : 'Practice'} icon="daily"
    variant={primary ? 'primary' : 'secondary'} disabled={starting} onPress={() => start()} />;
}

function StartRanked({ round, begin, label, busy }: { round: CompetitionRound; begin: StartRound; label: string; busy: boolean }) {
  const handle = useGarden(state => state.server?.profile.handle);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  async function start() {
    if (handle) { begin(round); return; }
    if (active.current) return;
    active.current = true;
    setError('');
    setSaving(true);
    try {
      await api.request('/v1/profile/handle', record, { method: 'POST', body: { handle: name.trim() } });
      await gardenStore.getState().sync();
      begin(round);
    } catch (failure) {
      setError(competitionFailure(failure).message);
    } finally {
      active.current = false;
      setSaving(false);
    }
  }
  return <>
    <Body muted>Make your choices, then submit to see what survived.</Body>
    {!handle && <TextInput accessibilityLabel="Player handle" placeholder="Pick a handle" placeholderTextColor={colors.muted}
      style={styles.input} autoCapitalize="none" autoCorrect={false} maxLength={20} value={name} onChangeText={setName} />}
    {error && <Notice>{error}</Notice>}
    <Button label={saving || busy ? 'Getting ready…' : label} disabled={saving || busy || (!handle && !/^[A-Za-z0-9_]{3,20}$/.test(name.trim()))}
      onPress={() => { void start(); }} />
  </>;
}

function SavedSubmission({ submission }: { submission: ReturnType<typeof useCompetitionSubmission> }) {
  const { pending, busy, error, receipt, retry } = submission;
  return <>
    {error !== undefined && <Notice>{competitionFailure(error).message}</Notice>}
    {pending && <Button label={busy ? 'Submitting…' : 'Send score again'} variant="secondary"
      disabled={busy} onPress={() => { void retry(); }} />}
    {receipt && <Body accessibilityLiveRegion="polite">{receipt.points === undefined
      ? `Score saved: ${scoreNumber(receipt.score)}` : `${receipt.points.toLocaleString()} points for your guild`}</Body>}
  </>;
}

export function Championship({ navigation }: { navigation: ReactNode }) {
  const accountId = useGarden(state => state.server?.accountId);
  const submission = useCompetitionSubmission('championship');
  return <DailyStorm key={accountId ?? 'guest'} navigation={navigation} competition={{
    title: 'Botanical Championship',
    returnLabel: 'Back to Championship',
    storageKey: 'championship.practice',
    overview: (start, starting) => <ChampionshipOverview start={start} starting={starting} submission={submission} />,
    submit: submission.submit,
  }} />;
}

function ChampionshipOverview({ start, starting, submission }: {
  start: StartRound; starting: boolean; submission: ReturnType<typeof useCompetitionSubmission>;
}) {
  const now = useCompetitionTime();
  const window = championshipWindow(0, now);
  const { data, failure, loading, needsTutorial, retry } = useCompetitionStatus(
    ['championship', window.day], signal => readChampionship(api, signal));
  const current = data?.day === window.day && data.season.endsAtMs > now ? data : undefined;
  const { board } = championshipLoadout;
  return <>
    <CompetitionHero title="Botanical Championship">
      Same {board.rows}×{board.columns} board for everyone. Your best {championshipCountingAttempts} ranked runs count each day.
    </CompetitionHero>
    <Surface tone="raised" style={styles.panel}>
      <AttemptBudget cap={championshipAttemptCap} remaining={current?.remainingAttempts}
        resetsAt={current?.nextResetAtMs ?? window.resetsAtMs} now={now} />
      {failure && <Body muted>{failure.message}</Body>}
      {loading && !current && <Body muted>Checking the Championship…</Body>}
      {needsTutorial && <Notice>Finish the garden tutorial to enter the Championship.</Notice>}
      {current && !current.unlocked && <Notice>Ranked {relativeUnlock(current.unlocksAtMs, now).toLowerCase()}.</Notice>}
      {current?.unlocked && !current.remainingAttempts && <Notice>No ranked runs left. You get more when the timer runs out.</Notice>}
      <SavedSubmission submission={submission} />
      {current?.next && !submission.pending && <StartRanked round={{ ...current.next, day: current.day }}
        begin={start} busy={starting} label="Play ranked" />}
      <PracticeAction start={start} starting={starting} primary={!!failure} />
      {failure && <Button label="Retry" variant="secondary" compact onPress={retry} />}
    </Surface>
    <VirtualPool />
    <BestAttempts scores={current?.bestDailyScores} dailyTotal={current?.dailyTotal} seasonRank={current?.seasonRank} />
    <Standings entries={current?.leaderboard} viewerId={current?.viewerId} offline={failure?.kind === 'offline'} />
  </>;
}

interface CupProps {
  navigation: ReactNode;
  guildId: string | null | undefined;
  onGuilds: () => void;
}

export function GuildCup({ navigation, guildId, onGuilds }: CupProps) {
  const accountId = useGarden(state => state.server?.accountId);
  const submission = useCompetitionSubmission('guild-cup');
  return <DailyStorm key={accountId ?? 'guest'} navigation={navigation} competition={{
    title: 'Guild Conservation Cup',
    returnLabel: 'Back to Conservation Cup',
    storageKey: 'guild-cup.practice',
    overview: (start, starting) => <GuildCupOverview guildId={guildId} onGuilds={onGuilds}
      start={start} starting={starting} submission={submission} />,
    submit: submission.submit,
  }} />;
}

function GuildCupOverview({ guildId, onGuilds, start, starting, submission }: Omit<CupProps, 'navigation'> & {
  start: StartRound; starting: boolean; submission: ReturnType<typeof useCompetitionSubmission>;
}) {
  const now = useCompetitionTime();
  const { day, resetsAtMs } = championshipWindow(0, now);
  const { data, failure, loading, needsTutorial, retry } = useCompetitionStatus(
    ['guild-cup', guildId, day], signal => readGuildCup(api, signal));
  const current = data?.day === day && data.season.endsAtMs > now ? data : undefined;
  const profile = useGarden(state => state.server?.profile);
  const needsGuild = current ? current.guild === null : failure?.kind === 'join' || guildId === null;
  const { board } = cupLoadout;
  const guild = current?.guild;
  const contribution = guild?.contributions.find(entry => entry.handle === profile?.handle)?.points;
  return <>
    <CompetitionHero title="Guild Conservation Cup" guild>
      Same {board.rows}×{board.columns} board for everyone. Higher scores earn more points for your guild.
    </CompetitionHero>
    <Surface tone="raised" style={styles.panel}>
      <AttemptBudget cap={cupAttemptCap} remaining={current?.remainingAttempts}
        resetsAt={current?.nextResetAtMs ?? resetsAtMs} now={now} />
      {failure && failure.kind !== 'join' && <Body muted>{failure.message}</Body>}
      {(failure?.kind === 'offline' || failure?.kind === 'unavailable') && <PracticeAction start={start} starting={starting} primary />}
      {failure && <Button label="Retry" variant="secondary" compact onPress={retry} />}
      {needsGuild && <>
        <Label>Join a guild to play</Label>
        <Body muted>Every run moves your guild toward its next milestone.</Body>
        <Button label="View guilds" variant="secondary" onPress={onGuilds} />
      </>}
      {needsTutorial && <Notice>Finish the garden tutorial to join a guild.</Notice>}
      {loading && !current && <Body muted>Checking the Cup…</Body>}
      {guild && <>
        <Label>{guild.name ?? 'Your guild'}</Label>
        {profile?.privacyEnabled ? <Body muted>Your points are hidden while privacy mode is on.</Body>
          : profile?.handle && <Body>Your points: {(contribution ?? 0).toLocaleString()}</Body>}
      </>}
      {guild && !current.remainingAttempts && <Notice>No Cup runs left. You get more when the timer runs out.</Notice>}
      <SavedSubmission submission={submission} />
      {current?.next && !needsGuild && !submission.pending && <StartRanked round={{ ...current.next, day: current.day }}
        begin={start} busy={starting} label="Play Cup" />}
    </Surface>
    <VirtualPool />
    <GuildMilestones guild={guild} needsGuild={needsGuild} />
    <Standings guild entries={current?.leaderboard} viewerId={current?.viewerId} offline={failure?.kind === 'offline'} />
  </>;
}

const styles = StyleSheet.create({
  panel: { padding: space.sm + space.xs, gap: space.sm, borderWidth: 1, borderColor: colors.trace },
  input: { minHeight: 48, paddingHorizontal: space.sm, color: colors.text, fontFamily: fonts.body, fontSize: 18,
    backgroundColor: colors.panel, borderColor: colors.trace, borderWidth: 1 },
});
