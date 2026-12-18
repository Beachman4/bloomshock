import { DAILY_STORM, RAID, utcDay } from '@bloomshock/engine';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { BackHandler, Pressable, StyleSheet, View } from 'react-native';
import DailyStorm from '../daily/DailyStorm';
import { useMetaRewards } from '../game/meta-client';
import { useGarden } from '../game/native-store';
import { DAY_MS } from '../game/weather';
import { practiceCosmetics } from '../net/cosmetics';
import { storage } from '../platform/native-storage';
import { colors, space } from '../theme';
import { Badge, Body, Button, Countdown, CurrencyGlyph, Icon, Label, Screen, Surface, Title } from '../ui';
import { hasPlayedDailyToday } from '../ui/badges';
import { Championship } from './Competition';

type Mode = 'hub' | 'daily' | 'championship';

export default function DailyTab() {
  const router = useRouter();
  const state = useGarden(value => value);
  const meta = useMetaRewards();
  const [mode, setMode] = useState<Mode>('hub');
  useEffect(() => {
    if (mode === 'hub') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setMode('hub');
      return true;
    });
    return () => sub.remove();
  }, [mode]);
  const account = state.server?.accountId ?? practiceCosmetics;
  const profile = state.server?.profile;
  const now = state.nowMs;

  if (mode === 'daily') {
    return <DailyStorm navigation={
      <Button compact variant="quiet" icon="back" label="All Play Modes" onPress={() => setMode('hub')} />
    } />;
  }
  if (mode === 'championship') {
    return <Championship navigation={
      <Button compact variant="quiet" icon="back" label="All Play Modes" onPress={() => setMode('hub')} />
    } />;
  }

  const streak = Number(storage.getString(`daily.streak.v1:${account}`) ?? '0') || 0;
  const playedToday = hasPlayedDailyToday(account, now);
  const gauntletBest = Number(storage.getString(`gauntlet.best.v1:${account}`) ?? '0') || 0;
  const gauntletChestReady = !meta.data.gauntletDaily.claimed;
  const raidCharges = profile?.raid?.charges ?? RAID.rewardedRaidsPerDay;
  const raidShields = profile?.raid?.shields ?? 0;
  const daysPlayed = profile?.activeDays ?? 1;
  const champDaysLeft = Math.max(0, 4 - daysPlayed);

  return <Screen compact gutter={space.md} scrollFade>
    <View style={styles.header}>
      <View>
        <Label>Active Modes</Label>
        <Title style={styles.title}>Play</Title>
      </View>
      <Badge label="Zero-P2W Skill Parity" tone="emerald" />
    </View>

    {/* 1. The Daily Storm */}
    <Pressable accessibilityRole="button" onPress={() => setMode('daily')}>
      <Surface tone="raised" style={[styles.card, styles.heroCard]}>
        <View style={styles.cardHead}>
          <View style={[styles.iconBadge, styles.goldBadge]}>
            <Icon name="daily" size={24} color={colors.obsidian} />
          </View>
          <View style={styles.flex}>
            <View style={styles.row}>
              <Label style={styles.gold}>The Daily Storm</Label>
              <Badge label={`🔥 ${streak}-Day Streak`} tone={streak > 0 ? 'gold' : 'brass'} />
            </View>
            <Body muted style={styles.small}>
              Same {DAILY_STORM.stormCount} storms & tray worldwide. Beat Par to claim Bronze, Silver, Gold, or Storm Medals.
            </Body>
          </View>
        </View>
        <View style={styles.heroFooter}>
          <View style={styles.resetRow}>
            <Body muted style={styles.tiny}>Resets in</Body>
            <Countdown label="Daily Storm resets in" endsAtMs={(utcDay(now) + 1) * DAY_MS} nowMs={now} />
          </View>
          <Button icon="daily" label={playedToday ? 'View / Practice' : 'Play Today’s Storm'}
            variant={playedToday ? 'secondary' : 'primary'} onPress={() => setMode('daily')} />
        </View>
      </Surface>
    </Pressable>

    {/* 2. The Gauntlet */}
    <Pressable accessibilityRole="button" onPress={() => router.push('/gauntlet')}>
      <Surface tone="raised" style={styles.card}>
        <View style={styles.cardHead}>
          <View style={[styles.iconBadge, styles.brassBadge]}>
            <Icon name="jar" size={24} color={colors.gold} />
          </View>
          <View style={styles.flex}>
            <View style={styles.row}>
              <Label style={styles.gold}>The Gauntlet</Label>
              <Badge label={gauntletChestReady ? 'Daily Chest Ready' : 'Chest Claimed'} tone={gauntletChestReady ? 'emerald' : 'neutral'} />
            </View>
            <Body muted style={styles.small}>
              3-Ante storm roguelike with rule-bending Brass Instruments. Daily clear pays +150 <CurrencyGlyph kind="suncoins" /> + Speed-Grow + Contract +1.
            </Body>
          </View>
        </View>
        <View style={styles.cardFooter}>
          <Body muted style={[styles.tiny, styles.footerMeta]}>
            {gauntletBest > 0 ? <>Best <CurrencyGlyph kind="appraisal" /> {gauntletBest.toLocaleString()}</> : '3 Antes · 6 Jars each'}
          </Body>
          <Button compact variant="secondary" icon="jar" label="Enter Gauntlet" onPress={() => router.push('/gauntlet')} />
        </View>
      </Surface>
    </Pressable>

    {/* 3. Rivals & Raids */}
    <Pressable accessibilityRole="button" onPress={() => router.push('/raid/targets')}>
      <Surface tone="raised" style={styles.card}>
        <View style={styles.cardHead}>
          <View style={[styles.iconBadge, styles.crimsonBadge]}>
            <Icon name="bolt" size={24} color={colors.gold} />
          </View>
          <View style={styles.flex}>
            <View style={styles.row}>
              <Label style={styles.crimson}>Rivals & Raids</Label>
              <View style={styles.pills}>
                <Badge label={`⚡ ${raidCharges}/${RAID.rewardedRaidsPerDay}`} tone="gold" />
                <Badge label={`🛡 ${raidShields}`} tone="emerald" />
              </View>
            </View>
            <Body muted style={styles.small}>
              Cut glowing vines in 20s to steal up to {RAID.reservePercent}% of exposed rival Suncoins, challenge your Weekly Nemesis, or take Revenge.
            </Body>
          </View>
        </View>
        <View style={styles.cardFooter}>
          <Body muted style={[styles.tiny, styles.footerMeta]}>Practice & Day-1 Nemesis</Body>
          <Button compact variant="secondary" icon="bolt" label="Open Raids" onPress={() => router.push('/raid/targets')} />
        </View>
      </Surface>
    </Pressable>

    {/* 4. Botanical Championship */}
    <Pressable accessibilityRole="button" onPress={() => setMode('championship')}>
      <Surface style={styles.card}>
        <View style={styles.cardHead}>
          <View style={[styles.iconBadge, styles.panelBadge]}>
            <Icon name="trophy" size={24} color={colors.brass} />
          </View>
          <View style={styles.flex}>
            <View style={styles.row}>
              <Label>Botanical Championship</Label>
              <Badge label={champDaysLeft > 0 ? `Unlocks in ${champDaysLeft}d` : 'Ranked Open'} tone={champDaysLeft > 0 ? 'neutral' : 'gold'} />
            </View>
            <Body muted style={styles.small}>
              Seasonal 5-score ranked ladder with identical trays & storms. Pure drafting skill, zero paid advantages.
            </Body>
          </View>
        </View>
        <View style={styles.cardFooter}>
          <Body muted style={[styles.tiny, styles.footerMeta]}>Practice available anytime</Body>
          <Button compact variant="quiet" icon="trophy" label="Championship" onPress={() => setMode('championship')} />
        </View>
      </Surface>
    </Pressable>
  </Screen>;
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: space.sm },
  title: { fontSize: 34 },
  card: { padding: space.md, gap: space.sm, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  heroCard: { borderColor: colors.gold, borderWidth: 1.5 },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  iconBadge: { width: 46, height: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  goldBadge: { backgroundColor: colors.gold },
  brassBadge: { backgroundColor: colors.deep, borderWidth: 1, borderColor: colors.brass },
  crimsonBadge: { backgroundColor: '#2A1216', borderWidth: 1, borderColor: colors.crimson },
  panelBadge: { backgroundColor: colors.deep, borderWidth: 1, borderColor: colors.trace },
  flex: { flex: 1, minWidth: 0, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' },
  pills: { flexDirection: 'row', gap: 4 },
  gold: { color: colors.gold },
  crimson: { color: colors.crimson },
  small: { fontSize: 14, lineHeight: 19 },
  tiny: { fontSize: 12 },
  heroFooter: { gap: 8, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.trace },
  cardFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.xs, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.trace },
  footerMeta: { flex: 1, minWidth: 0 },
  resetRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
});
