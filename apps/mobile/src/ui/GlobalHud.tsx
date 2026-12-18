import { useRouter } from 'expo-router';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { readAlmanac } from '../almanac/almanac';
import { GuideSheet } from '../conservatory/GuideSheet';
import { computeBotanistRank, randomBotanicalHandle } from '../game/meta-client';
import { api, gardenStore, useGarden } from '../game/native-store';
import { selectSuncoins } from '../game/store';
import { MODERATION_EMAIL } from '../links/web-url';
import { boolean, integer, object, text } from '../net/decode-fields';
import { storage } from '../platform/native-storage';
import { AlertPreferences } from '../social/AlertPreferences';
import { moderationHours } from '../social/social';
import { colors, fonts, space } from '../theme';
import { useTabBadges } from './badges';
import { DailyQuestsSheet } from './DailyQuestsSheet';
import { Badge, Body, Button, CurrencyGlyph, Icon, Label, Notice, Sheet, Surface } from './index';
import { RollingCounter } from './RewardBurst';

const handlePattern = /^[A-Za-z0-9_]{3,20}$/;

export const GlobalHud = memo(function GlobalHud() {
  const router = useRouter();
  const state = useGarden(value => value);
  const badges = useTabBadges();
  const [profileOpen, setProfileOpen] = useState(false);
  const [questsOpen, setQuestsOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [profilePane, setProfilePane] = useState<'overview' | 'alerts' | 'safety'>('overview');
  const [handleInput, setHandleInput] = useState('');
  const [modHandle, setModHandle] = useState('');
  const [reportReason, setReportReason] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const queuedSheet = useRef<'quests' | 'guide' | undefined>(undefined);
  const handoffTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => {
    if (handoffTimer.current) clearTimeout(handoffTimer.current);
  }, []);

  function flushQueuedSheet() {
    if (handoffTimer.current) {
      clearTimeout(handoffTimer.current);
      handoffTimer.current = undefined;
    }
    const next = queuedSheet.current;
    queuedSheet.current = undefined;
    if (next === 'quests') setQuestsOpen(true);
    else if (next === 'guide') setGuideOpen(true);
  }

  function handoffFromProfile(next: 'quests' | 'guide') {
    queuedSheet.current = next;
    setProfileOpen(false);
    if (handoffTimer.current) clearTimeout(handoffTimer.current);
    handoffTimer.current = setTimeout(flushQueuedSheet, Platform.OS === 'ios' ? 350 : 180);
  }

  const online = state.mode === 'server' && state.connection === 'online';
  const profile = state.server?.profile;
  const suncoins = selectSuncoins(state);
  const dewdrops = profile ? profile.balances.promoDewdrops + profile.balances.purchasedDewdrops : 0;
  const discoveries = useMemo(() => {
    const id = state.server?.accountId;
    return id ? (readAlmanac(storage, id)?.discoveries.length ?? 0) : 0;
  }, [state.server?.accountId, state.server?.snapshot.cursor]);
  const rank = useMemo(() => computeBotanistRank({
    harvests: profile?.harvests ?? state.demo.trophies.length,
    contracts: profile?.contracts ?? 0,
    activeDays: profile?.activeDays ?? 1,
    discoveries,
  }), [profile?.harvests, profile?.contracts, profile?.activeDays, state.demo.trophies.length, discoveries]);

  const handleLabel = profile?.handle ? `@${profile.handle}` : 'Gardener';

  async function saveHandle() {
    const trimmed = handleInput.trim();
    if (!online || busy || !handlePattern.test(trimmed)) return;
    setBusy(true);
    setStatusMsg('');
    try {
      await api.request('/v1/profile/handle', raw => text(object(raw).handle), { method: 'POST', body: { handle: trimmed } });
      await gardenStore.getState().sync();
      setStatusMsg(`Handle updated to @${trimmed}.`);
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : 'Couldn’t save handle.');
    } finally {
      setBusy(false);
    }
  }

  async function togglePrivacy() {
    if (!online || !profile || busy) return;
    setBusy(true);
    setStatusMsg('');
    try {
      const enabled = await api.request('/v1/moderation/privacy', raw => boolean(object(raw).privacyEnabled),
        { method: 'POST', body: { enabled: !profile.privacyEnabled } });
      await gardenStore.getState().sync();
      setStatusMsg(enabled ? 'Privacy mode on.' : 'Privacy mode off.');
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : 'Couldn’t update privacy.');
    } finally {
      setBusy(false);
    }
  }

  const cleanHandle = modHandle.trim().replace(/^@+/, '');

  async function runModeration(action: 'report' | 'block' | 'unblock') {
    const target = cleanHandle;
    if (!online || busy || !handlePattern.test(target)) return;
    setBusy(true);
    setStatusMsg('');
    try {
      if (action === 'report') {
        const res = await api.request('/v1/moderation/report', raw => {
          const data = object(raw);
          return { due: integer(data.dueAtMs) };
        }, { method: 'POST', body: { targetType: 'handle', targetId: target, reason: reportReason.trim() } });
        setStatusMsg(`Report received. Review by ${new Date(res.due).toLocaleDateString()}.`);
        setReportReason('');
      } else {
        const blocked = await api.request(`/v1/moderation/${action}`, raw => boolean(object(raw).blocked),
          { method: 'POST', body: { targetHandle: target } });
        setStatusMsg(blocked ? `Blocked @${target}.` : `Unblocked @${target}.`);
      }
    } catch (error) {
      setStatusMsg(error instanceof Error ? error.message : 'Safety action failed.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <View style={styles.bar}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Gardener profile, ${handleLabel}, Rank ${rank.rank}`}
        onPress={() => { setProfilePane('overview'); setHandleInput(profile?.handle ?? ''); setStatusMsg(''); setProfileOpen(true); }}
        style={({ pressed }) => [styles.identity, pressed && styles.pressed]}>
        <View style={styles.crest}>
          <Icon name="leaf" size={15} color={colors.gold} />
        </View>
        <View style={styles.nameBlock}>
          <View style={styles.nameLine}>
            <Text numberOfLines={1} style={styles.handle}>{handleLabel}</Text>
            <View style={styles.rankPill}>
              <Text style={styles.rankText}>Rk {rank.rank}</Text>
            </View>
            {!online && <View style={styles.offlinePill} accessibilityLabel="Offline demo mode">
              <Text style={styles.offlineText}>Offline</Text>
            </View>}
          </View>
          <View style={styles.xpTrack}>
            <View style={[styles.xpFill, { width: `${Math.max(8, Math.round(rank.progress * 100))}%` }]} />
          </View>
        </View>
      </Pressable>

      <View style={styles.right}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${suncoins.toLocaleString()} Suncoins`}
          onPress={() => router.push('/(tabs)/shop')}
          style={({ pressed }) => [styles.currencyPill, pressed && styles.pressed]}>
          <Text style={styles.glyphGold}><CurrencyGlyph kind="suncoins" /></Text>
          <RollingCounter value={suncoins} />
        </Pressable>

        <Pressable accessibilityRole="button" accessibilityLabel={`${dewdrops.toLocaleString()} Dewdrops, open Shop`}
          onPress={() => router.push('/store')}
          style={({ pressed }) => [styles.currencyPill, styles.dropPill, pressed && styles.pressed]}>
          <Text style={styles.glyphDrop}><CurrencyGlyph kind="dewdrops" /></Text>
          <RollingCounter value={dewdrops} />
          <View style={styles.plus}>
            <Text style={styles.plusText}>+</Text>
          </View>
        </Pressable>

        <Pressable accessibilityRole="button" accessibilityLabel={`Inbox and daily quests${badges.inboxCount > 0 ? `, ${badges.inboxCount} waiting` : ''}`}
          onPress={() => setQuestsOpen(true)}
          style={({ pressed }) => [styles.inboxBtn, pressed && styles.pressed]}>
          <Icon name="alert" size={18} color={badges.inboxCount > 0 ? colors.gold : colors.text} />
          {badges.inboxCount > 0 && <View style={styles.badgeDot}>
            <Text style={styles.badgeCount}>{badges.inboxCount}</Text>
          </View>}
        </Pressable>
      </View>
    </View>

    <Sheet visible={profileOpen} title={profilePane === 'alerts' ? 'Alerts & Quiet Hours' : profilePane === 'safety' ? 'Player Safety' : 'Gardener Profile'}
      onClose={() => setProfileOpen(false)} onDismiss={flushQueuedSheet} scrollCue>
      {statusMsg ? <Notice>{statusMsg}</Notice> : null}
      {profilePane === 'overview' && <>
        <Surface tone="raised" style={styles.profileCard}>
          <View style={styles.profileRow}>
            <View style={styles.profileCrest}><Icon name="leaf" size={24} color={colors.gold} /></View>
            <View style={styles.flex}>
              <Body style={styles.profileName}>{handleLabel}</Body>
              <Label style={styles.rankSub}>Rank {rank.rank} · {rank.title}</Label>
            </View>
            {!online && <Badge label="Offline" tone="neutral" />}
          </View>
          <View style={styles.bigXpTrack}>
            <View style={[styles.xpFill, { width: `${Math.max(5, Math.round(rank.progress * 100))}%` }]} />
          </View>
          <Body muted style={styles.small}>
            {rank.intoTier} / {rank.tierSpan} XP · {profile?.harvests ?? state.demo.trophies.length} harvests · {profile?.contracts ?? 0} contracts · {discoveries} Almanac recipes
          </Body>
        </Surface>

        {online && <Surface style={styles.profileCard}>
          <Label>Botanist Handle</Label>
          <View style={styles.handleRow}>
            <TextInput value={handleInput} onChangeText={setHandleInput} autoCapitalize="none" autoCorrect={false}
              maxLength={20} placeholder="Choose handle" placeholderTextColor={colors.muted} style={styles.input} />
            <Button compact variant="quiet" label="Dice" onPress={() => setHandleInput(randomBotanicalHandle())} />
          </View>
          <Button compact variant="secondary" label={profile?.handle ? 'Update handle' : 'Claim handle'}
            disabled={busy || !handlePattern.test(handleInput.trim()) || handleInput.trim() === profile?.handle}
            onPress={() => void saveHandle()} />
        </Surface>}

        <View style={styles.menuGrid}>
          <Button fill compact variant="secondary" icon="gift" label="Welcome & Quests"
            onPress={() => handoffFromProfile('quests')} />
          <Button fill compact variant="secondary" icon="leaf" label="Field Guide"
            onPress={() => handoffFromProfile('guide')} />
        </View>
        <View style={styles.menuGrid}>
          <Button fill compact variant="secondary" icon="settings" label="Settings"
            onPress={() => { setProfileOpen(false); router.push('/settings'); }} />
          <Button fill compact variant="secondary" icon="alert" label="Alerts"
            onPress={() => { setStatusMsg(''); setProfilePane('alerts'); }} />
        </View>
        <Button compact variant="quiet" icon="shield" label="Player Safety & Privacy"
          onPress={() => { setStatusMsg(''); setProfilePane('safety'); }} />
      </>}

      {profilePane === 'alerts' && <>
        <Button compact variant="quiet" icon="back" label="Back to Profile" onPress={() => setProfilePane('overview')} />
        <AlertPreferences />
      </>}

      {profilePane === 'safety' && <>
        <Button compact variant="quiet" icon="back" label="Back to Profile" onPress={() => setProfilePane('overview')} />
        <Body muted style={styles.small}>We review every report within {moderationHours} hours.</Body>
        <TextInput value={modHandle} onChangeText={setModHandle} autoCapitalize="none" autoCorrect={false}
          placeholder="Player handle" placeholderTextColor={colors.muted} maxLength={21} style={styles.input} />
        <TextInput value={reportReason} onChangeText={setReportReason} placeholder="Reason for report"
          placeholderTextColor={colors.muted} maxLength={500} multiline style={styles.input} />
        <Button compact label="Submit report" disabled={!online || busy || !handlePattern.test(cleanHandle) || !reportReason.trim()}
          onPress={() => void runModeration('report')} />
        <View style={styles.menuGrid}>
          <Button fill compact variant="secondary" label="Block" disabled={!online || busy || !handlePattern.test(cleanHandle)}
            onPress={() => void runModeration('block')} />
          <Button fill compact variant="quiet" label="Unblock" disabled={!online || busy || !handlePattern.test(cleanHandle)}
            onPress={() => void runModeration('unblock')} />
        </View>
        <Button compact variant="quiet" label={profile?.privacyEnabled ? 'Turn privacy mode off' : 'Turn privacy mode on'}
          disabled={!online || !profile || busy} onPress={() => void togglePrivacy()} />
        <Button compact variant="quiet" label={`Contact ${MODERATION_EMAIL}`}
          onPress={() => void Linking.openURL(`mailto:${MODERATION_EMAIL}`).catch(() => undefined)} />
      </>}
    </Sheet>

    <DailyQuestsSheet visible={questsOpen} onClose={() => setQuestsOpen(false)} />
    <GuideSheet visible={guideOpen} onClose={() => setGuideOpen(false)} />
  </>;
});

const styles = StyleSheet.create({
  bar: {
    height: 48, paddingHorizontal: space.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6,
    backgroundColor: colors.deep, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.brass,
  },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1, minWidth: 0, maxWidth: '48%' },
  crest: {
    width: 30, height: 30, borderRadius: 15, backgroundColor: colors.panel,
    borderWidth: 1, borderColor: colors.brass, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  nameBlock: { flex: 1, minWidth: 0, gap: 3 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  handle: { color: colors.text, fontFamily: fonts.label, fontSize: 13, flexShrink: 1, includeFontPadding: false },
  rankPill: {
    paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4,
    backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brass, flexShrink: 0,
  },
  rankText: { color: colors.gold, fontFamily: fonts.label, fontSize: 10, letterSpacing: 0.4, includeFontPadding: false },
  offlinePill: {
    paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4,
    backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, flexShrink: 0,
  },
  offlineText: { color: colors.muted, fontFamily: fonts.label, fontSize: 10, letterSpacing: 0.4, includeFontPadding: false },
  xpTrack: { height: 3, borderRadius: 2, backgroundColor: colors.obsidian, overflow: 'hidden' },
  xpFill: { height: '100%', backgroundColor: colors.gold },
  right: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 },
  currencyPill: {
    height: 30, paddingHorizontal: 8, borderRadius: 15, flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  dropPill: { paddingRight: 4, borderColor: colors.brass },
  glyphGold: { color: colors.gold, fontSize: 13 },
  glyphDrop: { color: colors.water, fontSize: 13 },
  plus: {
    width: 18, height: 18, borderRadius: 9, backgroundColor: colors.gold,
    alignItems: 'center', justifyContent: 'center', marginLeft: 1,
  },
  plusText: { color: colors.obsidian, fontFamily: fonts.label, fontSize: 13, lineHeight: 15, includeFontPadding: false },
  inboxBtn: {
    width: 34, height: 34, borderRadius: 17, backgroundColor: colors.panel,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, alignItems: 'center', justifyContent: 'center',
  },
  badgeDot: {
    position: 'absolute', top: -2, right: -2, minWidth: 16, height: 16, borderRadius: 8, paddingHorizontal: 3,
    backgroundColor: colors.crimson, borderWidth: 1, borderColor: colors.obsidian, alignItems: 'center', justifyContent: 'center',
  },
  badgeCount: { color: colors.text, fontFamily: fonts.label, fontSize: 10, includeFontPadding: false },
  pressed: { opacity: 0.75 },
  profileCard: { padding: space.sm, gap: space.xs, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  profileCrest: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: colors.deep, borderWidth: 1.5, borderColor: colors.gold,
    alignItems: 'center', justifyContent: 'center',
  },
  flex: { flex: 1, minWidth: 0 },
  profileName: { fontSize: 20, color: colors.text },
  rankSub: { fontSize: 12, color: colors.gold },
  bigXpTrack: { height: 6, borderRadius: 3, backgroundColor: colors.obsidian, overflow: 'hidden' },
  small: { fontSize: 14, lineHeight: 19 },
  handleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  input: {
    flex: 1, minHeight: 44, backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
    borderRadius: 6, color: colors.text, fontFamily: fonts.body, fontSize: 16, paddingHorizontal: 10,
  },
  menuGrid: { flexDirection: 'row', gap: space.xs },
});
