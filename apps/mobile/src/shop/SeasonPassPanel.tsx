import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useMetaRewardActions, useMetaRewards } from '../game/meta-client';
import { useGarden } from '../game/native-store';
import { colors, space } from '../theme';
import { Badge, Body, Button, Icon, Label, Notice, Surface } from '../ui';
import { emitMilestone } from '../ui/MilestoneBanner';
import { emitRewardBurst } from '../ui/RewardBurst';

export function SeasonPassPanel({ priceLabel, canPurchase, onPurchase }: {
  readonly priceLabel: string;
  readonly canPurchase: boolean;
  readonly onPurchase: () => void;
}) {
  const now = useGarden(state => state.nowMs);
  const online = useGarden(state => state.mode === 'server' && state.connection === 'online');
  const meta = useMetaRewards();
  const actions = useMetaRewardActions();
  const [expanded, setExpanded] = useState(false);
  const [busyKey, setBusyKey] = useState<string>();
  const [note, setNote] = useState('');
  const sp = meta.data.seasonPass;
  const daysLeft = sp.seasonEndMs ? Math.max(1, Math.ceil((sp.seasonEndMs - now) / 86_400_000)) : 28;
  const visibleRows = expanded ? sp.tracks : sp.tracks.slice(0, 6);

  async function claim(track: 'free' | 'premium', tier: number, label: string, drops?: number, tickets?: number, suncoins?: number) {
    const key = `${track}:${tier}`;
    if (!online || busyKey) return;
    setBusyKey(key);
    setNote('');
    try {
      const res = await actions.claimSeasonPassTier(track, tier);
      if (!res.alreadyClaimed) {
        if (tickets) emitRewardBurst({ kind: 'ticket', amount: tickets, label });
        else if (drops) emitRewardBurst({ kind: 'dewdrops', amount: drops, label });
        else emitRewardBurst({ kind: 'suncoins', amount: suncoins ?? 1, label });
        emitMilestone({ title: `Season Tier ${tier} Claimed`, subtitle: label, icon: 'trophy', sound: false });
      }
      setNote(`Claimed Tier ${tier} (${track}): ${label}`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : 'Couldn’t claim Season Pass tier.');
    } finally {
      setBusyKey(undefined);
    }
  }

  return <Surface tone="raised" style={styles.card}>
    <View style={styles.row}>
      <View style={styles.titleRow}>
        <Icon name="trophy" size={20} color={colors.gold} />
        <Label style={styles.gold}>Season Pass · 30 Tiers</Label>
      </View>
      <Badge label={`Tier ${sp.earnedTier} / 30 · ${daysLeft}d left`} tone="gold" />
    </View>
    <Body muted style={styles.small}>
      Complete Daily Contracts to climb both tracks. Premium grants Mythic & Epic Seeds, Hatch Tickets, Dewdrops, and Speed-Grow.
    </Body>

    {!sp.hasPremium && <Surface style={styles.upsell}>
      <Body style={styles.small}>
        {sp.earnedTier > 0
          ? `Unlock ${sp.earnedTier} earned Premium tier${sp.earnedTier === 1 ? '' : 's'} retroactively!`
          : 'Unlock the full 30-tier Premium Track for this season.'}
      </Body>
      <Button compact icon="trophy" label={`Unlock Season Pass · ${priceLabel}`} disabled={!canPurchase} onPress={onPurchase} />
    </Surface>}

    {note ? <Notice>{note}</Notice> : null}

    <View style={styles.trackHeader}>
      <Label style={styles.colTier}>Tier</Label>
      <Label style={styles.colTrack}>Free Track</Label>
      <Label style={[styles.colTrack, styles.gold]}>Premium Track</Label>
    </View>

    {visibleRows.map(row => {
      const freeReady = row.free.unlocked && !row.free.claimed;
      const premReady = row.premium.unlocked && !row.premium.claimed;
      return <View key={row.tier} style={[styles.tierRow, row.tier <= sp.earnedTier && styles.tierEarned]}>
        <View style={styles.tierNumBox}>
          <Label style={row.tier <= sp.earnedTier ? styles.gold : undefined}>{row.tier}</Label>
        </View>
        <Pressable disabled={!online || !freeReady || !!busyKey}
          onPress={() => void claim('free', row.tier, row.free.label, row.free.promoDewdrops, row.free.hatchTickets, row.free.suncoins)}
          style={[styles.rewardCell, freeReady && styles.cellReady, row.free.claimed && styles.cellClaimed]}>
          <Body numberOfLines={2} style={styles.cellText}>{row.free.label}</Body>
          <Label style={styles.cellStatus}>
            {row.free.claimed ? '✓ Claimed' : freeReady ? (online ? 'Tap to claim' : 'Connect to claim') : 'Locked'}
          </Label>
        </Pressable>
        <Pressable disabled={!online || !premReady || !!busyKey}
          onPress={() => void claim('premium', row.tier, row.premium.label, row.premium.promoDewdrops, row.premium.hatchTickets, row.premium.suncoins)}
          style={[styles.rewardCell, styles.premCell, premReady && styles.cellReady, row.premium.claimed && styles.cellClaimed]}>
          <Body numberOfLines={2} style={styles.cellText}>{row.premium.label}</Body>
          <Label style={styles.cellStatus}>
            {row.premium.claimed ? '✓ Claimed' : premReady ? (online ? 'Tap to claim' : 'Connect to claim') : sp.hasPremium ? 'Locked' : '🔒 Pass'}
          </Label>
        </Pressable>
      </View>;
    })}

    <Button compact variant="quiet" icon="chevron"
      label={expanded ? 'Show top 6 tiers' : 'Show all 30 Season Pass tiers'}
      onPress={() => setExpanded(v => !v)} />
  </Surface>;
}

const styles = StyleSheet.create({
  card: { padding: space.sm, gap: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.brass },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  gold: { color: colors.gold },
  small: { fontSize: 13, lineHeight: 18 },
  upsell: { padding: space.sm, gap: 6, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.gold },
  trackHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 4 },
  colTier: { width: 34, textAlign: 'center', fontSize: 11 },
  colTrack: { flex: 1, fontSize: 11 },
  tierRow: { flexDirection: 'row', alignItems: 'stretch', gap: 6 },
  tierEarned: {},
  tierNumBox: {
    width: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 6,
    backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  rewardCell: {
    flex: 1, padding: 6, borderRadius: 6, backgroundColor: colors.deep,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, justifyContent: 'space-between', gap: 2,
  },
  premCell: { borderColor: colors.brass },
  cellReady: { borderColor: colors.gold, borderWidth: 1.5, backgroundColor: colors.raised },
  cellClaimed: { opacity: 0.62, borderColor: colors.emerald },
  cellText: { fontSize: 12, lineHeight: 15 },
  cellStatus: { fontSize: 10, letterSpacing: 0.4, color: colors.gold },
});
