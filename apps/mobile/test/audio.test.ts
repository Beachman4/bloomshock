import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolveSingleStrike } from '@bloomshock/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cues, type CueId } from '../src/audio/cues';
import { harvestCues, hatchCue, raidCutCues, stormCues, strikeCues, weatherCue } from '../src/audio/events';
import { AudioManager, getAudio, type AudioDependencies, type Player } from '../src/audio/manager';
import { normalizeDevicePreferences, parseDevicePreferences, type SoundPreferences } from '../src/audio/preferences';

type PlaybackListener = Parameters<Player['addListener']>[1];

class FakePlayer implements Player {
  volume = 1;
  loop = false;
  currentTime = 0;
  duration = 10;
  playing = false;
  listener: PlaybackListener | undefined;
  play = vi.fn(() => { this.playing = true; });
  pause = vi.fn(() => { this.playing = false; });
  seekTo = vi.fn(async (time: number) => { this.currentTime = time; });
  remove = vi.fn();
  release = vi.fn();
  unsubscribe = vi.fn(() => { this.listener = undefined; });
  addListener = vi.fn((_event: 'playbackStatusUpdate', listener: PlaybackListener) => {
    this.listener = listener;
    return { remove: this.unsubscribe };
  });
  end(notify = true) {
    this.currentTime = this.duration;
    this.playing = false;
    if (notify) this.listener?.({ didJustFinish: true, duration: this.duration });
  }
}

const managers: AudioManager[] = [];
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function fixture(overrides: Partial<AudioDependencies> = {}) {
  let foreground: ((active: boolean) => void) | undefined;
  let preferences: ((next: SoundPreferences) => void) | undefined;
  let settings = normalizeDevicePreferences({ ambienceEnabled: true });
  const players: { id: CueId; player: FakePlayer }[] = [];
  const createPlayer = vi.fn((id: CueId) => {
    const player = new FakePlayer();
    players.push({ id, player });
    return player;
  });
  const setAudioMode = vi.fn(async (_mode: Parameters<AudioDependencies['setAudioMode']>[0]) => {});
  const mayPlay = vi.fn<NonNullable<AudioDependencies['mayPlay']>>(async () => true);
  const unobserve = vi.fn(() => { foreground = undefined; });
  const unsubscribe = vi.fn(() => { preferences = undefined; });
  const audio = new AudioManager({
    createPlayer, setAudioMode, mayPlay,
    observeForeground: listener => { foreground = listener; listener(true); return unobserve; },
    getPreferences: () => settings,
    subscribePreferences: listener => { preferences = listener; return unsubscribe; },
    now: Date.now, setTimer: setTimeout, clearTimer: clearTimeout,
    ...overrides,
  });
  managers.push(audio);
  return {
    audio, createPlayer, setAudioMode, mayPlay, unobserve, unsubscribe, players,
    background: () => foreground?.(false),
    foreground: () => foreground?.(true),
    preferences: (change: Partial<SoundPreferences>) => {
      settings = normalizeDevicePreferences({ ...settings, ...change });
      preferences?.(settings);
    },
    byCue: (id: CueId) => players.filter(entry => entry.id === id).map(entry => entry.player),
    last: () => players.at(-1)!.player,
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  managers.splice(0).forEach(manager => manager.dispose());
  vi.useRealTimers();
});

describe('audio assets and cue mapping', () => {
  it('has 44 cues backed by exactly 43 valid PCM WAVs within the asset budget', () => {
    const folder = new URL('../assets/audio/', import.meta.url);
    const specs = Object.entries(cues);
    const files = readdirSync(folder).filter(file => file.endsWith('.wav'));
    expect(specs).toHaveLength(44);
    expect(files).toHaveLength(43);
    expect(new Set(specs.map(([, spec]) => spec.file))).toEqual(new Set(files));
    expect(files.reduce((size, file) => size + statSync(new URL(file, folder)).size, 0)).toBeLessThanOrEqual(10_000_000);
    expect(cues.garden_move.file).toBe('garden_move.wav');
    expect(cues.raid_shatter.file).toBe(cues.plant_shatter.file);
    const ranges = { ui: [.30, .45], gameplay: [.55, .80], fanfare: [.75, .90], ambience: [.18, .25] } as const;
    for (const [id, spec] of specs) {
      const [min, max] = ranges[spec.category];
      expect(spec.gain, id).toBeGreaterThanOrEqual(min);
      expect(spec.gain, id).toBeLessThanOrEqual(max);
      const wav = readFileSync(new URL(spec.file, folder));
      expect(wav.toString('ascii', 0, 4), id).toBe('RIFF');
      expect(wav.readUInt32LE(4) + 8, id).toBe(wav.length);
      expect(wav.toString('ascii', 8, 12), id).toBe('WAVE');
      let format = -1;
      let dataSize = 0;
      for (let offset = 12; offset + 8 <= wav.length;) {
        const tag = wav.toString('ascii', offset, offset + 4);
        const size = wav.readUInt32LE(offset + 4);
        expect(offset + 8 + size, id).toBeLessThanOrEqual(wav.length);
        if (tag === 'fmt ' && size >= 16) format = offset + 8;
        if (tag === 'data') dataSize = size;
        offset += 8 + size + (size % 2);
      }
      expect(format, id).toBeGreaterThanOrEqual(0);
      expect(wav.readUInt16LE(format), id).toBe(1);
      expect(wav.readUInt32LE(format + 4), id).toBe(48_000);
      expect(wav.readUInt16LE(format + 14), id).toBe(16);
      expect(dataSize, id).toBeGreaterThan(0);
      expect(dataSize % wav.readUInt16LE(format + 12), id).toBe(0);
    }
  });

  it('maps weather, outcomes, reaction identity, hatch rarity and raid traps', () => {
    expect(['lightning', 'rain', 'frost', 'blood_moon', 'aurora', 'clear', 'toString'].map(weatherCue)).toEqual([
      'weather_thunder', 'weather_wet', 'weather_frost', 'weather_blood_moon', 'weather_aurora', undefined, undefined,
    ]);
    expect(strikeCues([
      { weather: 'lightning', outcome: 'accepted', reaction: 'conducted', depth: 2 },
      { outcome: 'accepted', reaction: 'eclipse' },
      { outcome: 'accepted', reaction: 'glasswort' },
      { outcome: 'accepted', reaction: null },
      { outcome: 'shattered', reaction: 'eclipse' },
      { outcome: 'intercepted' },
      { outcome: 'intercepted' },
    ])).toEqual(['storm_lightning', 'reaction_conducted', 'reaction_eclipse', 'reaction_generic',
      'plant_shatter', 'shield_up', 'multiplier_pop']);
    expect(strikeCues([{ outcome: 'accepted', depth: 3 }])).toEqual(['multiplier_pop']);
    expect(strikeCues([{ outcome: 'accepted', depth: 1 }])).toEqual([]);
    expect(raidCutCues('real')).toEqual(['raid_vine_snip']);
    expect(raidCutCues('trap')).toEqual(['raid_vine_snip', 'raid_trap_alarm']);
    expect(hatchCue([])).toBeUndefined();
    expect(hatchCue(['epic'])).toBe('hatch_fanfare');
    expect(hatchCue(['common', 'mythic'])).toBe('hatch_mythic');
    expect(hatchCue(['prismatic'])).toBe('hatch_prismatic');
    expect(hatchCue(['mythic', 'prismatic'])).toBe('hatch_prismatic');
    expect(harvestCues('common')).toEqual(['harvest_coins']);
    expect(harvestCues('mythic')).toEqual(['harvest_coins', 'harvest_mythic']);
    expect(harvestCues('prismatic')).toEqual(['harvest_coins', 'harvest_prismatic']);
    expect(harvestCues('prismatic', true)).toEqual(['cloche_place', 'harvest_prismatic']);
    const strike = resolveSingleStrike({ rows: 2, columns: 2, pieces: [{
      kind: 'flora', cells: [0], plant: {
        id: 'fern', rarity: 'rare', baseValue: 100, weightGrams: 1000, strikes: ['rain'], checksUsed: 1,
        goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0,
      },
    }] }, { cell: 0, weather: 'lightning', source: 'weather' }, { nowMs: 0, fixedWeight: true, decideShatter: () => false });
    expect(stormCues(strike.events)).toEqual(['storm_lightning', 'reaction_conducted']);
  });

  it('loads without native modules in Node', () => {
    expect(getAudio()).toBeUndefined();
  });
});

describe('device sound preferences', () => {
  it('migrates legacy JSON in place and validates new fields', () => {
    const defaults = normalizeDevicePreferences();
    expect(defaults.ambienceEnabled).toBe(false);
    expect(parseDevicePreferences('{"reducedMotion":true,"mutedAlerts":["rain",34]}')).toEqual({
      ...defaults, reducedMotion: true, mutedAlerts: ['rain'],
    });
    expect(parseDevicePreferences('{"soundEnabled":false,"masterVolume":-1,"sfxVolume":2,"ambienceVolume":"0.5","sfxEnabled":0,"ambienceEnabled":1}'))
      .toMatchObject({ soundEnabled: false, masterVolume: 0, sfxVolume: 1, sfxEnabled: true, ambienceEnabled: false, ambienceVolume: 1 });
    expect(parseDevicePreferences('{"ambienceEnabled":true}')).toMatchObject({ ambienceEnabled: true });
    expect(normalizeDevicePreferences({ masterVolume: NaN, sfxVolume: Infinity, ambienceVolume: .25 }))
      .toMatchObject({ masterVolume: 1, sfxVolume: 1, ambienceVolume: .25 });
    expect(parseDevicePreferences('{')).toEqual(defaults);
    expect(parseDevicePreferences()).toEqual(defaults);
  });
});

describe('AudioManager', () => {
  it('leaves continuous ambience off by default even when requested', async () => {
    const { audio, createPlayer, byCue } = fixture({ getPreferences: () => normalizeDevicePreferences() });
    const release = audio.requestAmbience();
    await settle();
    expect(byCue('ambience_rain_glass')).toHaveLength(0);
    expect(createPlayer).not.toHaveBeenCalled();
    release();
  });

  it('creates lazily, throttles each cue, and waits for rewind before reusing an ended player', async () => {
    const { audio, createPlayer, last } = fixture();
    expect(createPlayer).not.toHaveBeenCalled();
    await settle();
    const stop = audio.play('ui_tap');
    const player = last();
    player.end();
    audio.play('ui_tap');
    expect(player.play).toHaveBeenCalledTimes(1);
    await advance(cues.ui_tap.interval);
    let rewound!: () => void;
    player.seekTo.mockImplementationOnce(() => new Promise(resolve => {
      rewound = () => { player.currentTime = 0; resolve(); };
    }));
    audio.play('ui_tap');
    await settle();
    expect(createPlayer).toHaveBeenCalledTimes(1);
    expect(player.seekTo).toHaveBeenCalledWith(0);
    expect(player.play).toHaveBeenCalledTimes(1);
    rewound();
    await settle();
    player.listener?.({ didJustFinish: true, duration: player.duration });
    stop();
    expect(player.play).toHaveBeenCalledTimes(2);
    expect(player.playing).toBe(true);
  });

  it('caps voices per cue and frees a voice when native playback events are lost', async () => {
    const { audio, byCue, last } = fixture();
    await settle();
    for (let i = 0; i < 4; i++) {
      audio.play('raid_vine_snip');
      last().duration = .48;
      await advance(cues.raid_vine_snip.interval);
    }
    expect(byCue('raid_vine_snip')).toHaveLength(3);
    for (const player of byCue('raid_vine_snip')) player.end(false);
    await advance(10_500);
    expect(byCue('raid_vine_snip').every(player => !player.playing)).toBe(true);
    for (const player of byCue('raid_vine_snip')) {
      expect(player.pause).toHaveBeenCalledOnce();
      expect(player.remove).not.toHaveBeenCalled();
    }
    audio.play('raid_vine_snip');
    await settle();
    expect(byCue('raid_vine_snip').some(player => player.playing)).toBe(true);
    expect(byCue('raid_vine_snip')).toHaveLength(3);
  });

  it('evicts and releases the least recently used idle player at the total limit', async () => {
    const { audio, byCue, last, players } = fixture();
    await settle();
    const keys = (Object.keys(cues) as CueId[]).filter(id => id !== 'ambience_rain_glass' && !cues[id].freshPolicy).slice(0, 17);
    for (const id of keys.slice(0, 16)) {
      audio.play(id);
      last().end();
    }
    await advance(950);
    audio.play(keys[0]!);
    await settle();
    byCue(keys[0]!)[0]!.end();
    audio.play(keys[16]!);
    expect(byCue(keys[0]!)[0]!.remove).not.toHaveBeenCalled();
    expect(byCue(keys[1]!)[0]!.remove).toHaveBeenCalledOnce();
    expect(byCue(keys[1]!)[0]!.unsubscribe).toHaveBeenCalledOnce();
    expect(byCue(keys[1]!)[0]!.release).toHaveBeenCalledOnce();
    expect(players.filter(({ player }) => player.remove.mock.calls.length === 0)).toHaveLength(16);
  });

  it('caps concurrent SFX at six, preserves the rain and steals the oldest low-priority voice', async () => {
    const { audio, last, byCue } = fixture();
    audio.requestAmbience();
    await settle();
    const low = ['ui_tap', 'ui_tab', 'ui_close', 'ui_open', 'garden_plant', 'garden_move'] as const;
    low.forEach(id => audio.play(id));
    audio.play('weather_wet');
    expect(byCue('weather_wet')).toHaveLength(1);
    expect(byCue('ui_tap')[0]!.playing).toBe(false);
    audio.play('ui_tap');
    expect(byCue('ui_tap')[0]!.seekTo).not.toHaveBeenCalled();
    audio.play('plant_shatter');
    expect(last().playing).toBe(true);
    expect(byCue('ui_tab')[0]!.playing).toBe(false);
    expect(byCue('ui_close')[0]!.playing).toBe(true);
    expect(byCue('ambience_rain_glass')[0]!.playing).toBe(true);
  });

  it('ducks new effects as voices overlap and retains their scale when volume preferences change', async () => {
    const { audio, preferences, byCue } = fixture();
    preferences({ masterVolume: 1, sfxVolume: 1, ambienceVolume: 1 });
    audio.requestAmbience();
    await settle();

    const effects = [
      ['ui_tap', 1], ['ui_tab', 1], ['ui_close', .79], ['ui_open', .79], ['garden_plant', .63],
    ] as const;
    for (const [id] of effects) audio.play(id);
    for (const [id, scale] of effects) {
      expect(byCue(id)[0]!.volume).toBeCloseTo(cues[id].gain * scale);
    }
    const rain = byCue('ambience_rain_glass')[0]!;
    expect(rain.volume).toBeCloseTo(cues.ambience_rain_glass.gain);

    preferences({ masterVolume: .5, sfxVolume: .4 });
    for (const [id, scale] of effects) {
      expect(byCue(id)[0]!.volume).toBeCloseTo(cues[id].gain * .5 * .4 * scale);
    }
    expect(rain.volume).toBeCloseTo(cues.ambience_rain_glass.gain * .5);
  });

  it('applies live gains and stops effects, ambience and queued sounds when muted', async () => {
    const { audio, preferences, byCue } = fixture();
    preferences({ masterVolume: .5, sfxVolume: .4, ambienceVolume: .6 });
    audio.requestAmbience();
    await settle();
    audio.play('ui_tap');
    const tap = byCue('ui_tap')[0]!;
    const rain = byCue('ambience_rain_glass')[0]!;
    expect(rain.loop).toBe(true);
    expect(tap.volume).toBeCloseTo(cues.ui_tap.gain * .5 * .4);
    expect(rain.volume).toBeCloseTo(cues.ambience_rain_glass.gain * .5 * .6);
    preferences({ masterVolume: 1, sfxVolume: .7, ambienceVolume: .25 });
    expect(tap.volume).toBeCloseTo(cues.ui_tap.gain * .7);
    expect(rain.volume).toBeCloseTo(cues.ambience_rain_glass.gain * .25);
    audio.playAfter('shop_buy', 350);
    preferences({ sfxEnabled: false });
    expect(tap.playing).toBe(false);
    expect(rain.playing).toBe(true);
    preferences({ sfxEnabled: true, ambienceEnabled: false });
    expect(rain.playing).toBe(false);
    audio.play('ui_open');
    preferences({ soundEnabled: false });
    expect(byCue('ui_open')[0]!.playing).toBe(false);
    preferences({ soundEnabled: true });
    await advance(500);
    expect(byCue('shop_buy')).toHaveLength(0);
  });

  it('unregisters explicitly stopped cues and rain as soon as its last owner leaves', async () => {
    const { audio, byCue } = fixture();
    const releaseA = audio.requestAmbience();
    const releaseB = audio.requestAmbience();
    await settle();
    const rain = byCue('ambience_rain_glass')[0]!;
    const stop = audio.play('ui_open');
    const open = byCue('ui_open')[0]!;
    stop();
    stop();
    expect(open.remove).toHaveBeenCalledOnce();
    expect(open.playing).toBe(false);
    releaseA();
    releaseA();
    expect(rain.playing).toBe(true);
    expect(rain.remove).not.toHaveBeenCalled();
    releaseB();
    expect(rain.remove).toHaveBeenCalledOnce();
    expect(rain.playing).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    audio.requestAmbience();
    expect(byCue('ambience_rain_glass')).toHaveLength(2);
    expect(byCue('ambience_rain_glass')[1]!.playing).toBe(true);
  });

  it('releases all native players on background and resumes only wanted ambience after policy', async () => {
    const { audio, background, foreground, byCue, mayPlay, setAudioMode } = fixture();
    audio.requestAmbience();
    await settle();
    audio.play('ui_tap');
    audio.playAfter('ui_open', 150);
    background();
    audio.play('harvest_coins');
    expect(byCue('ui_tap')[0]!.remove).toHaveBeenCalledOnce();
    expect(byCue('ambience_rain_glass')[0]!.remove).toHaveBeenCalledOnce();
    mayPlay.mockResolvedValueOnce(false);
    foreground();
    await advance(200);
    expect(byCue('ui_open')).toHaveLength(0);
    expect(byCue('harvest_coins')).toHaveLength(0);
    expect(byCue('ambience_rain_glass')).toHaveLength(1);
    await advance(2000);
    expect(byCue('ambience_rain_glass')).toHaveLength(2);
    expect(byCue('ui_tap')).toHaveLength(1);
    expect(setAudioMode).toHaveBeenCalledExactlyOnceWith({
      playsInSilentMode: false, shouldPlayInBackground: false, interruptionMode: 'mixWithOthers',
    });
  });

  it('cannot start a late rewind after backgrounding and foregrounding', async () => {
    const { audio, background, foreground, byCue } = fixture();
    await settle();
    audio.play('ui_tap');
    const tap = byCue('ui_tap')[0]!;
    tap.end();
    let rewind!: () => void;
    tap.seekTo.mockImplementationOnce(() => new Promise(resolve => { rewind = resolve; }));
    await advance(100);
    audio.play('ui_tap');
    await settle();
    expect(tap.seekTo).toHaveBeenCalledOnce();
    background();
    foreground();
    await advance(100);
    audio.play('ui_tap');
    rewind();
    await settle();
    expect(tap.play).toHaveBeenCalledOnce();
    expect(tap.remove).toHaveBeenCalledOnce();
    expect(byCue('ui_tap')[1]!.playing).toBe(true);
  });

  it('discards stale foreground checks, starts taps from cache, and stops them on denial', async () => {
    const { audio, background, foreground, byCue, mayPlay } = fixture();
    audio.requestAmbience();
    await settle();
    let deny!: (allowed: boolean) => void;
    mayPlay.mockImplementationOnce(() => new Promise(resolve => { deny = resolve; }));
    await advance(1900);
    audio.play('ui_tap');
    expect(byCue('ui_tap')[0]!.playing).toBe(true);
    await advance(100);
    audio.play('ui_close');
    expect(byCue('ui_close')).toHaveLength(0);
    deny(false);
    await settle();
    expect(byCue('ui_tap')[0]!.playing).toBe(false);
    expect(byCue('ambience_rain_glass')[0]!.playing).toBe(false);
    expect(byCue('ui_close')).toHaveLength(0);
    audio.play('ui_open');
    expect(byCue('ui_open')).toHaveLength(0);
    let obsolete!: (allowed: boolean) => void;
    mayPlay.mockImplementationOnce(() => new Promise(resolve => { obsolete = resolve; }));
    await advance(2000);
    background();
    foreground();
    await settle();
    expect(byCue('ambience_rain_glass')[1]!.playing).toBe(true);
    obsolete(false);
    await settle();
    expect(byCue('ambience_rain_glass')[1]!.playing).toBe(true);
  });

  it('awaits expired policy and drops short UI cues past their playback window', async () => {
    const { audio, mayPlay, byCue } = fixture();
    await settle();
    audio.play('ui_tap');
    expect(byCue('ui_tap')[0]!.playing).toBe(true);
    await advance(2000);
    let allow!: (allowed: boolean) => void;
    mayPlay.mockImplementationOnce(() => new Promise(resolve => { allow = resolve; }));
    audio.play('ui_open');
    await advance(251);
    expect(byCue('ui_open')).toHaveLength(0);
    audio.play('ui_close');
    allow(true);
    await settle();
    expect(byCue('ui_open')).toHaveLength(0);
    expect(byCue('ui_close')[0]!.playing).toBe(true);
    expect(mayPlay).toHaveBeenCalledTimes(2);
  });

  it('times out hung policy, discards the late result and polls until rain can return', async () => {
    const { audio, mayPlay, byCue } = fixture();
    audio.requestAmbience();
    await settle();
    let late!: (allowed: boolean) => void;
    mayPlay.mockImplementationOnce(() => new Promise(resolve => { late = resolve; }));
    await advance(2000);
    audio.play('weather_frost');
    await advance(1499);
    const rain = byCue('ambience_rain_glass');
    expect(rain[0]!.playing).toBe(true);
    await advance(1);
    expect(rain[0]!.remove).toHaveBeenCalledOnce();
    late(true);
    await settle();
    expect(byCue('weather_frost')).toHaveLength(0);
    expect(byCue('ambience_rain_glass')).toHaveLength(1);
    await advance(2000);
    expect(mayPlay).toHaveBeenCalledTimes(3);
    expect(byCue('ambience_rain_glass')[1]!.playing).toBe(true);
  });

  it('fails closed if the native policy module is absent', async () => {
    const { audio, players } = fixture({ mayPlay: undefined });
    audio.requestAmbience();
    await settle();
    audio.play('ui_tap');
    audio.play('raid_siren');
    await advance(4000);
    expect(players).toHaveLength(0);
  });

  it('verifies siren policy freshly, caps it at three seconds and supports cancellation before policy resolves', async () => {
    const { audio, mayPlay, byCue } = fixture();
    await settle();
    let allow!: (allowed: boolean) => void;
    mayPlay.mockImplementationOnce(() => new Promise(resolve => { allow = resolve; }));
    const stop = audio.play('raid_siren');
    await settle();
    expect(mayPlay).toHaveBeenCalledTimes(2);
    expect(byCue('raid_siren')).toHaveLength(0);
    stop();
    allow(true);
    await settle();
    expect(byCue('raid_siren')).toHaveLength(0);
    audio.play('raid_siren');
    await settle();
    const siren = byCue('raid_siren')[0]!;
    await advance(2999);
    expect(siren.playing).toBe(true);
    await advance(1);
    expect(siren.playing).toBe(false);
    expect(siren.remove).toHaveBeenCalledOnce();
  });

  it('starts a live siren on first observation and plays it once across screen visits', async () => {
    const { audio, mayPlay, byCue } = fixture();
    await settle();
    const stop = audio.playSiren('raid-1', true);
    await settle();
    const siren = byCue('raid_siren')[0]!;
    expect(siren.play).toHaveBeenCalledOnce();
    audio.playSiren('raid-1', true);
    stop?.();
    expect(siren.remove).toHaveBeenCalledOnce();
    await advance(2000);
    audio.playSiren('raid-1', true);
    await settle();
    expect(byCue('raid_siren')).toHaveLength(1);

    audio.playSiren('tutorial:account:deadline', false);
    let allow!: (allowed: boolean) => void;
    mayPlay.mockImplementationOnce(() => new Promise(resolve => { allow = resolve; }));
    const leave = audio.playSiren('tutorial:account:deadline', true);
    await settle();
    leave?.();
    allow(true);
    await settle();
    expect(byCue('raid_siren')).toHaveLength(1);
    audio.playSiren('tutorial:account:deadline', true);
    await settle();
    expect(byCue('raid_siren')[1]!.playing).toBe(true);
  });

  it('suspends game audio during an ad without an AppState event', async () => {
    const { audio, byCue, mayPlay } = fixture();
    audio.requestAmbience();
    await settle();
    audio.play('ui_tab');
    audio.setAdShowing(true);
    expect(byCue('ui_tab')[0]!.playing).toBe(false);
    expect(byCue('ambience_rain_glass')[0]!.playing).toBe(false);
    audio.play('ui_tap');
    await advance(3000);
    expect(mayPlay).toHaveBeenCalledTimes(1);
    expect(byCue('ui_tap')).toHaveLength(0);
    audio.setAdShowing(false);
    await settle();
    expect(mayPlay).toHaveBeenCalledTimes(2);
    expect(byCue('ambience_rain_glass')[1]!.playing).toBe(true);
  });

  it('ends audio suspension after a missing ad close and clears the timer on close and disposal', async () => {
    const { audio, byCue } = fixture();
    const release = audio.requestAmbience();
    await settle();
    audio.setAdShowing(true);
    await advance(179_999);
    expect(byCue('ambience_rain_glass')).toHaveLength(1);
    await advance(1);
    expect(byCue('ambience_rain_glass')[1]!.playing).toBe(true);
    audio.setAdShowing(true);
    expect(byCue('ambience_rain_glass')[1]!.playing).toBe(true);
    audio.setAdShowing(false);
    release();
    audio.setAdShowing(true);
    audio.setAdShowing(false);
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    audio.setAdShowing(true);
    audio.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(byCue('reward_comp')).toHaveLength(0);
  });

  it('plays an earned ad reward when the app becomes active after the ad closes', async () => {
    const { audio, background, foreground, byCue } = fixture();
    await settle();
    audio.setAdShowing(true);
    background();
    audio.setAdShowing(false);
    audio.playAdReward();
    expect(byCue('reward_comp')).toHaveLength(0);
    foreground();
    await settle();
    expect(byCue('reward_comp')[0]!.play).toHaveBeenCalledOnce();
    background();
    foreground();
    await settle();
    expect(byCue('reward_comp')).toHaveLength(1);
  });

  it('retries hung audio mode automatically for rain and drops delayed transient cues', async () => {
    let late!: () => void;
    let ready!: () => void;
    const setup = vi.fn<AudioDependencies['setAudioMode']>()
      .mockImplementationOnce(() => new Promise(resolve => { late = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
    const { audio, byCue, players } = fixture({ setAudioMode: setup });
    audio.requestAmbience();
    await settle();
    audio.play('ui_open');
    audio.play('garden_plant');
    await advance(3999);
    expect(setup).toHaveBeenCalledOnce();
    expect(players).toHaveLength(0);
    await advance(1);
    expect(setup).toHaveBeenCalledTimes(2);
    audio.play('ui_tap');
    audio.play('garden_move');
    late();
    await advance(251);
    expect(players).toHaveLength(0);
    ready();
    await settle();
    expect(players.map(({ id }) => id)).toEqual(['ambience_rain_glass']);
    expect(byCue('ambience_rain_glass')[0]!.playing).toBe(true);
  });

  it('rejects blurred sequence cues waiting on policy or rewind and leaves playing cues alone', async () => {
    const { audio, mayPlay, byCue } = fixture();
    let focused = true;
    const isCurrent = () => focused;
    await settle();
    audio.play('ui_open', isCurrent);
    const open = byCue('ui_open')[0]!;
    open.end();
    let rewound!: () => void;
    open.seekTo.mockImplementationOnce(() => new Promise(resolve => { rewound = resolve; }));
    await advance(120);
    audio.playCueSequence(['ui_open'], 0, 220, isCurrent);
    await settle();
    expect(open.seekTo).toHaveBeenCalledOnce();
    audio.play('ui_tab', isCurrent);
    focused = false;
    rewound();
    await settle();
    expect(open.play).toHaveBeenCalledOnce();
    expect(byCue('ui_tab')[0]!.playing).toBe(true);

    focused = true;
    await advance(2000);
    let allow!: (allowed: boolean) => void;
    mayPlay.mockImplementationOnce(() => new Promise(resolve => { allow = resolve; }));
    audio.playCueSequence(['ui_tap', 'garden_plant'], 0, 50, isCurrent);
    await advance(50);
    focused = false;
    allow(true);
    await settle();
    expect(byCue('ui_tap')).toHaveLength(0);
    expect(byCue('garden_plant')).toHaveLength(0);
  });

  it('rejects a screen cue that loses focus while audio mode is pending', async () => {
    let ready!: () => void;
    const { audio, players } = fixture({
      setAudioMode: () => new Promise(resolve => { ready = resolve; }),
    });
    await settle();
    let focused = true;
    audio.play('weather_frost', () => focused);
    focused = false;
    ready();
    await settle();
    expect(players).toHaveLength(0);
  });

  it('retries rejected audio mode and policy operations and backs off on create failures', async () => {
    const setup = vi.fn<AudioDependencies['setAudioMode']>().mockRejectedValueOnce(new Error('mode')).mockResolvedValue(undefined);
    const check = vi.fn<NonNullable<AudioDependencies['mayPlay']>>().mockRejectedValueOnce(new Error('policy')).mockResolvedValue(true);
    const { audio, createPlayer } = fixture({ setAudioMode: setup, mayPlay: check });
    await settle();
    audio.play('ui_tap');
    expect(createPlayer).not.toHaveBeenCalled();
    await advance(2000);
    createPlayer.mockImplementationOnce(() => { throw new Error('create'); });
    audio.play('ui_tap');
    await settle();
    audio.play('ui_tap');
    await advance(249);
    audio.play('ui_tap');
    expect(createPlayer).toHaveBeenCalledTimes(1);
    await advance(1);
    audio.play('ui_tap');
    await settle();
    expect(createPlayer).toHaveBeenCalledTimes(2);
    expect(setup).toHaveBeenCalledTimes(2);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('handles throwing playback and removal, and rejected seeks without leaking slots', async () => {
    const { audio, createPlayer, last, byCue } = fixture();
    await settle();
    const bad = new FakePlayer();
    bad.play.mockImplementationOnce(() => { throw new Error('play'); });
    bad.remove.mockImplementationOnce(() => { throw new Error('remove'); });
    createPlayer.mockReturnValueOnce(bad);
    expect(() => audio.play('ui_tap')).not.toThrow();
    expect(bad.release).toHaveBeenCalledOnce();
    await advance(250);
    audio.play('ui_tap');
    const tap = last();
    tap.end();
    tap.seekTo.mockRejectedValueOnce(new Error('seek'));
    await advance(60);
    audio.play('ui_tap');
    await settle();
    expect(tap.remove).toHaveBeenCalledOnce();
    await advance(250);
    audio.play('ui_tap');
    expect(byCue('ui_tap')[1]!.playing).toBe(true);
  });

  it('disposes idempotently, clears timers and ignores stale stop and release handles', async () => {
    const { audio, unobserve, unsubscribe, byCue, players } = fixture();
    const release = audio.requestAmbience();
    await settle();
    const stop = audio.play('ui_open');
    audio.playAfter('harvest_coins', 300);
    audio.dispose();
    audio.dispose();
    stop();
    release();
    audio.play('shop_buy')();
    audio.requestAmbience()();
    await advance(31_000);
    expect(byCue('harvest_coins')).toHaveLength(0);
    expect(players).toHaveLength(2);
    expect(players.every(({ player }) => player.remove.mock.calls.length === 1)).toBe(true);
    expect(unobserve).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
