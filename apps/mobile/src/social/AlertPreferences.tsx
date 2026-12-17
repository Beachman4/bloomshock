import { BELL_JAR, type QuietHours } from '@bloomshock/engine';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { StyleSheet, Switch, TextInput, View } from 'react-native';
import { api, gardenStore, useGarden } from '../game/native-store';
import { displayName } from '../renderer/species';
import { colors, fonts } from '../theme';
import { Body, Button, Label, Notice } from '../ui';
import {
  alertChannelLabels, alertChannels, alertWeather, decodeAlertPreferences, defaultQuietHours, quietHoursEdit, quietHoursRules, timeLabel,
} from './preferences';

type Preferences = ReturnType<typeof decodeAlertPreferences>;
type FilterChange = { channels?: Partial<Preferences['channels']>; filters?: Partial<Preferences['filters']>; hardcore?: boolean };

export function AlertPreferences({ showQuietHours = true }: { showQuietHours?: boolean }) {
  const offline = useGarden(state => state.mode === 'demo');
  const profile = useGarden(state => state.server?.profile);
  const online = useGarden(state => state.mode === 'server' && state.connection === 'online');
  const demoQuiet = useGarden(state => state.demo.quietHours);
  const demoOffset = useGarden(state => state.demo.utcOffsetMinutes);
  const [clockDraft, setClockDraft] = useState<{ start: string; end: string }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const inFlight = useRef(false);
  const queryClient = useQueryClient();
  const key = ['alert-preferences', profile?.id] as const;
  const settings = useQuery({ queryKey: key, enabled: online && !!profile,
    queryFn: ({ signal }) => api.request('/v1/push/preferences', decodeAlertPreferences, { signal }) });
  const prefs = settings.data;
  const current = profile?.quietHours;
  const quiet: QuietHours = offline ? demoQuiet : current ? {
    startMinute: current.startMinute, durationMinutes: current.durationMinutes,
    ...(current.editedAtMs === null ? {} : { editedAt: current.editedAtMs }),
  } : defaultQuietHours;
  const offset = offline ? demoOffset : current?.utcOffsetMinutes ?? -new Date().getTimezoneOffset();
  const clock = clockDraft ?? { start: timeLabel(quiet.startMinute), end: timeLabel(quiet.startMinute + quiet.durationMinutes) };

  async function run(work: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try { await work(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Settings could not be saved.'); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function change(update: FilterChange) {
    if (!online) return;
    void run(async () => {
      const next = await api.request('/v1/push/preferences', decodeAlertPreferences, { method: 'POST', body: update });
      queryClient.setQueryData(key, next);
    });
  }

  function saveQuiet() {
    void run(async () => {
      const state = gardenStore.getState();
      const next = quietHoursEdit(quiet, clock.start, clock.end, state.nowMs, offset);
      await state.dispatch({ type: 'setQuietHours', startMinute: next.startMinute, durationMinutes: next.durationMinutes });
      setClockDraft(undefined);
      setMessage('Quiet Hours saved.');
    });
  }

  function toggle(label: string, active: boolean, update: (value: boolean) => void) {
    return <View key={label} style={styles.row}>
      <Body style={styles.fill}>{label}</Body>
      <Switch value={active} onValueChange={update} disabled={!online || busy} accessibilityLabel={label}
        trackColor={{ false: colors.trace, true: colors.emerald }} thumbColor={active ? colors.gold : colors.muted} />
    </View>;
  }

  return <View style={styles.group}>
    <Label>Free alert filters</Label>
    <Body muted>Choose which updates reach your device. Local Quiet Hours control when raid beacons go dark.</Body>
    {!online && <Body muted>Connect to sync alert filters.</Body>}
    {online && settings.isPending && <Body muted>Loading alert preferences…</Body>}
    {settings.isError && <Notice>{settings.error.message}</Notice>}
    {prefs && <>
      {alertChannels.map(id => toggle(alertChannelLabels[id], prefs.channels[id], enabled => change({ channels: { [id]: enabled } })))}
      <Label>Weather</Label>
      {alertWeather.map(type => toggle(displayName(type), prefs.filters.weather.includes(type), value =>
        change({ filters: { weather: value ? [...prefs.filters.weather, type] : prefs.filters.weather.filter(entry => entry !== type) } })))}
      <Label>Bell Jar rarity</Label>
      {BELL_JAR.eligibleRarities.map(rarity => toggle(displayName(rarity), prefs.filters.bellJarRarities.includes(rarity), value =>
        change({ filters: { bellJarRarities: value ? [...prefs.filters.bellJarRarities, rarity] :
          prefs.filters.bellJarRarities.filter(entry => entry !== rarity) } })))}
      {toggle('Higher alert frequency', prefs.hardcore, hardcore => change({ hardcore }))}
    </>}
    {showQuietHours && <>
      <Label>Local Quiet Hours</Label>
      <Body muted>Default {quietHoursRules.start}–{quietHoursRules.end}. Up to {quietHoursRules.maxHours} hours in any rolling day, editable every {quietHoursRules.editCooldownDays} days.</Body>
      {quiet.editedAt !== undefined && <Body muted>Last edited {new Date(quiet.editedAt).toLocaleDateString()}.</Body>}
      <View style={styles.timeRow}>
        <View style={styles.fill}><Body>Start</Body>
          <TextInput accessibilityLabel="Quiet Hours start" style={styles.input} value={clock.start} maxLength={5}
            onChangeText={start => setClockDraft({ ...clock, start })} autoCorrect={false} />
        </View>
        <View style={styles.fill}><Body>End</Body>
          <TextInput accessibilityLabel="Quiet Hours end" style={styles.input} value={clock.end} maxLength={5}
            onChangeText={end => setClockDraft({ ...clock, end })} autoCorrect={false} />
        </View>
      </View>
      <Button label="Save Quiet Hours" variant="secondary" disabled={busy || !clockDraft || (!offline && !online)} onPress={saveQuiet} />
      {offline && <Body muted>Offline Quiet Hours apply to this garden.</Body>}
    </>}
    {message ? <Notice>{message}</Notice> : null}
  </View>;
}

const styles = StyleSheet.create({
  group: { gap: 10 },
  row: { minHeight: 48, alignItems: 'center', flexDirection: 'row', gap: 12, borderBottomColor: colors.trace,
    borderBottomWidth: StyleSheet.hairlineWidth },
  timeRow: { flexDirection: 'row', gap: 12 },
  fill: { flex: 1 },
  input: { minHeight: 48, backgroundColor: colors.panel, paddingHorizontal: 12, color: colors.text,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace, fontFamily: fonts.body, fontVariant: ['tabular-nums'], fontSize: 18 },
});
