import type { GardenStormPayload } from '@bloomshock/engine';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cascadeEffects, cascadeNote, type CascadeEffect } from '../audio/events';
import type { useScreenAudio } from '../audio/useAudio';
import { cascadeHaptic, heartbeatHaptic, shatterHaptic } from '../platform/haptics';
import type { CanvasStrike } from '../renderer/types';
import { cascadeFrame, cascadeMoments, planCascade, type CascadePlan } from './cascade';

const lingerMs = 1_600;
const reducedLingerMs = 2_600;

/** Plays one storm at a time. A newer storm replaces the one on screen. */
export function useCascade({ reducedMotion, audible, sound }: {
  reducedMotion: boolean; audible: boolean; sound: ReturnType<typeof useScreenAudio>;
}) {
  const [run, setRun] = useState<{ storm: GardenStormPayload; plan: CascadePlan; linger: number }>();
  const [elapsed, setElapsed] = useState(0);
  const finish = useRef<(() => void) | undefined>(undefined);
  const live = useRef({ audible, sound });
  live.current = { audible, sound };

  const start = useCallback((storm: GardenStormPayload, shelled: ReadonlySet<number>) => {
    const plan = planCascade(storm, { reducedMotion, shelled });
    if (!plan.steps.length) return;
    setElapsed(0);
    setRun({ storm, plan, linger: reducedMotion ? reducedLingerMs : lingerMs });
  }, [reducedMotion]);

  useEffect(() => {
    if (!run) return;
    const { plan, linger } = run;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const cancels: (() => void)[] = [];
    const ringing: (() => void)[] = [];
    const effects = cascadeEffects(plan);
    const played = new Set<CascadeEffect>();
    const fire = (effect: CascadeEffect) => {
      played.add(effect);
      if (effect.hush) ringing.splice(0).forEach(stop => stop());
      if (!live.current.audible) return;
      const stop = live.current.sound(effect.cues, 0, 0);
      if (stop) ringing.push(stop);
      if (effect.shatter) cancels.push(shatterHaptic());
      else if (effect.heartbeat) cancels.push(heartbeatHaptic());
      else if (effect.pop !== undefined && !effect.hush) cascadeHaptic(effect.pop);
    };
    for (const atMs of cascadeMoments(plan)) {
      const due = effects.filter(effect => effect.atMs === atMs);
      if (atMs === 0) due.forEach(fire);
      else timers.push(setTimeout(() => { setElapsed(atMs); due.forEach(fire); }, atMs));
    }
    timers.push(setTimeout(() => setRun(undefined), plan.endMs + linger));
    finish.current = () => {
      finish.current = undefined;
      timers.splice(0).forEach(clearTimeout);
      ringing.splice(0).forEach(stop => stop());
      // Skipping still lands the result: the shatter if there is one, otherwise the last note.
      const rest = effects.filter(effect => !played.has(effect));
      const last = rest.find(effect => effect.shatter) ?? rest.filter(effect => effect.pop !== undefined).at(-1);
      if (last) fire({ ...last, cues: last.shatter ? ['plant_shatter'] : [cascadeNote(last.pop!)] });
      setElapsed(plan.endMs);
      timers.push(setTimeout(() => setRun(undefined), linger));
    };
    return () => {
      finish.current = undefined;
      timers.forEach(clearTimeout);
      cancels.forEach(cancel => cancel());
      ringing.forEach(stop => stop());
    };
  }, [run]);

  const skip = useCallback(() => finish.current?.(), []);
  const frame = useMemo(() => run && cascadeFrame(run.storm, run.plan, elapsed), [run, elapsed]);
  const strikes = useMemo((): readonly CanvasStrike[] | undefined => run && frame?.beats.length
    ? [{ atMs: Date.now(), weather: run.storm.weather, events: [], beats: frame.beats }] : undefined, [run, frame]);
  return { start, skip, frame, strikes };
}
