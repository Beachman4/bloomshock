import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useMetaRewardActions, useMetaRewards } from '../game/meta-client';
import { useGarden } from '../game/native-store';
import { colors, space } from '../theme';
import { Badge, Body, Button, Countdown, CurrencyGlyph, Icon, Label, Notice, Sheet, Surface } from './index';
import { emitMilestone } from './MilestoneBanner';
import { emitRewardBurst } from './RewardBurst';

export function DailyQuestsSheet({ visible, onClose }: { readonly visible: boolean; readonly onClose: () => void }) {
  const router = useRouter();
  const state = useGarden(value => value);
  const online = state.mode === 'server' && state.connection === 'online';
  const meta = useMetaRewards();
  const actions = useMetaRewardActions();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const profile = state.server?.profile;
  const contracts = profile?.dailyContracts ?? null;
  const now = state.nowMs;

  async function claimWelcome(day: number, label: string, tickets?: number, drops?: number) {
    if (!online || busy) return;
    setBusy(true);
    setFeedback('');
    try {
      const res = await actions.claimWelcomeDay(day);
      if (!res.alreadyClaimed) {
        if (tickets) emitRewardBurst({ kind: 'ticket', amount: tickets, label });
        else if (drops) emitRewardBurst({ kind: 'dewdrops', amount: drops, label });
        else emitRewardBurst({ kind: 'suncoins', amount: 1, label });
        emitMilestone({ title: `Day ${day} Welcome Gift`, subtitle: label, icon: 'gift', sound: false });
      }
      setFeedback(`Claimed Day ${day}: ${label}`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Couldn’t claim gift right now.');
    } finally {
      setBusy(false);
    }
  }

  const nextWelcome = meta.data.welcome.days.find(day => day.unlocked && !day.claimed);
  const seasonEarned = meta.data.seasonPass.earnedTier;

  return <Sheet visible={visible} title="Daily Quests & Welcome" onClose={() => { setFeedback(''); onClose(); }} scrollCue>
    {!online && <Notice>You’re offline. Connect to claim Welcome Calendar and daily rewards.</Notice>}
    {feedback ? <Notice>{feedback}</Notice> : null}

    <Surface tone="raised" style={styles.card}>
      <View style={styles.row}>
        <Label style={styles.gold}>Daily Contracts</Label>
        {contracts && <Countdown label="Window ends in" endsAtMs={contracts.windowEndsAtMs} nowMs={now} />}
      </View>
      <Body muted style={styles.small}>
        Complete 3 harvest windows each day for Suncoins and a Raid Shield.
      </Body>
      {contracts ? <>
        <View style={styles.row}>
          <Body>Harvest {Math.min(contracts.harvests, contracts.target)} / {contracts.target} plants</Body>
          <Badge label={contracts.completed ? 'Done' : `+${contracts.reward} ☀ + 🛡`} tone={contracts.completed ? 'emerald' : 'gold'} />
        </View>
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${Math.min(100, (contracts.harvests / Math.max(1, contracts.target)) * 100)}%` }]} />
        </View>
        <View style={styles.windows}>
          {Array.from({ length: contracts.totalToday }, (_, idx) => {
            const done = idx < contracts.completedToday;
            return <View key={idx} style={[styles.windowChip, done && styles.windowDone]}>
              <Icon name={done ? 'check' : 'leaf'} size={14} color={done ? colors.obsidian : colors.brass} />
              <Label style={[styles.windowLabel, done && styles.windowLabelDone]}>Shift {idx + 1}</Label>
            </View>;
          })}
        </View>
      </> : <Body muted style={styles.small}>Harvest grown plants in your Conservatory to progress daily shifts.</Body>}
    </Surface>

    <Surface tone="raised" style={styles.card}>
      <View style={styles.row}>
        <Label style={styles.gold}>7-Day Welcome Calendar</Label>
        <Badge label={`Day ${meta.data.welcome.unlockedDays} / 7`} tone="brass" />
      </View>
      <View style={styles.calendar}>
        {meta.data.welcome.days.map(entry => {
          const claimable = entry.unlocked && !entry.claimed;
          return <Pressable key={entry.day} disabled={!online || !claimable || busy}
            onPress={() => void claimWelcome(entry.day, entry.label, entry.hatchTickets, entry.promoDewdrops)}
            style={[styles.dayTile, entry.claimed && styles.dayClaimed, claimable && styles.dayReady]}>
            <Label style={[styles.dayNum, claimable && styles.gold]}>D{entry.day}</Label>
            <Icon name={entry.claimed ? 'check' : entry.hatchTickets ? 'hatchery' : entry.promoDewdrops ? 'dewdrop' : 'gift'}
              size={18} color={entry.claimed ? colors.emerald : claimable ? colors.gold : colors.muted} />
            <Body numberOfLines={2} style={styles.dayText}>{entry.label}</Body>
          </Pressable>;
        })}
      </View>
      {nextWelcome && <Button label={online ? `Claim Day ${nextWelcome.day} · ${nextWelcome.label}` : 'Connect to claim'}
        icon="gift" disabled={!online || busy}
        onPress={() => void claimWelcome(nextWelcome.day, nextWelcome.label, nextWelcome.hatchTickets, nextWelcome.promoDewdrops)} />}
    </Surface>

    <Surface style={styles.card}>
      <View style={styles.row}>
        <Label>Season Pass Track</Label>
        <Badge label={`Tier ${seasonEarned} / 30`} tone="gold" />
      </View>
      <Body muted style={styles.small}>Every completed Daily Contract unlocks a new Season Pass tier.</Body>
      <Button compact variant="secondary" label="View Season Pass" icon="trophy"
        onPress={() => { onClose(); router.push('/(tabs)/shop'); }} />
    </Surface>

    <Surface style={styles.card}>
      <View style={styles.row}>
        <Label>Daily Shop Gift & Gauntlet Chest</Label>
        <CurrencyGlyph kind="dewdrops" />
      </View>
      <View style={styles.shortcuts}>
        <Button fill compact variant={meta.data.dailyGift.claimed ? 'quiet' : 'secondary'}
          disabled={!online && !meta.data.dailyGift.claimed}
          label={meta.data.dailyGift.claimed ? 'Daily Gift Claimed' : online ? 'Claim Free Gift' : 'Connect to claim'}
          onPress={() => { onClose(); router.push('/(tabs)/shop'); }} />
        <Button fill compact variant={meta.data.gauntletDaily.claimed ? 'quiet' : 'secondary'}
          disabled={!online && !meta.data.gauntletDaily.claimed}
          label={meta.data.gauntletDaily.claimed ? 'Gauntlet Done' : online ? 'Gauntlet Chest' : 'Connect to claim'}
          onPress={() => { onClose(); router.push('/gauntlet'); }} />
      </View>
    </Surface>
  </Sheet>;
}

const styles = StyleSheet.create({
  card: { padding: space.sm, gap: space.xs, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, borderRadius: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.xs },
  gold: { color: colors.gold },
  small: { fontSize: 14, lineHeight: 19 },
  track: { height: 7, borderRadius: 4, backgroundColor: colors.deep, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  fill: { height: '100%', backgroundColor: colors.gold },
  windows: { flexDirection: 'row', gap: 6, marginTop: 2 },
  windowChip: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4,
    paddingVertical: 5, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, backgroundColor: colors.deep,
  },
  windowDone: { backgroundColor: colors.gold, borderColor: colors.gold },
  windowLabel: { fontSize: 11, letterSpacing: 0.6 },
  windowLabelDone: { color: colors.obsidian },
  calendar: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  dayTile: {
    width: '23%', minHeight: 74, padding: 5, borderRadius: 7, alignItems: 'center', justifyContent: 'center', gap: 3,
    backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  dayReady: { borderColor: colors.gold, borderWidth: 1.5, backgroundColor: colors.raised },
  dayClaimed: { opacity: 0.65, borderColor: colors.emerald },
  dayNum: { fontSize: 11, letterSpacing: 0.6 },
  dayText: { fontSize: 11, lineHeight: 13, textAlign: 'center' },
  shortcuts: { flexDirection: 'row', gap: space.xs },
});
