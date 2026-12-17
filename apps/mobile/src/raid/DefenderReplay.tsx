import { RAID } from '@bloomshock/engine';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { colors } from '../theme';
import { Body, Button, Label } from '../ui';
import type { RaidReplay } from './controller';

export function DefenderReplay({ replay, autoplay = false }: { replay: RaidReplay; autoplay?: boolean }) {
  const [start, setStart] = useState<number | null>(() => autoplay ? Date.now() : null);
  const [now, setNow] = useState(Date.now);
  const duration = RAID.replaySeconds * 1_000;
  const elapsed = start === null ? 0 : Math.min(duration, Math.max(0, now - start));
  const visible = start !== null;
  useEffect(() => {
    if (start === null) return;
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time - start >= duration) clearInterval(timer);
    }, 100);
    return () => clearInterval(timer);
  }, [start, duration]);
  const cutCount = Math.floor(elapsed * (replay.cuts.length + 1) / duration);
  return <View style={styles.frame}>
    <Label>Defender replay · {RAID.replaySeconds}s</Label>
    {visible && <>
      <View style={styles.vines}>{Array.from({ length: RAID.vines.real + RAID.vines.decoy + RAID.vines.trap }, (_, slot) => (
        <View key={slot} style={styles.vine}><Label>{replay.cuts.slice(0, cutCount).includes(slot)
          ? replay.cutOutcomes?.[replay.cuts.indexOf(slot)] ?? 'Cut' : '│'}</Label></View>
      ))}</View>
      <View style={styles.track}><View style={[styles.progress, { width: (100 * elapsed / duration + '%') as `${number}%` }]} /></View>
      <Body>{elapsed >= duration ? replay.trapped ? 'Trap sprung · haul forfeited' : 'Raid resolved'
        : cutCount ? 'Cut ' + Math.min(cutCount, replay.cuts.length) : 'The attacker approaches'}</Body>
    </>}
    {(!visible || elapsed >= duration) && <Button label={visible ? 'Replay again' : 'Watch ' + RAID.replaySeconds + 's replay'}
      variant="secondary" onPress={() => { const time = Date.now(); setNow(time); setStart(time); }} />}
  </View>;
}

const styles = StyleSheet.create({
  frame: { gap: 10, padding: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  vines: { flexDirection: 'row', gap: 6 },
  vine: { flex: 1, height: 46, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel },
  track: { height: 2, backgroundColor: colors.trace },
  progress: { backgroundColor: colors.gold, height: 2 },
});
