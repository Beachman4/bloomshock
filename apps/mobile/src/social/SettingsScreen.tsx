import { RAID, WEATHER, editQuietHours, type QuietHours } from '@bloomshock/engine';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Switch, TextInput, View } from 'react-native';
import { openAdPrivacyOptions, requiresAdPrivacyOptions } from '../ads/native-adapter';
import { alertRarities, updateDevicePreferences, useDevicePreferences } from '../conservatory/preferences';
import { api, gardenStore, useGarden } from '../game/native-store';
import { DAY_MS } from '../game/weather';
import { MODERATION_EMAIL, WEB_BASE_URL } from '../links/web-url';
import { ApiProtocolError, record } from '../net/api';
import { attributionConsentKey, installMeasurementAllowed, installMeasurementEnabled } from '../net/attribution';
import { queryClient } from '../net/query';
import { storage } from '../platform/native-storage';
import { useGpuBenchmark, gpuTarget } from '../renderer/gpu';
import { displayName } from '../renderer/species';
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

function timeLabel(minute: number) {
  return String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
}

export default function SettingsRoute() {
  const router = useRouter();
  const online = useGarden(state => state.mode === 'server');
  const signedIn = useGarden(state => state.connection !== 'connecting' && api.authenticated);
  const profile = useGarden(state => state.server?.profile);
  const local = useGarden(state => state.demo.quietHours);
  const now = useGarden(state => state.nowMs);
  const preferences = useDevicePreferences();
  const benchmark = useGpuBenchmark();
  const [diagnostics, setDiagnostics] = useState(false);
  const [measureInstalls, setMeasureInstalls] = useState(() => installMeasurementEnabled(storage));
  const [start, setStart] = useState<string>();
  const [duration, setDuration] = useState<string>();
  const [privacy, setPrivacy] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [showAdPrivacyOptions, setShowAdPrivacyOptions] = useState(false);
  const [message, setMessage] = useState('');
  const saving = useRef(false);
  const clock = profile?.quietHours;
  const quiet: QuietHours = online && clock ? {
    startMinute: clock.startMinute, durationMinutes: clock.durationMinutes,
    ...(clock.editedAtMs === null ? {} : { editedAt: clock.editedAtMs }),
  } : local;
  const startInput = start ?? timeLabel(quiet.startMinute);
  const durationInput = duration ?? String(quiet.durationMinutes);
  const nextEdit = (quiet.editedAt ?? -Infinity) + RAID.quietHours.editCooldownDays * DAY_MS;
  const canEdit = nextEdit <= now;
  useEffect(() => setPrivacy(undefined), [profile?.id, profile?.privacyEnabled]);
  useEffect(() => {
    let mounted = true;
    void requiresAdPrivacyOptions().then(required => { if (mounted) setShowAdPrivacyOptions(required); }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);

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
      const match = /^(\d{1,2}):(\d{2})$/.exec(startInput.trim());
      const hours = Number(match?.[1]);
      const minutes = Number(match?.[2]);
      if (!match || hours > 23 || minutes > 59 || !/^\d+$/.test(durationInput.trim())) {
        throw new Error('Enter a start time like 23:00 and a length in minutes.');
      }
      const time = gardenStore.getState().nowMs;
      const utcOffsetMinutes = online ? clock?.utcOffsetMinutes ?? -new Date().getTimezoneOffset() : -new Date().getTimezoneOffset();
      const next = editQuietHours(quiet, hours * 60 + minutes, Number(durationInput), time, utcOffsetMinutes);
      await gardenStore.getState().dispatch({ type: 'setQuietHours', startMinute: next.startMinute,
        durationMinutes: next.durationMinutes, utcOffsetMinutes });
      setStart(undefined);
      setDuration(undefined);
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

  function confirmAccountDeletion() {
    Alert.alert('Delete your account?', 'You’ll lose access to your garden, trophies and progress. This action is permanent.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete account', style: 'destructive', onPress: () => run(async () => {
        await gardenStore.getState().deleteAccount();
        queryClient.clear();
        const confirmation = 'Your Bloomshock account has been deleted.';
        setMessage(confirmation);
        Alert.alert('Account deleted', confirmation);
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

  function localAlert(label: string, id: string) {
    return toggleRow(label, !preferences.mutedAlerts.includes(id), enabled => {
      const previous = useDevicePreferences.getState().mutedAlerts.filter(item => item !== id);
      updateDevicePreferences({ mutedAlerts: enabled ? previous : [...previous, id] });
    });
  }

  return <Screen compact gutter={16} scrollFade onBack={() => router.canGoBack() ? router.back() : router.replace('/')}>
    <Title>Settings</Title>
    {message ? <Notice>{message}</Notice> : null}
    <Panel heading="Quiet Hours">
      <Body muted>Your raid beacon goes dark for up to {RAID.quietHours.maxHours} hours in any 24.
        You can change this every {RAID.quietHours.editCooldownDays} days.</Body>
      {!canEdit && <Body muted>You can change this again {new Date(nextEdit).toLocaleString()}.</Body>}
      <View style={styles.timeRow}>
        <View style={styles.fill}>
          <Label>Start</Label>
          <TextInput accessibilityLabel="Quiet Hours start" editable={canEdit && !busy} style={styles.input}
            value={startInput} placeholder="23:00" maxLength={5} onChangeText={setStart} autoCorrect={false} />
        </View>
        <View style={styles.fill}>
          <Label>Length (min)</Label>
          <TextInput accessibilityLabel="Quiet Hours duration in minutes" editable={canEdit && !busy} style={styles.input}
            value={durationInput} maxLength={3} keyboardType="number-pad" onChangeText={setDuration} />
        </View>
      </View>
      <Body muted>{timeLabel(quiet.startMinute)}–{timeLabel((quiet.startMinute + quiet.durationMinutes) % 1440)} your time</Body>
      <Button label="Save Quiet Hours" disabled={busy || !canEdit || (start === undefined && duration === undefined)} onPress={saveQuiet} />
    </Panel>
    <Panel heading="Alerts">
      {online ? <AlertPreferences showQuietHours={false} /> : <>
        <Body muted>Saved on this device. Connect to get push alerts.</Body>
        <Label>Weather</Label>
        {Object.keys(WEATHER.odds).map(weather => localAlert(displayName(weather), 'weather:' + weather))}
      </>}
      <Label>Rarity</Label>
      {(online ? alertRarities.slice(0, 3) : alertRarities).map(rarity => localAlert(displayName(rarity), 'rarity:' + rarity))}
      {online && <Body muted>For now, rarity alerts only cover Mythic and Prismatic Bell Jar seeds.</Body>}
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
    <Panel heading="Account and legal">
      <Button label="Privacy Policy" variant="quiet" onPress={() =>
        openLink(WEB_BASE_URL + '/privacy', 'Could not open the Privacy Policy.')} />
      <Button label="Terms of Service" variant="quiet" onPress={() => openLink(WEB_BASE_URL + '/terms', 'Could not open the Terms.')} />
      {showAdPrivacyOptions && <Button label="Ad privacy choices" variant="quiet" disabled={busy}
        onPress={() => run(openAdPrivacyOptions)} />}
      <Button label={MODERATION_EMAIL} variant="quiet" onPress={() =>
        openLink('mailto:' + MODERATION_EMAIL, 'Open your email app to contact ' + MODERATION_EMAIL + '.')} />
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
  fill: { flex: 1 },
  input: { minHeight: 48, fontFamily: fonts.body, fontSize: 20, fontVariant: ['tabular-nums'], color: colors.text,
    backgroundColor: colors.obsidian, borderColor: colors.trace, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 10 },
});
