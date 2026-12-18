import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { api, useGarden } from '../game/native-store';
import { boolean, integer, object } from '../net/decode-fields';
import { colors, space, fonts } from '../theme';
import { Body, Button, Icon, Label, Notice, Sheet, Surface } from '../ui';
import { moderationHours } from './social';

const handlePattern = /^[A-Za-z0-9_]{3,20}$/;

export function cleanPlayerHandle(handle: string | null | undefined): string {
  return (handle ?? '').trim().replace(/^@+/, '');
}

export function isReportableHandle(
  handle: string | null | undefined,
  selfHandle?: string | null,
): handle is string {
  if (!handle) return false;
  const trimmed = handle.trim();
  if (!trimmed || /^\[NPC\]/i.test(trimmed)) return false;
  const clean = cleanPlayerHandle(trimmed);
  if (!handlePattern.test(clean)) return false;
  if (selfHandle && clean.toLowerCase() === cleanPlayerHandle(selfHandle).toLowerCase()) return false;
  return true;
}

export function SafetyIconButton({ handle, onPress }: { readonly handle: string; readonly onPress: (handle: string) => void }) {
  const clean = cleanPlayerHandle(handle);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Report or block @${clean}`}
      hitSlop={6}
      onPress={() => onPress(clean)}
      style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
    >
      <Icon name="shield" size={16} color={colors.brass} />
    </Pressable>
  );
}

export function PlayerSafetySheet({ handle, onClose, onDismiss }: {
  readonly handle: string | null;
  readonly onClose: () => void;
  readonly onDismiss?: () => void;
}) {
  const online = useGarden(state => state.mode === 'server' && state.connection === 'online');
  const [reason, setReason] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const target = cleanPlayerHandle(handle);
  const validTarget = handlePattern.test(target);

  useEffect(() => {
    setReason('');
    setStatus('');
    setBusy(false);
  }, [handle]);

  async function runAction(action: 'report' | 'block' | 'unblock') {
    if (!online || busy || !validTarget) return;
    if (action === 'report' && !reason.trim()) return;
    setBusy(true);
    setStatus('');
    try {
      if (action === 'report') {
        const res = await api.request('/v1/moderation/report', raw => {
          const data = object(raw);
          return { due: integer(data.dueAtMs) };
        }, { method: 'POST', body: { targetType: 'handle', targetId: target, reason: reason.trim() } });
        setStatus(`Report received. Review by ${new Date(res.due).toLocaleDateString()}.`);
        setReason('');
      } else {
        const blocked = await api.request(`/v1/moderation/${action}`, raw => boolean(object(raw).blocked),
          { method: 'POST', body: { targetHandle: target } });
        setStatus(blocked ? `Blocked @${target}.` : `Unblocked @${target}.`);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Safety action failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet visible={Boolean(handle)} title="Player Safety" onClose={onClose} {...(onDismiss ? { onDismiss } : {})}>
      {status !== '' && <Notice>{status}</Notice>}
      <Surface tone="raised" style={styles.targetCard}>
        <Label>Target Gardener</Label>
        <Body style={styles.targetHandle}>{target ? `@${target}` : '—'}</Body>
      </Surface>
      <Body muted style={styles.small}>
        We review every report within {moderationHours} hours.
      </Body>
      {!online && <Body muted style={styles.small}>Connect to report or block players.</Body>}
      <TextInput
        accessibilityLabel="Reason for report"
        value={reason}
        onChangeText={setReason}
        placeholder="Reason for report"
        placeholderTextColor={colors.muted}
        maxLength={500}
        multiline
        style={styles.input}
      />
      <Button
        compact
        label="Submit report"
        disabled={!online || busy || !validTarget || !reason.trim()}
        onPress={() => void runAction('report')}
      />
      <View style={styles.actions}>
        <Button
          fill
          compact
          variant="secondary"
          label="Block"
          disabled={!online || busy || !validTarget}
          onPress={() => void runAction('block')}
        />
        <Button
          fill
          compact
          variant="quiet"
          label="Unblock"
          disabled={!online || busy || !validTarget}
          onPress={() => void runAction('unblock')}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  iconBtn: {
    width: 34, height: 34, borderRadius: 6, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
    backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  pressed: { opacity: 0.75 },
  targetCard: {
    padding: space.sm, gap: 2, borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
  },
  targetHandle: { fontSize: 19, color: colors.gold },
  small: { fontSize: 14, lineHeight: 19 },
  input: {
    minHeight: 72, backgroundColor: colors.deep, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace,
    borderRadius: 6, color: colors.text, fontFamily: fonts.body, fontSize: 16, paddingHorizontal: 10, paddingVertical: 8,
    textAlignVertical: 'top',
  },
  actions: { flexDirection: 'row', gap: space.xs },
});
