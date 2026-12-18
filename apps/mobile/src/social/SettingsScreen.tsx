import { RAID, editQuietHours, type QuietHours } from '@bloomshock/engine';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Switch, View } from 'react-native';
import { openAdPrivacyOptions, requiresAdPrivacyOptions } from '../ads/native-adapter';
import { logoutRevenueCat } from '../billing/revenuecat';
import { updateDevicePreferences, useDevicePreferences } from '../conservatory/preferences';
import { api, gardenStore, posthog, useGarden } from '../game/native-store';
import { DAY_MS } from '../game/weather';
import { MODERATION_EMAIL, WEB_BASE_URL } from '../links/web-url';
import { ApiError, ApiProtocolError, record } from '../net/api';
import { attributionConsentKey, installMeasurementAllowed, installMeasurementEnabled } from '../net/attribution';
import { queryClient } from '../net/query';
import { storage } from '../platform/native-storage';
import { isAppleOAuthAvailable, requestAppleIdToken, requestGoogleIdToken, type OAuthProvider } from '../platform/oauth';
import { otaUpdates } from '../platform/ota';
import { useGpuBenchmark, gpuTarget } from '../renderer/gpu';
import { AlertPreferences } from '../social/AlertPreferences';
import { Body, Button, Label, Notice, Panel, Screen, Title } from '../ui';
import { colors, fonts } from '../theme';

type VolumeKey = 'masterVolume' | 'sfxVolume' | 'ambienceVolume';
const developerBuild = typeof __DEV__ !== 'undefined' && __DEV__;

function VolumeControl({ label, setting }: { label: string; setting: VolumeKey }) {
  const value = useDevicePreferences(state => Math.round(state[setting] * 100));
  const adjust = (step: number) => {
    const current = Math.round(useDevicePreferences.getState()[setting] * 10);
    updateDevicePreferences({ [setting]: (current + step) / 10 });
  };
  return <View style={styles.toggle}>
    <View accessible accessibilityRole="adjustable" accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: value, text: value + '%' }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'increment') adjust(1);
        if (nativeEvent.actionName === 'decrement') adjust(-1);
      }} style={[styles.fill, styles.volumeLabel]}>
      <Body>{label}</Body>
      <Label>{value}%</Label>
    </View>
    <Pressable accessibilityRole="button" accessibilityLabel={'Decrease ' + label.toLowerCase()}
      accessibilityState={{ disabled: value === 0 }} disabled={value === 0} style={styles.volumeButton} onPress={() => adjust(-1)}>
      <Body muted={value === 0}>{'\u2212'}</Body>
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={'Increase ' + label.toLowerCase()}
      accessibilityState={{ disabled: value === 100 }} disabled={value === 100} style={styles.volumeButton} onPress={() => adjust(1)}>
      <Body muted={value === 100}>+</Body>
    </Pressable>
  </View>;
}

function clock12h(minute: number) {
  const wrapped = ((minute % 1440) + 1440) % 1440;
  const h24 = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

function durationLabel(minutes: number) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function relativeUnlock(targetMs: number, nowMs: number) {
  const remainingMs = Math.max(0, targetMs - nowMs);
  const days = Math.ceil(remainingMs / DAY_MS);
  if (days >= 2) return `in ${days} days`;
  const hours = Math.ceil(remainingMs / 3_600_000);
  if (hours >= 2) return `in ${hours} hours`;
  return 'soon';
}

export default function SettingsRoute() {
  const router = useRouter();
  const online = useGarden(state => state.mode === 'server');
  const signedIn = useGarden(state => state.connection !== 'connecting' && api.authenticated);
  const accountId = useGarden(state => state.server?.accountId);
  const profile = useGarden(state => state.server?.profile);
  const local = useGarden(state => state.demo.quietHours);
  const now = useGarden(state => state.nowMs);
  const preferences = useDevicePreferences();
  const benchmark = useGpuBenchmark();
  const [diagnostics, setDiagnostics] = useState(false);
  const [measureInstalls, setMeasureInstalls] = useState(() => installMeasurementEnabled(storage));
  const [startMinute, setStartMinute] = useState<number>();
  const [endMinute, setEndMinute] = useState<number>();
  const [privacy, setPrivacy] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [showAdPrivacyOptions, setShowAdPrivacyOptions] = useState(false);
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [message, setMessage] = useState('');
  const saving = useRef(false);
  const { adsEnabled } = useSyncExternalStore(posthog.subscribeFlags, posthog.remoteFlags, posthog.remoteFlags);
  const ota = useSyncExternalStore(otaUpdates.subscribe, otaUpdates.snapshot, otaUpdates.snapshot);
  const linkedProviders = profile?.linkedProviders ?? [];
  const googleLinked = linkedProviders.includes('google');
  const appleLinked = linkedProviders.includes('apple');
  const clock = profile?.quietHours;
  const quiet: QuietHours = online && clock ? {
    startMinute: clock.startMinute, durationMinutes: clock.durationMinutes,
    ...(clock.editedAtMs === null ? {} : { editedAt: clock.editedAtMs }),
  } : local;
  const activeStart = startMinute ?? quiet.startMinute;
  const savedEnd = (quiet.startMinute + quiet.durationMinutes) % 1440;
  const activeEnd = endMinute ?? savedEnd;
  const maxMinutes = RAID.quietHours.maxHours * 60;
  const activeDuration = ((activeEnd - activeStart) + 1440) % 1440 || 1440;
  const clampedDuration = Math.max(60, Math.min(maxMinutes, activeDuration));
  const changed = startMinute !== undefined || endMinute !== undefined;
  const nextEdit = (quiet.editedAt ?? -Infinity) + RAID.quietHours.editCooldownDays * DAY_MS;
  const canEdit = nextEdit <= now;
  const stepStart = (delta: number) => {
    const nextStart = ((activeStart + delta) + 1440) % 1440;
    setStartMinute(nextStart);
    setEndMinute((nextStart + clampedDuration) % 1440);
  };
  const stepEnd = (delta: number) => {
    const nextDuration = Math.max(60, Math.min(maxMinutes, clampedDuration + delta));
    setStartMinute(activeStart);
    setEndMinute((activeStart + nextDuration) % 1440);
  };
  useEffect(() => setPrivacy(undefined), [profile?.id, profile?.privacyEnabled]);
  useEffect(() => {
    let mounted = true;
    void isAppleOAuthAvailable().then(available => { if (mounted) setAppleAvailable(available); }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    if (!adsEnabled) {
      setShowAdPrivacyOptions(false);
      return;
    }
    let mounted = true;
    void requiresAdPrivacyOptions().then(required => { if (mounted) setShowAdPrivacyOptions(required); }).catch(() => undefined);
    return () => { mounted = false; };
  }, [adsEnabled]);

  function run(task: () => Promise<void>, onError?: (message: string) => void) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setMessage('');
    void task().catch(error => {
      const message = error instanceof Error ? error.message : 'Couldn’t save your settings.';
      setMessage(message);
      onError?.(message);
    })
      .finally(() => { setBusy(false); saving.current = false; });
  }

  function saveQuiet() {
    run(async () => {
      const time = gardenStore.getState().nowMs;
      const utcOffsetMinutes = online ? clock?.utcOffsetMinutes ?? -new Date().getTimezoneOffset() : -new Date().getTimezoneOffset();
      const next = editQuietHours(quiet, activeStart, clampedDuration, time, utcOffsetMinutes);
      await gardenStore.getState().dispatch({ type: 'setQuietHours', startMinute: next.startMinute,
        durationMinutes: next.durationMinutes, utcOffsetMinutes });
      setStartMinute(undefined);
      setEndMinute(undefined);
      setMessage('Quiet Hours saved.');
    });
  }

  function togglePrivacy(enabled: boolean) {
    if (!online) return;
    run(async () => {
      const actual = await api.request('/v1/moderation/privacy', value => {
        const data = record(value);
        if (typeof data?.privacyEnabled !== 'boolean') throw new ApiProtocolError();
        return data.privacyEnabled;
      }, { method: 'POST', body: { enabled } });
      setPrivacy(actual);
      await gardenStore.getState().sync();
    });
  }

  function linkProvider(provider: OAuthProvider) {
    const name = provider === 'apple' ? 'Apple' : 'Google';
    run(async () => {
      posthog.capture('oauth_action', { action: 'link', provider, outcome: 'started' });
      try {
        const credential = provider === 'apple' ? await requestAppleIdToken() : await requestGoogleIdToken();
        if (!credential) {
          posthog.capture('oauth_action', { action: 'link', provider, outcome: 'cancelled' });
          return;
        }
        try {
          await api.linkOAuth(provider, credential.idToken, credential.nonce);
        } catch (error) {
          if (error instanceof ApiError && error.code === 'OAUTH_ALREADY_LINKED') {
            posthog.capture('oauth_action', { action: 'link', provider, outcome: 'failed' });
            setMessage(`That ${name} account is already linked to another garden. Use Sign in with ${name} below to switch to that garden.`);
            return;
          }
          throw error;
        }
        await gardenStore.getState().sync();
        posthog.capture('oauth_action', { action: 'link', provider, outcome: 'succeeded' });
        setMessage(`${name} account linked. Your garden is backed up.`);
      } catch (error) {
        posthog.capture('oauth_action', { action: 'link', provider, outcome: 'failed' });
        throw error;
      }
    });
  }

  function confirmUnlinkProvider(provider: OAuthProvider) {
    const name = provider === 'apple' ? 'Apple' : 'Google';
    Alert.alert(`Unlink ${name} account?`, `This device stays signed in, but you won’t be able to restore your garden with ${name} unless you link it again.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: `Unlink ${name}`, style: 'destructive', onPress: () => run(async () => {
        posthog.capture('oauth_action', { action: 'unlink', provider, outcome: 'started' });
        try {
          await api.unlinkOAuth(provider);
          await gardenStore.getState().sync();
          posthog.capture('oauth_action', { action: 'unlink', provider, outcome: 'succeeded' });
          setMessage(`${name} account unlinked.`);
        } catch (error) {
          posthog.capture('oauth_action', { action: 'unlink', provider, outcome: 'failed' });
          throw error;
        }
      }) },
    ]);
  }

  function confirmRestoreProvider(provider: OAuthProvider) {
    const name = provider === 'apple' ? 'Apple' : 'Google';
    Alert.alert('Restore backed-up garden?', 'This switches this device to the garden linked to your account.', [
      { text: 'Cancel', style: 'cancel' },
      { text: `Sign in with ${name}`, onPress: () => run(async () => {
        posthog.capture('oauth_action', { action: 'restore', provider, outcome: 'started' });
        try {
          const credential = provider === 'apple' ? await requestAppleIdToken() : await requestGoogleIdToken();
          if (!credential) {
            posthog.capture('oauth_action', { action: 'restore', provider, outcome: 'cancelled' });
            return;
          }
          await gardenStore.getState().signInWithOAuth(provider, credential.idToken, credential.nonce);
          posthog.capture('oauth_action', { action: 'restore', provider, outcome: 'succeeded' });
          await logoutRevenueCat();
          queryClient.clear();
          setMessage('Backed-up garden restored.');
          router.replace('/');
        } catch (error) {
          posthog.capture('oauth_action', { action: 'restore', provider, outcome: 'failed' });
          throw error;
        }
      }) },
    ]);
  }

  function confirmAccountDeletion() {
    Alert.alert('Delete your account?', 'You’ll lose access to your garden, trophies and progress. This action is permanent.\n\n' +
      "Deleting your account doesn't cancel an App Store or Google Play subscription. Manage it in your store account.", [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete account', style: 'destructive', onPress: () => run(async () => {
        await gardenStore.getState().deleteAccount();
        posthog.reset();
        await logoutRevenueCat();
        queryClient.clear();
        const confirmation = 'Your Bloomshock account has been deleted.';
        setMessage(confirmation);
        Alert.alert('Account deleted', confirmation, [
          { text: 'OK', onPress: () => router.replace('/ftue') },
        ]);
      }, message => Alert.alert('Couldn’t delete your account', message)) },
    ]);
  }

  function openLink(url: string, failure: string) {
    void Linking.openURL(url).catch(() => setMessage(failure));
  }

  function toggleRow(label: string, value: boolean, change: (enabled: boolean) => void, disabled = false) {
    return <View key={label} style={styles.toggle}>
      <Body style={styles.fill}>{label}</Body>
      <Switch accessibilityLabel={label} value={value} onValueChange={change} disabled={disabled}
        trackColor={{ false: colors.trace, true: colors.emerald }} thumbColor={value ? colors.gold : colors.muted} />
    </View>;
  }

  return <Screen compact gutter={16} scrollFade onBack={() => router.canGoBack() ? router.back() : router.replace('/')}>
    <Title>Settings</Title>
    {message ? <Notice>{message}</Notice> : null}
    <Panel heading="Quiet Hours">
      <Body muted>Your raid beacon goes dark for up to {RAID.quietHours.maxHours} hours a day.
        Editable once every {RAID.quietHours.editCooldownDays} days.</Body>
      {!canEdit && <Body muted>Next edit available {relativeUnlock(nextEdit, now)}.</Body>}
      <View style={styles.timeRow}>
        <View style={styles.stepperCard}>
          <Label>Start</Label>
          <View style={styles.stepperRow}>
            <Pressable accessibilityRole="button" accessibilityLabel="Earlier start time" disabled={!canEdit || busy}
              style={[styles.stepBtn, (!canEdit || busy) && styles.stepDisabled]} onPress={() => stepStart(-30)}>
              <Body>{'\u2212'}</Body>
            </Pressable>
            <Body style={styles.stepValue}>{clock12h(activeStart)}</Body>
            <Pressable accessibilityRole="button" accessibilityLabel="Later start time" disabled={!canEdit || busy}
              style={[styles.stepBtn, (!canEdit || busy) && styles.stepDisabled]} onPress={() => stepStart(30)}>
              <Body>+</Body>
            </Pressable>
          </View>
        </View>
        <View style={styles.stepperCard}>
          <Label>End</Label>
          <View style={styles.stepperRow}>
            <Pressable accessibilityRole="button" accessibilityLabel="Earlier end time" disabled={!canEdit || busy || clampedDuration <= 60}
              style={[styles.stepBtn, (!canEdit || busy || clampedDuration <= 60) && styles.stepDisabled]} onPress={() => stepEnd(-30)}>
              <Body>{'\u2212'}</Body>
            </Pressable>
            <Body style={styles.stepValue}>{clock12h((activeStart + clampedDuration) % 1440)}</Body>
            <Pressable accessibilityRole="button" accessibilityLabel="Later end time" disabled={!canEdit || busy || clampedDuration >= maxMinutes}
              style={[styles.stepBtn, (!canEdit || busy || clampedDuration >= maxMinutes) && styles.stepDisabled]} onPress={() => stepEnd(30)}>
              <Body>+</Body>
            </Pressable>
          </View>
        </View>
      </View>
      <Body muted>{clock12h(activeStart)} – {clock12h((activeStart + clampedDuration) % 1440)} · {durationLabel(clampedDuration)} local time</Body>
      <Button label="Save Quiet Hours" disabled={busy || !canEdit || !changed} onPress={saveQuiet} />
    </Panel>
    <Panel heading="Alerts">
      {online ? <AlertPreferences showQuietHours={false} /> : <Body muted>Connect to manage push alerts.</Body>}
    </Panel>
    <Panel heading="Sound">
      {toggleRow('All sound', preferences.soundEnabled, soundEnabled => updateDevicePreferences({ soundEnabled }))}
      <VolumeControl label="Master volume" setting="masterVolume" />
      {toggleRow('Effects', preferences.sfxEnabled, sfxEnabled => updateDevicePreferences({ sfxEnabled }))}
      <VolumeControl label="Effects volume" setting="sfxVolume" />
      {toggleRow('Ambience', preferences.ambienceEnabled, ambienceEnabled => updateDevicePreferences({ ambienceEnabled }))}
      <VolumeControl label="Ambience volume" setting="ambienceVolume" />
      <Body muted>Sound follows your phone's silent and Do Not Disturb modes.</Body>
    </Panel>
    <Panel heading="Display and privacy">
      {toggleRow('Reduced motion', preferences.reducedMotion, enabled => updateDevicePreferences({ reducedMotion: enabled }))}
      {online ? toggleRow('Private profile', privacy ?? profile?.privacyEnabled ?? false, togglePrivacy, busy || !profile) :
        <Body muted>Connect to make your profile private.</Body>}
      {installMeasurementAllowed && toggleRow('Share install campaign', measureInstalls, enabled => {
        storage.set(attributionConsentKey, enabled ? '1' : '0');
        setMeasureInstalls(enabled);
        if (enabled) void gardenStore.getState().sync();
      })}
      {developerBuild && toggleRow('Show diagnostics', diagnostics, setDiagnostics)}
      {developerBuild && diagnostics && <>
        <Body muted>Graphics level {benchmark.tier} · up to {gpuTarget(benchmark.tier)} fps</Body>
        <Body muted>{benchmark.ramGb === null ? 'Memory unknown' : benchmark.ramGb.toFixed(1) + ' GB RAM'} · {
          benchmark.p95FrameMs === null ? 'Checking speed…' : benchmark.p95FrameMs.toFixed(2) + ' ms per frame'}</Body>
      </>}
    </Panel>
    <Panel heading="Account backup & sign-in">
      {googleLinked || appleLinked ? <View style={styles.badgeRow}>
        {googleLinked && <View style={styles.linkedPill}><Label style={styles.linkedPillLabel}>Linked: Google</Label></View>}
        {appleLinked && <View style={styles.linkedPill}><Label style={styles.linkedPillLabel}>Linked: Apple</Label></View>}
      </View> : <Body muted>Guest account — link Google or Apple so a phone reset or new device never loses your garden.</Body>}
      {online && <>
        {googleLinked
          ? <Button label="Unlink Google" variant="quiet" disabled={busy} onPress={() => confirmUnlinkProvider('google')} />
          : <Button label="Link Google account" variant="secondary" disabled={busy} onPress={() => linkProvider('google')} />}
        {appleAvailable && (appleLinked
          ? <Button label="Unlink Apple" variant="quiet" disabled={busy} onPress={() => confirmUnlinkProvider('apple')} />
          : <Button label="Link Apple account" variant="secondary" disabled={busy} onPress={() => linkProvider('apple')} />)}
      </>}
      <View style={styles.restoreSection}>
        <Label>Restore existing garden</Label>
        {online ? <>
          <Button label="Sign in with Google" variant="secondary" disabled={busy} onPress={() => confirmRestoreProvider('google')} />
          {appleAvailable && <Button label="Sign in with Apple" variant="secondary" disabled={busy} onPress={() => confirmRestoreProvider('apple')} />}
        </> : <Body muted>Connect to restore a backed-up garden.</Body>}
      </View>
    </Panel>
    <Panel heading="Account and legal">
      {accountId && <View>
        <Label>Account ID</Label>
        <Body selectable>{accountId}</Body>
      </View>}
      <Button label="Privacy Policy" variant="quiet" onPress={() =>
        openLink(WEB_BASE_URL + '/privacy', 'Could not open the Privacy Policy.')} />
      <Button label="Terms of Service" variant="quiet" onPress={() => openLink(WEB_BASE_URL + '/terms', 'Could not open the Terms.')} />
      {adsEnabled && showAdPrivacyOptions && <Button label="Ad privacy choices" variant="quiet" disabled={busy}
        onPress={() => run(openAdPrivacyOptions)} />}
      <Button label={MODERATION_EMAIL} variant="quiet" onPress={() =>
        openLink('mailto:' + MODERATION_EMAIL, 'Open your email app to contact ' + MODERATION_EMAIL + '.')} />
      {ota.ready ? (
        <Button label={ota.applying ? 'Restarting to update…' : 'New update ready · Press to update'}
          disabled={ota.applying} onPress={() => { void otaUpdates.apply(); }} />
      ) : ota.supported ? (
        <Button label={ota.checking ? 'Checking for updates…' : 'Check for updates'} variant="quiet"
          disabled={ota.checking} onPress={() => {
            void otaUpdates.check(true).then(res => {
              if (res === 'up_to_date') setMessage('Bloomshock is up to date.');
              else if (res === 'ready') setMessage('New update ready — press Update to restart.');
              else if (res === 'error') setMessage('Could not check for updates right now.');
            });
          }} />
      ) : null}
      {signedIn && <Button label="Delete account" variant="danger" disabled={busy} onPress={confirmAccountDeletion} />}
    </Panel>
  </Screen>;
}

const styles = StyleSheet.create({
  toggle: { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 10 },
  volumeLabel: { minHeight: 48, justifyContent: 'center' },
  volumeButton: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderWidth: 1,
    borderColor: colors.trace, borderRadius: 6, backgroundColor: colors.deep },
  timeRow: { flexDirection: 'row', gap: 10 },
  stepperCard: { flex: 1, gap: 6, padding: 8, borderRadius: 6, backgroundColor: colors.obsidian,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  stepperRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4 },
  stepBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 5,
    borderWidth: 1, borderColor: colors.trace, backgroundColor: colors.deep },
  stepDisabled: { opacity: 0.4 },
  stepValue: { fontSize: 15, color: colors.gold, fontFamily: fonts.label, textAlign: 'center', flexShrink: 1 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  linkedPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 4, borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.success, backgroundColor: colors.deep },
  linkedPillLabel: { color: colors.success, fontSize: 12, letterSpacing: 1 },
  restoreSection: { gap: 8, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.trace },
  fill: { flex: 1 },
});
