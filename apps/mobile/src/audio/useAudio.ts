import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { rewardedAds } from '../ads/useRewardedAd';
import { useGarden } from '../game/native-store';
import type { CueId } from './cues';
import { disposeAudio, getAudio } from './manager';

export function useAmbience(enabled = true) {
  useFocusEffect(useCallback(() => enabled ? getAudio()?.requestAmbience() : undefined, [enabled]));
}

export function useAudioFocus() {
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));
  const foreground = useGarden(state => state.foreground);
  return focused && foreground;
}

export function useScreenAudio() {
  const focus = useRef<symbol>(undefined);
  useFocusEffect(useCallback(() => {
    focus.current = Symbol();
    return () => { focus.current = undefined; };
  }, []));
  return useCallback((ids: readonly CueId[], delay?: number, spacing?: number) => {
    const owner = focus.current;
    if (!ids.length || !owner) return;
    return getAudio()?.playCueSequence(ids, delay, spacing, () => focus.current === owner);
  }, []);
}

export function useLiveSiren(id: string, audible: boolean) {
  useFocusEffect(useCallback(() => getAudio()?.playSiren(id, audible), [id, audible]));
}

export function useAudioLifecycle() {
  useEffect(() => {
    const audio = getAudio();
    if (!audio) return;
    const update = () => audio.setAdShowing(rewardedAds.snapshot().presenting);
    const unsubscribe = rewardedAds.subscribe(update);
    update();
    return () => { unsubscribe(); disposeAudio(); };
  }, []);
}
