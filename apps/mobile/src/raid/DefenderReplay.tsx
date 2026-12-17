import { RAID } from '@bloomshock/engine';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { raidCutCues } from '../audio/events';
import { useAudioFocus, useScreenAudio } from '../audio/useAudio';
import { colors } from '../theme';
import { Body, Button, Label } from '../ui';
import type { RaidReplay } from './controller';

const cutLabels = { real: 'Clean cut', decoy: 'Decoy', trap: 'Trap', cut: 'Cut' };

export function DefenderReplay({ replay, autoplay = false }: { replay: RaidReplay; autoplay?: boolean }) {
  const [start, setStart] = useState<number | null>(() => autoplay ? Date.now() : null);
  const [now, setNow] = useState(Date.now);
  const sound = useScreenAudio();
  const audible = useAudioFocus();
  const [listening, setListening] = useState(false);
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
  const heard = useRef({ count: 0, audible });
  useEffect(() => {
    if (!listening) return;
    const current = Math.min(replay.cuts.length, cutCount);
    const previous = heard.current;
    heard.current = { count: current, audible };
    if (!audible || !previous.audible || current <= previous.count) return;
    const trap = replay.cutOutcomes?.[current - 1] === 'trap' || (replay.trapped && current === replay.cuts.length);
    sound(raidCutCues(trap ? 'trap' : undefined));
  }, [cutCount, replay, listening, audible, sound]);
  return <View style={styles.frame}>
    <Label>Raid replay · {RAID.replaySeconds}s</Label>
    {visible && <>
      <View style={styles.vines}>{Array.from({ length: RAID.vines.real + RAID.vines.decoy + RAID.vines.trap }, (_, slot) => (
        <View key={slot} style={styles.vine}><Label>{replay.cuts.slice(0, cutCount).includes(slot)
          ? cutLabels[replay.cutOutcomes?.[replay.cuts.indexOf(slot)] ?? 'cut'] : '│'}</Label></View>
      ))}</View>
      <View style={styles.track}><View style={[styles.progress, { width: (100 * elapsed / duration + '%') as `${number}%` }]} /></View>
      <Body>{elapsed >= duration ? replay.trapped ? 'Trap sprung. Haul lost.' : 'Raid over'
        : cutCount ? 'Cut ' + Math.min(cutCount, replay.cuts.length) : 'Here they come'}</Body>
    </>}
    {(!visible || elapsed >= duration) && <Button label={visible ? 'Watch again' : 'Watch ' + RAID.replaySeconds + 's replay'}
      variant="secondary" onPress={() => {
        const time = Date.now();
        heard.current = { count: 0, audible };
        setListening(true);
        setNow(time);
        setStart(time);
      }} />}
  </View>;
}

const styles = StyleSheet.create({
  frame: { gap: 10, padding: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.trace },
  vines: { flexDirection: 'row', gap: 6 },
  vine: { flex: 1, height: 46, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.panel },
  track: { height: 2, backgroundColor: colors.trace },
  progress: { backgroundColor: colors.gold, height: 2 },
});
