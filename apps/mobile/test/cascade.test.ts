import { buildGardenStormPayload, resolveStorm, type Board, type CascadeBeat, type GardenStormPayload, type Plant,
  type StrikeWeather } from '@bloomshock/engine';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { cascadeEffects, cascadeNote } from '../src/audio/events';
import { cascadeFrame, cascadeMoments, decodeGardenStorm, localStorm, planCascade, takeStorm, withWaitingPlants } from '../src/conservatory/cascade';
import { actualShatterPercent, heartbeatMs, needsHeartbeat } from '../src/conservatory/risk';
import { playCascade } from '../src/conservatory/useCascade';
import { shatterLosses } from '../src/conservatory/shatter';
import { strikeFeedback } from '../src/conservatory/view';
import { cascadeHaptic, shatterHaptic } from '../src/platform/haptics';
import { boardScene } from '../src/renderer/scene';
import { resolveMarks } from '../src/renderer/resolve-feedback';

const native = vi.hoisted(() => ({ log: [] as string[] }));
vi.mock('expo-haptics', () => ({
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  selectionAsync: async () => { native.log.push('select'); },
  impactAsync: async (style: string) => { native.log.push(style); },
  notificationAsync: async (type: string) => { native.log.push(type); },
}));

const motion = { reducedMotion: false, shelled: new Set<number>() };
const pop = (cell: number, extra: Partial<Extract<CascadeBeat, { kind: 'resolution' }>> = {}): CascadeBeat =>
  ({ kind: 'resolution', phase: 7, cell, weather: 'rain', depth: 2, reaction: null, outcome: 'accepted', ...extra } as CascadeBeat);
const payload = (beats: readonly CascadeBeat[], extra: Partial<GardenStormPayload> = {}): GardenStormPayload => ({
  version: 2, stormId: 'storm', resolvedAtMs: 1_000, weather: 'rain', wind: 'N', source: 'epoch', rows: 3, columns: 4, beats,
  preShatterSnapshots: [], settlements: [], ...extra,
});
const plant = (id: string, strikes: StrikeWeather[], extra: Partial<Plant> = {}): Plant => ({ id, rarity: 'common', baseValue: 25,
  weightGrams: 87_654, strikes, checksUsed: strikes.length, goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0, ...extra });
const shatterStorm = payload([pop(0, { revealedGain: 40 }), pop(1, { revealedGain: 900 }), pop(5, { outcome: 'shattered', depth: 5 })], {
  preShatterSnapshots: [{ plantId: 'lost', cells: [5], artId: 'brinewick', strikes: ['rain', 'lightning'] }],
  settlements: [{ plantId: 'lost', provenance: 'ordinary', netSuncoins: 33 }],
});

describe('garden.storm intake', () => {
  const event = (stormId: string, createdAtMs: number) =>
    ({ id: 1, topic: 'garden.storm', createdAtMs, payload: payload([pop(0)], { stormId }) });

  it('plays the newest fresh storm once, however often a sync repeats it', () => {
    const seen = new Set<string>();
    const events = [event('a', 9_000), event('b', 9_500)];
    expect(takeStorm(events, seen, 10_000)?.stormId).toBe('b');
    expect(takeStorm(events, seen, 10_000)).toBeUndefined();
    expect(takeStorm([event('late', 1_000)], seen, 10_000)).toBeUndefined();
    expect([...seen]).toEqual(['a', 'b', 'late']);
  });

  it('rejects malformed storms so their legacy strikes can play, and drops a first-strike gain', () => {
    for (const bad of [null, {}, { ...payload([]), version: 1 }, payload([pop(12)]), payload([pop(0, { depth: 6 })]),
      payload([{ kind: 'constructor', phase: 1, cell: 0 } as unknown as CascadeBeat]),
      { ...payload([]), preShatterSnapshots: [{ plantId: 'x', cells: [], artId: 'brinewick', strikes: [] }] }]) {
      expect(decodeGardenStorm(bad)).toBeUndefined();
    }
    const storm = decodeGardenStorm(payload([pop(0, { depth: 1, revealedGain: 5_000 }), pop(1, { revealedGain: 70 })]))!;
    const frame = cascadeFrame(storm, planCascade(storm, motion), Infinity);
    expect(frame.pops.map(item => item.text)).toEqual(['Struck', '✦ +70']);
    expect(frame.total).toBe(70);
  });

  it('accepts what the engine really emits', () => {
    const board: Board = { rows: 3, columns: 4, pieces: [
      { kind: 'flora', cells: [0], plant: plant('a', ['rain']) }, { kind: 'flora', cells: [1], plant: plant('b', ['rain']) },
      { kind: 'mist_fern', cell: 6 }, { kind: 'flora', cells: [2], plant: plant('c', []) }] };
    const result = resolveStorm(board, { weather: 'lightning', wind: 'N' }, { nowMs: 0, fixedWeight: true, decideShatter: () => false });
    const built = buildGardenStormPayload({ stormId: 's', resolvedAtMs: 0, weather: 'lightning', wind: 'N', source: 'epoch' },
      result, () => 'brinewick');
    expect(decodeGardenStorm(JSON.parse(JSON.stringify(built)))).toEqual(built);
  });
});

describe('cascade choreography', () => {
  it('uses inverted Conducted odds for both the heartbeat and the loss card', () => {
    const specimen = plant('inverted', ['frost', 'aurora', 'rain']);
    const board: Board = { rows: 2, columns: 2, pieces: [{ kind: 'flora', cells: [0], plant: specimen }] };
    const result = resolveStorm(board, { weather: 'lightning', wind: 'N' }, {
      nowMs: 0, inversion: 'conducted', decideShatter: () => true,
    });
    const built = buildGardenStormPayload({ stormId: 'inversion', resolvedAtMs: 0, weather: 'lightning', wind: 'N', source: 'epoch' },
      result, () => 'brinewick');
    const decoded = decodeGardenStorm(JSON.parse(JSON.stringify(built)))!;
    expect(shatterLosses(decoded, new Map())[0]?.shatterPercent).toBe(60);
    expect(planCascade(decoded, motion).heartbeat?.cells).toEqual([0]);

    const [snapshot] = built.preShatterSnapshots;
    const noRoll = { ...built, beats: built.beats.map(beat => beat.kind === 'resolution'
      ? { ...beat, shatterProbability: 2, reactionClass: 'bogus' } : beat),
    preShatterSnapshots: [{ ...snapshot, shatterProbability: -1, reactionClass: 'bad' }] };
    const fallback = decodeGardenStorm(noRoll)!;
    expect(shatterLosses(fallback, new Map())[0]?.shatterPercent).toBe(60);
    expect(planCascade(fallback, motion).heartbeat?.cells).toEqual([0]);
  });
  it('counts up safe gains, silences the board for 120 ms, then shatters', () => {
    const plan = planCascade(shatterStorm, motion);
    const last = plan.steps.at(-1)!;
    expect(last.beat).toMatchObject({ outcome: 'shattered' });
    expect(last.revealMs - last.startMs).toBe(120);
    expect(plan.endMs).toBeLessThanOrEqual(3_700);
    const effects = cascadeEffects(plan);
    expect(effects.flatMap(effect => effect.cues)).toEqual(['cascade_01', 'cascade_02', 'plant_shatter']);
    expect(effects.find(effect => effect.hush)).toMatchObject({ atMs: last.startMs, cues: [] });
    const held = cascadeFrame(shatterStorm, plan, last.startMs);
    expect(held).toMatchObject({ frozen: [5], shattered: 0, salvage: 0, total: 940 });
    expect(held.waiting).toHaveLength(1);
    expect(cascadeFrame(shatterStorm, plan, last.revealMs)).toMatchObject({ frozen: [], waiting: [], shattered: 1, salvage: 33 });
    expect(cascadeMoments(plan)).toContain(last.revealMs);
  });

  it('keeps a shattered plant on its bed until its turn, unless that bed is in use', () => {
    const { waiting } = cascadeFrame(shatterStorm, planCascade(shatterStorm, motion), 0);
    expect(withWaitingPlants([], waiting, 4)).toMatchObject([{ id: 'lost', cellId: 5, speciesId: 'brinewick', reactions: ['conducted'] }]);
    const titan = { id: 'titan', cellId: 0, speciesId: 'titan', rarity: 'mythic', footprint: 2 } as const;
    expect(withWaitingPlants([titan], waiting, 4)).toEqual([titan]);
  });

  it('beats for 0.8 s only when a plant can really be lost, and marks survivors too', () => {
    const risky = payload([pop(0, { depth: 4 }), pop(1, { depth: 5, outcome: 'shattered' }), pop(2)]);
    const plan = planCascade(risky, motion);
    expect(plan.heartbeat?.cells).toEqual([0, 1]);
    expect(Math.min(...plan.steps.map(step => step.startMs))).toBe(plan.heartbeat!.startMs + heartbeatMs);
    expect(planCascade(payload([pop(0, { depth: 4 })]), { ...motion, shelled: new Set([0]) }).heartbeat).toBeUndefined();
    expect(planCascade(payload([pop(0, { depth: 5, outcome: 'intercepted' })]), motion).heartbeat).toBeUndefined();
    // This strike creates the shell, so nothing protected the plant from it.
    expect(planCascade(payload([pop(0, { depth: 5, reaction: 'glasswort' })]), { ...motion, shelled: new Set([0]) }).heartbeat).toBeDefined();
    expect(needsHeartbeat(actualShatterPercent(45, false))).toBe(true);
    expect(needsHeartbeat(actualShatterPercent(44, false))).toBe(false);
    expect(needsHeartbeat(actualShatterPercent(95, true))).toBe(false);
  });

  it('freezes a shelled plant for 200 ms, then cheats death without any loss', () => {
    const storm = payload([pop(3, { depth: 5, outcome: 'intercepted' })]);
    const plan = planCascade(storm, motion);
    const [step] = plan.steps;
    expect(step!.revealMs - step!.startMs).toBe(200);
    expect(cascadeFrame(storm, plan, step!.startMs)).toMatchObject({ frozen: [3], pops: [] });
    expect(cascadeFrame(storm, plan, step!.revealMs)).toMatchObject({ frozen: [], shattered: 0, salvage: 0,
      pops: [{ cell: 3, text: 'CHEATED', tone: 'crystal' }] });
    const effects = cascadeEffects(plan);
    expect(effects.flatMap(effect => effect.cues)).toEqual(['shield_up']);
    expect(effects.some(effect => effect.shatter)).toBe(false);
  });

  it('shows every result at once with reduced motion, with one note and no buildup', () => {
    const storm = payload([pop(0, { depth: 4 }), pop(1, { depth: 4 }), pop(2, { outcome: 'intercepted' })]);
    const plan = planCascade(storm, { ...motion, reducedMotion: true });
    expect(plan).toMatchObject({ endMs: 0 });
    expect(plan.heartbeat).toBeUndefined();
    expect(cascadeFrame(storm, plan, 0)).toMatchObject({ playing: false, frozen: [], pops: { length: 3 } });
    expect(cascadeEffects(plan)).toMatchObject([{ cues: ['shield_up', 'cascade_02'] }]);
  });

  it('stamps the cascade multipliers on the beds that popped', () => {
    const beats = [pop(0, { depth: 3 }), pop(1, { depth: 3, reaction: 'conducted' }), pop(2, { outcome: 'shattered' })];
    expect(resolveMarks({ atMs: 0, events: [], beats }, boardScene('3x4', 336, 320, []), [])).toEqual([
      { cell: 0, multiplier: 3, reaction: false }, { cell: 1, multiplier: 1.5, reaction: true }]);
  });

  it('hides the weight of a first strike offline, where the raw events carry it', () => {
    const board: Board = { rows: 2, columns: 2, pieces: [{ kind: 'flora', cells: [0], plant: plant('p', []) }] };
    const events = resolveStorm(board, { weather: 'rain', wind: 'N' }, { nowMs: 0, fixedWeight: true, decideShatter: () => false }).events;
    expect(strikeFeedback(events, 'x').pops[0]!.text).toBe('Struck');
    expect(strikeFeedback(events, 'x', true).pops[0]!.text).toMatch(/^✦ /);
    const storm = localStorm({ atMs: 5, weather: 'rain', events }, { offline: { board, queue: [] }, species: { p: 'sp_common_02' } }, 'N');
    expect(JSON.stringify(storm)).not.toMatch(/weightGrams|revealedGain|candidate/);
    expect(cascadeFrame(storm, planCascade(storm, motion), Infinity)).toMatchObject({ total: 0, pops: [{ text: 'Struck' }] });
  });

  it('projects an offline shatter and a Titan footprint', () => {
    const board: Board = { rows: 3, columns: 4, pieces: [{ kind: 'titan', cells: [1, 2, 5, 6], plant: plant('t', ['rain', 'frost', 'aurora']) }] };
    const events = resolveStorm(board, { weather: 'blood_moon', wind: 'N' }, { nowMs: 0, fixedWeight: true, decideShatter: () => true }).events;
    const storm = localStorm({ atMs: 5, weather: 'blood_moon', events }, { offline: { board: { ...board, pieces: [] }, queue: [] }, species: { t: 'titan' } }, 'N');
    expect(storm.preShatterSnapshots).toMatchObject([{ plantId: 't', cells: [1, 2, 5, 6], artId: 'starfruit_titan' }]);
    expect(decodeGardenStorm(storm)).toEqual(storm);
  });
});

describe('pitch ladder and haptics', () => {
  beforeEach(() => { native.log = []; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('climbs eight notes and holds the last one', () => {
    expect([1, 2, 8, 9, 16].map(cascadeNote)).toEqual(['cascade_01', 'cascade_02', 'cascade_08', 'cascade_08', 'cascade_08']);
  });

  it('steps from light to heavy, then follows a shatter with an error 80 ms later', async () => {
    [1, 2, 3, 4, 5, 6].forEach(cascadeHaptic);
    expect(native.log).toEqual(['light', 'light', 'medium', 'medium', 'heavy', 'heavy']);
    native.log = [];
    shatterHaptic();
    await vi.advanceTimersByTimeAsync(79);
    expect(native.log).toEqual(['heavy']);
    await vi.advanceTimersByTimeAsync(1);
    expect(native.log).toEqual(['heavy', 'error']);
    shatterHaptic()();
    await vi.advanceTimersByTimeAsync(500);
    expect(native.log).toEqual(['heavy', 'error', 'heavy']);
  });

  it('skips during the heartbeat, cancels its second tap, and lands the remaining shatter', async () => {
    const plan = planCascade(shatterStorm, motion);
    const sound = vi.fn();
    const reveal = vi.fn();
    const playback = playCascade(plan, 1600, false, () => ({ audible: true, sound }), reveal, vi.fn());
    expect(native.log).toEqual(['light']);
    playback.skip();
    expect(reveal).toHaveBeenLastCalledWith(plan.endMs);
    expect(sound).toHaveBeenLastCalledWith(['plant_shatter'], 0, 30);
    await vi.advanceTimersByTimeAsync(300);
    expect(native.log).toEqual(['light', 'heavy', 'error']);
    playback.stop();
  });

  it('reveals a reduced-motion loss immediately and gives its cues priority over coincident results', () => {
    const plan = planCascade(shatterStorm, { ...motion, reducedMotion: true });
    expect(plan.endMs).toBe(0);
    expect(plan.heartbeat).toBeUndefined();
    expect(cascadeFrame(shatterStorm, plan, 0)).toMatchObject({ frozen: [], shattered: 1, total: 940, salvage: 33 });
    const sound = vi.fn();
    const playback = playCascade(plan, 2600, true, () => ({ audible: true, sound }), vi.fn(), vi.fn());
    expect(sound).toHaveBeenCalledExactlyOnceWith(['plant_shatter'], 0, 30);
    expect(native.log).toEqual(['heavy']);
    playback.stop();
    vi.advanceTimersByTime(100);
    expect(native.log).toEqual(['heavy']);
  });

  it('staggers lightning, reactions, and the rising note ahead of incidental cues', () => {
    const storm = payload([
      { phase: 1, kind: 'fern', cell: 0, from: 1 },
      { phase: 3, kind: 'bolt', cell: 0, outcome: 'hit' },
      { phase: 5, kind: 'reaction', cell: 0, weather: 'lightning', reaction: 'conducted', depth: 2 },
      pop(0),
    ]);
    const plan = planCascade(storm, { ...motion, reducedMotion: true });
    const sound = vi.fn();
    const playback = playCascade(plan, 2600, true, () => ({ audible: true, sound }), vi.fn(), vi.fn());
    expect(sound).toHaveBeenCalledExactlyOnceWith(['storm_lightning', 'reaction_conducted', 'cascade_01', 'weather_wet'], 0, 30);
    playback.stop();
  });
});
