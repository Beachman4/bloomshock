import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { AppState, NativeModules, Platform } from 'react-native';

const asset: number = require('../../assets/raid-siren.wav');

export function playSiren(): () => void {
  let cancelled = false;
  let player: ReturnType<typeof createAudioPlayer> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    cancelled = true;
    clearTimeout(timer);
    player?.remove();
    player = undefined;
  };
  void (async () => {
    if (Platform.OS === 'android' && !(await NativeModules.BloomshockSoundPolicy?.mayPlay())) return;
    if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;
    await setAudioModeAsync({ playsInSilentMode: false, interruptionMode: 'mixWithOthers', shouldPlayInBackground: false });
    if (cancelled || AppState.currentState !== 'active') return;
    player = createAudioPlayer(asset);
    player.volume = 0.6;
    player.play();
    timer = setTimeout(stop, 1_000);
  })().catch(stop);
  return stop;
}
