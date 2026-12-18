import { GENES, GENE_LABELS } from '@bloomshock/engine';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { metaRewardsQueryKey } from '../game/meta-client';
import { api, useGarden } from '../game/native-store';
import { object } from '../net/decode-fields';
import { displayName } from '../renderer/species';
import { SpecimenImage } from '../renderer/SpecimenImage';
import { colors, space } from '../theme';
import { Badge, Body, CurrencyText, Icon, Label, Notice, Surface } from '../ui';
import { sunGlyph } from '../conservatory/view';
import { GeneBadge } from '../ui/GeneBadge';
import { emitMilestone } from '../ui/MilestoneBanner';
import { emitRewardBurst } from '../ui/RewardBurst';
import { claimableGoals, decodeHerbarium, emptyHerbarium, herbariumQueryKey, type HerbariumEntry, type HerbariumGoal } from './herbarium';

const pct = (odds: number) => `${Math.round(odds * 100)}%`;

/** Live query of the permanent Herbarium. Shared by the Almanac tab and the Museum tab. */
export function useHerbarium(enabled = true) {
  const mode = useGarden(state => state.mode);
  const connection = useGarden(state => state.connection);
  const accountId = useGarden(state => state.server?.accountId);
  const cursor = useGarden(state => state.server?.snapshot.cursor);
  const online = mode === 'server' && connection === 'online' && !!accountId;
  const query = useQuery({
    queryKey: [...herbariumQueryKey(accountId), cursor], enabled: online && enabled, staleTime: 15_000,
    queryFn: ({ signal }) => api.request('/v1/herbarium', decodeHerbarium, { signal }),
    placeholderData: (previous, q) => q?.queryKey[1] === accountId ? previous : undefined,
  });
  return { ...query, online, accountId, data: query.data ?? emptyHerbarium };
}

export function HerbariumPanel({ compact = false }: { readonly compact?: boolean }) {
  const herbarium = useHerbarium();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string>();
  const [feedback, setFeedback] = useState('');
  const { data, online } = herbarium;

  async function claim(goal: HerbariumGoal) {
    if (busy) return;
    setBusy(goal.id);
    setFeedback('');
    try {
      const res = object(await api.request('/v1/rewards/herbarium/claim', raw => raw, { method: 'POST', body: { goalId: goal.id } }));
      if (res.alreadyClaimed !== true) {
        if (goal.reward.hatchTickets) emitRewardBurst({ kind: 'ticket', amount: goal.reward.hatchTickets, label: goal.reward.label });
        else if (goal.reward.promoDewdrops) emitRewardBurst({ kind: 'dewdrops', amount: goal.reward.promoDewdrops, label: goal.reward.label });
        emitMilestone({ title: `Herbarium · ${goal.title}`, subtitle: goal.reward.label, icon: 'leaf', sound: false });
      }
      setFeedback(`${goal.title} claimed: ${goal.reward.label}`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: herbariumQueryKey(herbarium.accountId) }),
        queryClient.invalidateQueries({ queryKey: metaRewardsQueryKey(herbarium.accountId) }),
      ]);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Couldn’t claim that goal.');
    } finally {
      setBusy(undefined);
    }
  }

  return <View style={styles.panel}>
    <Surface tone="raised" style={styles.intro}>
      <View style={styles.heading}>
        <View style={styles.row}>
          <Icon name="leaf" size={18} color={colors.gold} />
          <Label style={styles.gold}>Herbarium · Genetics</Label>
        </View>
        <Badge label={`${data.counts.halfMoon + data.counts.ghost} pressed`} tone="gold" />
      </View>
      <View style={styles.row}>
        <GeneBadge gene="half_moon" compact />
        <Body muted style={styles.tiny}>{pct(GENES.odds.half_moon)} · {data.counts.halfMoon} pressed</Body>
        <GeneBadge gene="ghost" compact />
        <Body muted style={styles.tiny}>{pct(GENES.odds.ghost)} · {data.counts.ghost} pressed</Body>
      </View>
      <Body muted style={styles.small}><CurrencyText>{`Your first ${GENES.dailyPlantCap} earned seeds planted each UTC day can unfurl a gene. ` +
        `Genes change the leaf pigment, never your ${sunGlyph} Suncoin payout. Ghosts are sterile and ` +
        `${GENE_LABELS.ghost.fragility.toLowerCase()}. Every gene you harvest or preserve is pressed here forever.`}</CurrencyText></Body>
    </Surface>

    {!online && <Notice>Go online to open your Herbarium. Genes only grow in your online garden.</Notice>}
    {online && herbarium.isError && <Notice>The Herbarium isn’t loading. Try again soon.</Notice>}
    {online && herbarium.isPending && <Body muted>Opening the Herbarium…</Body>}

    {!!data.goals.length && <>
      <View style={styles.heading}>
        <Label>Collection goals</Label>
        {claimableGoals(data) > 0 && <Badge label={`${claimableGoals(data)} ready`} tone="gold" />}
      </View>
      {data.goals.map(goal => <GoalRow key={goal.id} goal={goal} busy={busy === goal.id} onClaim={() => void claim(goal)} />)}
      {feedback ? <Notice>{feedback}</Notice> : null}
    </>}

    <Label>Pressed specimens</Label>
    {data.entries.length ? <View style={styles.grid}>
      {data.entries.slice(0, compact ? 6 : 60).map(entry => <EntryCard key={entry.entryId} entry={entry} />)}
    </View> : <Body muted style={styles.small}>No genes pressed yet. Watch new sprouts unfurl: a pale split leaf is a Half-Moon.</Body>}
  </View>;
}

function GoalRow({ goal, busy, onClaim }: { readonly goal: HerbariumGoal; readonly busy: boolean; readonly onClaim: () => void }) {
  const ready = goal.unlocked && !goal.claimed;
  return <Pressable disabled={!ready || busy} onPress={onClaim} accessibilityRole="button"
    accessibilityState={{ disabled: !ready || busy }}
    accessibilityLabel={`${goal.title}. ${goal.description} ${goal.progress} of ${goal.target}. Reward ${goal.reward.label}.${ready ? ' Ready to claim.' : ''}`}
    style={[styles.goal, ready && styles.goalReady, goal.claimed && styles.goalClaimed]}>
    <Icon name={goal.claimed ? 'check' : ready ? 'gift' : 'leaf'} size={18} color={goal.claimed ? colors.emerald : ready ? colors.gold : colors.muted} />
    <View style={styles.flex}>
      <View style={styles.heading}>
        <Body style={styles.goalTitle}>{goal.title}</Body>
        <Body muted style={styles.tiny}>{goal.progress}/{goal.target}</Body>
      </View>
      <Body muted style={styles.tiny}>{goal.description}</Body>
      <View style={styles.track}><View style={[styles.fill, { width: `${Math.min(100, goal.progress / goal.target * 100)}%` }]} /></View>
      <Body style={[styles.tiny, ready && styles.gold]}>{goal.claimed ? 'Claimed · ' : ready ? 'Tap to claim · ' : ''}{goal.reward.label}</Body>
    </View>
  </Pressable>;
}

function EntryCard({ entry }: { readonly entry: HerbariumEntry }) {
  return <Surface tone="raised" style={styles.card}>
    <SpecimenImage artId={entry.artId} size={84} gene={entry.gene} genePattern={entry.genePattern} placeholder
      label={`${GENE_LABELS[entry.gene].name} ${displayName(entry.artId)}`} />
    <GeneBadge gene={entry.gene} compact />
    <Body numberOfLines={1} style={styles.cardName}>{displayName(entry.artId)}</Body>
    <Body muted style={styles.tiny}>
      {entry.stormsSurvived} storm{entry.stormsSurvived === 1 ? '' : 's'}{entry.peakShatterPercent ? ` · beat ${entry.peakShatterPercent}%` : ''}
    </Body>
    <Body muted style={styles.tiny}>{entry.terminal === 'preserve' ? 'Preserved' : 'Harvested'} · {new Date(entry.recordedAtMs).toLocaleDateString()}</Body>
  </Surface>;
}

const styles = StyleSheet.create({
  panel: { gap: space.sm },
  intro: { padding: space.sm, gap: 8, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass },
  heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  gold: { color: colors.gold },
  small: { fontSize: 14, lineHeight: 19 },
  tiny: { fontSize: 12, lineHeight: 16 },
  flex: { flex: 1, minWidth: 0, gap: 2 },
  goal: {
    flexDirection: 'row', gap: space.sm, padding: space.sm, borderRadius: 8, alignItems: 'flex-start',
    backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  goalReady: { borderColor: colors.gold, borderWidth: 1.5, backgroundColor: colors.raised },
  goalClaimed: { opacity: 0.65, borderColor: colors.emerald },
  goalTitle: { fontSize: 15 },
  track: { height: 5, borderRadius: 3, backgroundColor: colors.panel, overflow: 'hidden', marginVertical: 2 },
  fill: { height: '100%', backgroundColor: colors.gold },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  card: { width: '48%', padding: space.sm, alignItems: 'center', gap: 3, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  cardName: { textAlign: 'center', fontSize: 14 },
});
