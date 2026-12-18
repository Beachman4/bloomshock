import { cues, type CueId } from './cues';
import type { SoundPreferences } from './preferences';
import type { AudioMode } from 'expo-audio';

type Stop = () => void;
type Timer = ReturnType<typeof setTimeout>;
type Flight = { result: Promise<boolean>; cancel: Stop };
type Status = { didJustFinish: boolean; duration: number };

export interface Player {
  volume: number;
  loop: boolean;
  readonly currentTime: number;
  readonly duration: number;
  play(): void;
  pause(): void;
  seekTo(seconds: number): Promise<void>;
  addListener(event: 'playbackStatusUpdate', listener: (status: Status) => void): { remove(): void };
  remove(): void;
  release?(): void;
}

export interface AudioDependencies {
  createPlayer(cue: CueId): Player;
  setAudioMode(mode: Partial<AudioMode>): Promise<void>;
  mayPlay?: (() => boolean | Promise<boolean>) | undefined;
  observeForeground(listener: (active: boolean) => void): Stop;
  getPreferences(): SoundPreferences;
  subscribePreferences(listener: (value: SoundPreferences) => void): Stop;
  now(): number;
  setTimer(callback: Stop, ms: number): Timer;
  clearTimer(timer: Timer): void;
}

interface Voice {
  readonly id: CueId;
  readonly player: Player;
  unsubscribe?: Stop;
  timer: Timer | undefined;
  generation: number;
  active: boolean;
  playing: boolean;
  scale: number;
  lastUsed: number;
  started: number;
}

const rain = 'ambience_rain_glass';
const policyInterval = 2000;
const transientDelay = 250;
const adAudioLimit = 180_000;
const noop = () => {};

function safely(callback: Stop) {
  try { callback(); } catch { /* Audio is optional. */ }
}

export class AudioManager {
  private readonly voices = new Set<Voice>();
  private readonly owners = new Set<symbol>();
  private readonly lastPlay = new Map<CueId, number>();
  private readonly failures = new Map<CueId, { count: number; retryAt: number }>();
  private readonly scheduled = new Set<Timer>();
  private readonly unsubscribers: Stop[] = [];
  private preferences: SoundPreferences;
  private foreground = false;
  private adPresenting = false;
  private adTimer: Timer | undefined;
  private pendingAdReward = false;
  private readonly playedSirens = new Set<string>();
  private disposed = false;
  private sequence = 0;
  private sfxEpoch = 0;
  private allowed = false;
  private checkedAt = -Infinity;
  private policyStartedAt = -Infinity;
  private policyFlight: Flight | undefined;
  private modeReady = false;
  private modeFlight: Flight | undefined;
  private pendingEffect: { priority: number; start: Stop } | undefined;
  private modeRetryAt = -Infinity;
  private poll: Timer | undefined;

  constructor(private readonly deps: AudioDependencies) {
    this.preferences = deps.getPreferences();
    this.unsubscribers.push(deps.subscribePreferences(value => this.updatePreferences(value)));
    this.unsubscribers.push(deps.observeForeground(active => this.setForeground(active)));
  }

  play(id: CueId, isCurrent?: () => boolean, onStarted?: Stop): Stop {
    if (id === rain || !this.canPlayEffects() || isCurrent?.() === false) return noop;
    const cue = cues[id];
    const epoch = this.sfxEpoch;
    const requestedAt = this.deps.now();
    let cancelled = false;
    let stop = noop;
    const recent = () => this.deps.now() - requestedAt <= transientDelay;
    const current = () => !cancelled && epoch === this.sfxEpoch && this.canPlayEffects() &&
      isCurrent?.() !== false && (cue.category !== 'ui' || recent());
    const start = () => {
      const canStart = () => current() && this.allowed && !this.policyExpired();
      const begin = () => { if (canStart()) stop = this.startEffect(id, canStart, onStarted); };
      if (current() && this.policyExpired()) void this.refreshPolicy().then(begin).catch(noop);
      else begin();
    };
    const afterMode = () => {
      if (cue.category === 'fanfare' || recent()) start();
    };
    const ready = () => {
      if (!current() || !this.allowed) return;
      if (this.modeReady) start();
      else if (this.ensureMode() && cue.priority >= (this.pendingEffect?.priority ?? 0)) {
        this.pendingEffect = { priority: cue.priority, start: afterMode };
      }
    };
    if (cue.freshPolicy || this.policyExpired()) {
      void this.refreshPolicy(cue.freshPolicy).then(allowed => { if (allowed) ready(); }).catch(noop);
    } else ready();
    return () => {
      cancelled = true;
      if (this.pendingEffect?.start === afterMode) this.pendingEffect = undefined;
      stop();
    };
  }

  playAfter(id: CueId, ms: number, isCurrent?: () => boolean): Stop {
    if (!this.canPlayEffects()) return noop;
    let stop = noop;
    const timer = this.deps.setTimer(() => {
      this.scheduled.delete(timer);
      stop = this.play(id, isCurrent);
    }, ms);
    this.scheduled.add(timer);
    return () => {
      if (this.scheduled.delete(timer)) this.deps.clearTimer(timer);
      stop();
    };
  }

  playCueSequence(sequence: readonly CueId[], start = 0, spacing = 220, isCurrent?: () => boolean): Stop {
    const stops = sequence.map((id, index) => {
      const delay = start + index * spacing;
      return delay ? this.playAfter(id, delay, isCurrent) : this.play(id, isCurrent);
    });
    return () => stops.forEach(stop => stop());
  }

  playSiren(id: string, audible: boolean): Stop | undefined {
    if (!audible || this.playedSirens.has(id)) return;
    return this.play('raid_siren', () => !this.playedSirens.has(id), () => this.playedSirens.add(id));
  }

  playAdReward() {
    if (this.disposed) return;
    this.pendingAdReward = !this.foreground;
    if (!this.pendingAdReward) this.play('reward_comp');
  }

  requestAmbience(): Stop {
    if (this.disposed) return noop;
    const owner = Symbol();
    this.owners.add(owner);
    this.reconcileAmbience();
    return () => {
      if (this.owners.delete(owner) && !this.owners.size) this.reconcileAmbience();
    };
  }

  private get adShowing() { return this.adTimer !== undefined; }

  setAdShowing(showing: boolean) {
    if (this.disposed || this.adPresenting === showing) return;
    this.adPresenting = showing;
    if (!showing) { this.resumeAfterAd(); return; }
    this.adTimer = this.deps.setTimer(() => this.resumeAfterAd(), adAudioLimit);
    this.resetPolicy();
    this.stopEffects();
    this.reconcileAmbience();
  }

  private resumeAfterAd() {
    if (this.adTimer === undefined) return;
    this.deps.clearTimer(this.adTimer);
    this.adTimer = undefined;
    if (this.foreground) void this.refreshPolicy();
    this.reconcileAmbience();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopEffects();
    this.resetPolicy();
    this.modeFlight?.cancel();
    this.modeFlight = undefined;
    if (this.adTimer !== undefined) this.deps.clearTimer(this.adTimer);
    this.adTimer = undefined;
    this.clearPoll();
    this.owners.clear();
    this.playedSirens.clear();
    for (const voice of this.voices) this.remove(voice);
    for (const unsubscribe of this.unsubscribers.splice(0)) safely(unsubscribe);
  }

  private gain(id: CueId) {
    const p = this.preferences;
    const enabled = id === rain ? p.ambienceEnabled : p.sfxEnabled;
    const volume = id === rain ? p.ambienceVolume : p.sfxVolume;
    return p.soundEnabled && enabled ? Math.max(0, Math.min(1, cues[id].gain * p.masterVolume * volume)) : 0;
  }

  private canPlayEffects() {
    return this.foreground && !this.disposed && !this.adShowing && this.gain('ui_tap') > 0;
  }

  private startEffect(id: CueId, canStart: () => boolean, onStarted?: Stop): Stop {
    const { interval, priority, voices: limit } = cues[id];
    const now = this.deps.now();
    if (now - (this.lastPlay.get(id) ?? -Infinity) < interval || this.backingOff(id)) return noop;
    const pool = [...this.voices].filter(voice => voice.id === id);
    let voice = pool.find(voice => !voice.active);
    if (!voice && pool.length >= limit) return noop;
    const effects = [...this.voices].filter(voice => voice.id !== rain && voice.active);
    if (effects.length >= 6) {
      const victim = effects.sort((a, b) => cues[a.id].priority - cues[b.id].priority || a.started - b.started)[0]!;
      if (priority <= cues[victim.id].priority) return noop;
      this.remove(victim);
    }
    const reuse = !!voice;
    voice ??= this.allocate(id);
    if (!voice) return noop;
    this.lastPlay.set(id, now);
    const selected = voice;
    const generation = ++voice.generation;
    voice.active = true;
    voice.started = ++this.sequence;
    const current = () => selected.active && selected.generation === generation;
    const start = () => {
      if (!current()) return;
      if (!canStart()) { this.remove(selected); return; }
      try {
        const busy = [...this.voices].filter(voice => voice.id !== rain && voice.active && voice !== selected).length;
        selected.scale = busy >= 4 ? .63 : busy >= 2 ? .79 : 1;
        selected.player.volume = this.gain(id) * selected.scale;
        selected.playing = true;
        selected.player.play();
        onStarted?.();
        if (!current()) return;
        this.clearVoiceTimer(selected);
        const duration = selected.player.duration;
        const fallback = duration > 0 && Number.isFinite(duration) ? duration * 1000 + 250 : cues[id].fallbackDuration;
        selected.timer = this.deps.setTimer(() => {
          if (!current()) return;
          try {
            if (this.hasEnded(selected.player, selected.player.duration)) { this.finish(selected); return; }
          } catch { /* Remove the voice if its status is unavailable. */ }
          this.remove(selected);
        }, Math.min(fallback, cues[id].maxDuration ?? Infinity));
        this.failures.delete(id);
      } catch { this.failed(id); this.remove(selected); }
    };
    if (reuse) {
      selected.timer = this.deps.setTimer(() => {
        if (current()) this.remove(selected);
      }, 1500);
      void Promise.resolve().then(() => {
        if (current()) return selected.player.seekTo(0);
      }).then(start).catch(() => {
        if (current()) { this.failed(id); this.remove(selected); }
      });
    } else start();
    return () => { if (current()) this.remove(selected); };
  }

  private allocate(id: CueId): Voice | undefined {
    if (this.backingOff(id)) return;
    if (this.voices.size >= 16) {
      const oldest = [...this.voices].filter(voice => !voice.active)
        .sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!oldest) return;
      this.remove(oldest);
    }
    let voice: Voice | undefined;
    try {
      const player = this.deps.createPlayer(id);
      const entry: Voice = { id, player, generation: 0, active: false, playing: false, timer: undefined,
        scale: 1, lastUsed: ++this.sequence, started: 0 };
      voice = entry;
      this.voices.add(entry);
      if (id === rain) player.loop = true;
      else {
        const subscription = player.addListener('playbackStatusUpdate', status => {
          // A queued end event from an earlier use may arrive after the rewind.
          if (!entry.playing || !status.didJustFinish) return;
          safely(() => {
            if (this.hasEnded(player, status.duration)) this.finish(entry);
          });
        });
        entry.unsubscribe = () => subscription.remove();
      }
      return entry;
    } catch {
      this.failed(id);
      if (voice) this.remove(voice);
    }
  }

  private backingOff(id: CueId) {
    return this.deps.now() < (this.failures.get(id)?.retryAt ?? -Infinity);
  }

  private failed(id: CueId) {
    const count = (this.failures.get(id)?.count ?? 0) + 1;
    this.failures.set(id, { count, retryAt: this.deps.now() + Math.min(30_000, 250 * 2 ** Math.min(count - 1, 7)) });
  }

  private clearVoiceTimer(voice: Voice) {
    if (voice.timer !== undefined) this.deps.clearTimer(voice.timer);
    voice.timer = undefined;
  }

  private hasEnded(player: Player, duration: number) {
    return duration > 0 && player.currentTime >= duration - .025;
  }

  private finish(voice: Voice) {
    voice.active = voice.playing = false;
    voice.lastUsed = ++this.sequence;
    this.clearVoiceTimer(voice);
    try { voice.player.pause(); } catch { this.remove(voice); }
  }

  private remove(voice: Voice) {
    if (!this.voices.delete(voice)) return;
    voice.active = voice.playing = false;
    this.clearVoiceTimer(voice);
    safely(() => voice.unsubscribe?.());
    safely(() => { voice.player.volume = 0; });
    safely(() => voice.player.pause());
    safely(() => voice.player.remove());
    safely(() => voice.player.release?.());
  }

  private stopEffects() {
    this.sfxEpoch++;
    this.pendingEffect = undefined;
    for (const timer of this.scheduled) this.deps.clearTimer(timer);
    this.scheduled.clear();
    for (const voice of this.voices) if (voice.id !== rain && voice.active) this.remove(voice);
  }

  private setForeground(active: boolean) {
    if (this.disposed || this.foreground === active) return;
    this.foreground = active;
    this.resetPolicy();
    if (active) {
      if (!this.modeReady) this.ensureMode();
      void this.refreshPolicy();
      if (this.pendingAdReward) this.playAdReward();
    } else {
      this.stopEffects();
      // Expo Audio can resume interrupted players that are still registered.
      for (const voice of this.voices) this.remove(voice);
      this.clearPoll();
    }
  }

  private bounded(run: () => boolean | undefined | Promise<boolean | undefined>, ms: number): Flight {
    let cancel = noop;
    const result = new Promise<boolean>(resolve => {
      let settled = false;
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        this.deps.clearTimer(timer);
        resolve(value);
      };
      const timer = this.deps.setTimer(() => finish(false), ms);
      cancel = () => finish(false);
      void Promise.resolve().then(() => settled ? false : run()).then(value => finish(value === true), cancel);
    });
    return { result, cancel };
  }

  private ensureMode() {
    if (this.modeFlight) return true;
    if (this.deps.now() < this.modeRetryAt) return false;
    const flight = this.bounded(async () => {
      await this.deps.setAudioMode({ playsInSilentMode: false, interruptionMode: 'mixWithOthers', shouldPlayInBackground: false });
      return true;
    }, 3000);
    this.modeFlight = flight;
    void flight.result.then(ready => {
      if (this.modeFlight !== flight) return;
      this.modeFlight = undefined;
      const pending = this.pendingEffect;
      this.pendingEffect = undefined;
      if (!ready) { this.modeRetryAt = this.deps.now() + 1000; return; }
      this.modeReady = true;
      this.reconcileAmbience();
      pending?.start();
    });
    return true;
  }

  private policyExpired() { return this.deps.now() - this.checkedAt >= policyInterval; }

  private resetPolicy() {
    this.policyFlight?.cancel();
    this.policyFlight = undefined;
    this.checkedAt = -Infinity;
    this.allowed = false;
  }

  private refreshPolicy(fresh = false): Promise<boolean> {
    if (this.disposed || !this.foreground || this.adShowing) return Promise.resolve(false);
    const now = this.deps.now();
    if (this.policyFlight && (!fresh || now - this.policyStartedAt < 100)) return this.policyFlight.result;
    this.policyFlight?.cancel();
    this.policyStartedAt = now;
    const check = this.bounded(() => this.deps.mayPlay?.(), 1500);
    const flight: Flight = { cancel: check.cancel, result: check.result.then(allowed => {
      if (this.policyFlight !== flight) return false;
      this.policyFlight = undefined;
      this.checkedAt = this.deps.now();
      if (!allowed && this.allowed) this.stopEffects();
      this.allowed = allowed;
      this.reconcileAmbience();
      return allowed;
    }) };
    this.policyFlight = flight;
    return flight.result;
  }

  private updatePreferences(value: SoundPreferences) {
    this.preferences = value;
    if (!this.canPlayEffects()) this.stopEffects();
    for (const voice of this.voices) {
      if (!voice.playing || voice.id === rain) continue;
      try { voice.player.volume = this.gain(voice.id) * voice.scale; } catch { this.remove(voice); }
    }
    this.reconcileAmbience();
  }

  private ambience() { return [...this.voices].find(voice => voice.id === rain); }
  private reconcileAmbience() {
    const volume = this.gain(rain);
    const wanted = this.owners.size > 0 && this.foreground && !this.disposed && !this.adShowing && volume > 0;
    if (wanted && this.poll === undefined) {
      this.poll = this.deps.setTimer(() => {
        this.poll = undefined;
        void this.refreshPolicy();
      }, policyInterval);
    } else if (!wanted) this.clearPoll();
    const existing = this.ambience();
    if (existing && (!wanted || !this.allowed)) this.remove(existing);
    if (!wanted) return;
    if (!existing && this.policyExpired()) { void this.refreshPolicy(); return; }
    if (!this.allowed) return;
    if (!this.modeReady) { this.ensureMode(); return; }
    const voice = existing ?? this.allocate(rain);
    if (!voice) return;
    try {
      voice.player.volume = volume;
      if (!voice.playing) {
        voice.active = voice.playing = true;
        voice.player.play();
        this.failures.delete(rain);
      }
    } catch { this.failed(rain); this.remove(voice); }
  }

  private clearPoll() {
    if (this.poll !== undefined) this.deps.clearTimer(this.poll);
    this.poll = undefined;
  }
}

let singleton: AudioManager | undefined;

export function getAudio(): AudioManager | undefined {
  if (singleton) return singleton;
  try {
    const { Platform, NativeModules } = require('react-native') as typeof import('react-native');
    if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;
    const { createAudioPlayer, setAudioModeAsync } = require('expo-audio') as typeof import('expo-audio');
    const { observeForeground } = require('../platform/app-state') as typeof import('../platform/app-state');
    const { useDevicePreferences } = require('../conservatory/preferences') as typeof import('../conservatory/preferences');
    singleton = new AudioManager({
      createPlayer: id => createAudioPlayer(cues[id].asset(), { updateInterval: id === rain ? 1000 : 250 }),
      setAudioMode: setAudioModeAsync,
      mayPlay: async () => Platform.OS === 'ios' || (await NativeModules.BloomshockSoundPolicy?.mayPlay()) === true,
      observeForeground, getPreferences: useDevicePreferences.getState, subscribePreferences: useDevicePreferences.subscribe,
      now: () => performance.now(), setTimer: setTimeout, clearTimer: clearTimeout,
    });
    return singleton;
  } catch { return undefined; }
}

export function disposeAudio() {
  singleton?.dispose();
  singleton = undefined;
}

export function playCue(id: CueId): Stop { return getAudio()?.play(id) ?? noop; }
