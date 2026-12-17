import { FIRST_FRONT, STORM_RACK, isFlora, pieceCell, type Board, type GardenStormPayload, type Plant, type StrikeWeather } from '@bloomshock/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createJarHold, jarHoldMs } from '../src/conservatory/jar-hold';
import { jarOdds, oddsPops, oddsSummary } from '../src/conservatory/jar-odds';
import { dareCodes, dareFeedback, decodeSentDares, replantSeed, shatterLosses } from '../src/conservatory/shatter';
import type { PlantView } from '../src/conservatory/view';
import { applyLocalAction, createLocalGarden, tickLocalGarden } from '../src/game/local-garden';
import type { LocalGarden } from '../src/game/model';
import { loadDemo, saveDemo } from '../src/game/persistence';
import { localFirstFront, localStormRacks, startFirstFront } from '../src/game/racks';
import { DAY_MS, EPOCH_MS } from '../src/game/weather';
import { memoryStorage } from '../src/platform/storage';
import { dareUrl, planShare, shatterMessage } from '../src/share/message';

const start = Math.ceil(1_800_000_000_000 / DAY_MS) * DAY_MS;
let ids = 0;
const deps = { now: () => start, random: () => 0.25, id: () => `jar-${++ids}` };
function ready(userId = 'jar-tester'): LocalGarden {
  const garden = createLocalGarden(deps);
  return { ...garden, userId, createdAtMs: start, updatedAtMs: start, gardenStartedAtMs: start, ftue: { ...garden.ftue, step: 'complete' },
    offline: { ...garden.offline, board: { rows: 2, columns: 2, pieces: [] } } };
}
const plant = (id: string, strikes: readonly StrikeWeather[], extra: Partial<Plant> = {}): Plant => ({ id, rarity: 'common', baseValue: 25,
  weightGrams: 1_000, strikes, checksUsed: strikes.length, goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0, ...extra });
const board = (...plants: Plant[]): Board => ({ rows: 2, columns: 2, pieces: plants.map((plant, cell) => ({ kind: 'flora', cells: [cell], plant })) });

describe('First Front offline', () => {
  it('deals twelve jars, enforces the cooldown and the hand, and ends when the deck does', () => {
    let garden = startFirstFront(ready(), deps, start);
    for (const bed of [1, 2]) {
      const seed = garden.seeds.find(item => item.provenance === 'first_front')!;
      garden = applyLocalAction(garden, { type: 'plant', seedId: seed.id, bed }, deps);
    }
    expect(localFirstFront(garden, start)).toMatchObject({ active: true, remaining: FIRST_FRONT.deck.length, handRevision: 0 });
    expect(FIRST_FRONT.deck).toHaveLength(12);
    expect(() => applyLocalAction(garden, { type: 'fireFirstFront', jarIndex: 0, handRevision: 0, wind: 'N' }, deps)).toThrow('isn’t ready');
    const fired: StrikeWeather[] = [];
    while (localFirstFront(garden, garden.updatedAtMs)?.active) {
      const front = localFirstFront(garden, garden.updatedAtMs)!;
      garden = { ...garden, updatedAtMs: front.nextJarAtMs! };
      expect(() => applyLocalAction(garden, { type: 'fireFirstFront', jarIndex: 0, handRevision: front.handRevision + 1, wind: 'N' }, deps)).toThrow('jars changed');
      fired.push(front.hand[0]!);
      const hasTargets = jarOdds(garden.offline.board, front.hand[0]!, 'E', garden.updatedAtMs, 'first_front').length > 0;
      garden = applyLocalAction(garden, { type: 'fireFirstFront', jarIndex: 0, handRevision: front.handRevision, wind: 'E',
        ...(!hasTargets ? { discard: true } : {}) }, deps);
    }
    expect([...fired].sort()).toEqual([...FIRST_FRONT.deck].sort());
    expect(garden.events.length).toBeGreaterThan(0);
    expect(garden.events.every(log => log.wind === 'E')).toBe(true);
    expect(localFirstFront(garden, garden.updatedAtMs)).toMatchObject({ active: false, remaining: 0, hand: [] });
    expect(tickLocalGarden(garden, garden.updatedAtMs, garden.updatedAtMs).seeds.some(seed => seed.provenance === 'first_front')).toBe(false);
  });

  it('survives a restart mid-hand', () => {
    const storage = memoryStorage();
    const garden = startFirstFront(ready(), deps, start);
    saveDemo(storage, garden);
    expect(loadDemo(storage)?.firstFront).toEqual(garden.firstFront);
  });

  it('keeps the opening hand intact until a Sprint Seed can be struck or the player confirms a discard', () => {
    const initial = ready();
    let garden = startFirstFront({ ...initial, offline: { ...initial.offline, board: board(plant('welcome', [])) } }, deps, start);
    const front = localFirstFront(garden, start)!;
    garden = { ...garden, updatedAtMs: front.nextJarAtMs! };
    const pick = { type: 'fireFirstFront', jarIndex: 0, handRevision: front.handRevision, wind: 'E' } as const;
    expect(() => applyLocalAction(garden, pick, deps)).toThrow('no targets');
    expect(localFirstFront(garden, garden.updatedAtMs)).toMatchObject({ hand: front.hand, handRevision: 0, remaining: 12 });
    const discarded = applyLocalAction(garden, { ...pick, discard: true }, deps);
    expect(localFirstFront(discarded, garden.updatedAtMs)).toMatchObject({ handRevision: 1, remaining: 11 });
    expect(discarded.events).toEqual(garden.events);
    expect(discarded.offline.board).toEqual(garden.offline.board);
  });
});

describe('Storm Racks offline', () => {
  const away = (garden: LocalGarden, hours: number) => tickLocalGarden(garden, garden.updatedAtMs + hours * 3_600_000, null);

  it('saves missed storms as jars, three on the first day and up to five later, then spends each one once', () => {
    const first = away(ready(), 6);
    const [rack] = localStormRacks(first, first.updatedAtMs);
    expect(rack?.jars).toHaveLength(STORM_RACK.minJars);
    const later = away({ ...ready(), createdAtMs: start - 3 * DAY_MS }, 8);
    const big = localStormRacks(later, later.updatedAtMs)[0]!;
    expect(big.jars.length).toBeGreaterThanOrEqual(STORM_RACK.minJars);
    expect(big.jars.length).toBeLessThanOrEqual(STORM_RACK.maxJars);
    const { day, rackNumber } = rack!;
    let garden = first;
    const left = [...rack!.jars];
    for (let handRevision = 0; left.length; handRevision++) {
      const jarIndex = left.length - 1;
      // Each throw has fresh eligible plants, independent of previous strikes.
      garden = { ...garden, offline: { ...garden.offline, board: board(...Array.from({ length: 4 }, (_, cell) =>
        plant(`rack-${handRevision}-${cell}`, []))) } };
      garden = applyLocalAction(garden, { type: 'fireStormRack', day, rackNumber, jarIndex, handRevision, wind: 'S' }, deps);
      left.splice(jarIndex, 1);
      expect(localStormRacks(garden, garden.updatedAtMs).find(item => item.rackNumber === rackNumber)?.jars ?? []).toEqual(left);
    }
    expect(() => applyLocalAction(garden, { type: 'fireStormRack', day, rackNumber, jarIndex: 0, handRevision: 3, wind: 'S' }, deps)).toThrow();
  });

  it('keeps all ordinary jars and the hand revision when the board has no targets', () => {
    const garden = away(ready(), 6);
    const rack = localStormRacks(garden, garden.updatedAtMs)[0]!;
    const { day, rackNumber, handRevision } = rack;
    const pick = { type: 'fireStormRack', day, rackNumber, handRevision, jarIndex: 0, wind: 'S' } as const;
    expect(jarOdds(garden.offline.board, rack.jars[0]!, pick.wind, garden.updatedAtMs)).toEqual([]);
    expect(() => applyLocalAction(garden, pick, deps)).toThrow(expect.objectContaining({ code: 'NO_ELIGIBLE_STRIKES' }));
    expect(localStormRacks(garden, garden.updatedAtMs)).toEqual([rack]);
    expect(garden.events).toEqual([]);
  });

  it('applies the target guard in the ordinary rack for both online and demo players', () => {
    const readSource = (file: string) => readFileSync(new URL('../src/conservatory/' + file, import.meta.url), 'utf8');
    const rack = readSource('StormRack.tsx');
    expect(rack).toMatch(/const shared = \{[^}]*canRelease: hasTargets/);
    expect(rack).toContain('<JarRack {...shared} title="Storm Rack"');
    expect(rack).toContain('canRelease?.(weather) ?? true');
    const screen = readSource('ConservatoryScreen.tsx');
    expect(screen).toContain('offline ? demo.offline.board : garden && boardView(garden)');
    expect(screen).toContain('hasTargets={weather => readJar(weather).length > 0}');
  });

  it('never makes a rack from storms the player watched', () => {
    const garden = tickLocalGarden(ready(), start + 24 * EPOCH_MS, start);
    expect(localStormRacks(garden, garden.updatedAtMs)).toEqual([]);
  });
});

describe('jar hold', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('fires at 600 ms and puts the jar back on an early release', () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const hold = createJarHold({ onArm: jar => log.push(`arm ${jar}`), onCancel: () => log.push('cancel'), onRelease: jar => log.push(`release ${jar}`) });
    expect(jarHoldMs).toBe(600);
    hold.press(1);
    vi.advanceTimersByTime(599);
    hold.cancel();
    vi.advanceTimersByTime(600);
    expect(log).toEqual(['arm 1', 'cancel']);
    hold.press(2);
    hold.press(0);
    vi.advanceTimersByTime(600);
    hold.cancel();
    expect(log.slice(2)).toEqual(['arm 2', 'release 2']);
  });
});

describe('jar odds', () => {
  it('turns the wind with Night Sail just as the live garden does', () => {
    const garden = board(plant('sail', []), plant('other', []), plant('third', []), plant('last', []));
    expect(jarOdds(garden, 'lightning', 'N', 0).map(item => item.cell)).toEqual([0, 1]);
    expect(jarOdds(garden, 'lightning', 'N', 0, 'ordinary', specimen => specimen.id === 'sail' ? 'night_sail' : 'brinewick')
      .map(item => item.cell)).toEqual([1, 3]);
  });
  it('reads each plant from the engine, counts a shell as safe and keeps each garden separate', () => {
    const risky = ['rain', 'frost', 'lightning'] as const;
    const garden = board(plant('a', risky), plant('b', risky, { glassShell: true }), plant('c', []), plant('d', risky, { provenance: 'first_front' }));
    const odds = jarOdds(garden, 'aurora', 'N', 0);
    expect(odds.map(item => item.cell)).not.toContain(3);
    const a = odds.find(item => item.cell === 0)!, b = odds.find(item => item.cell === 1)!;
    expect(a.shatterPercent).toBeGreaterThan(0);
    expect(b).toMatchObject({ shatterPercent: 0, shellPercent: a.shatterPercent });
    expect(jarOdds(garden, 'aurora', 'N', 0, 'first_front').map(item => item.cell)).toEqual([3]);
    expect(oddsPops(odds).find(item => item.cell === 0)?.text).toBe(`${a.shatterPercent}% shatter`);
    expect(oddsPops(odds).find(item => item.cell === 1)?.text).toBe('Shelled');
    expect(oddsSummary(odds, cell => `Bed ${cell + 1}`)).toContain(`Bed 1 ${a.shatterPercent}% · Bed 2 shelled`);
    expect(oddsSummary([], String)).toContain('won’t strike anything');
    expect(garden.pieces.filter(isFlora).map(pieceCell)).toEqual([0, 1, 2, 3]);
  });
});

describe('shatter card', () => {
  const storm: GardenStormPayload = {
    version: 2, stormId: 's', resolvedAtMs: 1, weather: 'lightning', wind: 'N', source: 'epoch', rows: 2, columns: 2,
    beats: [
      { kind: 'resolution', phase: 7, cell: 0, weather: 'lightning', depth: 4, reaction: null, outcome: 'shattered' },
      { kind: 'resolution', phase: 7, cell: 1, weather: 'lightning', depth: 4, reaction: null, outcome: 'intercepted' },
    ],
    preShatterSnapshots: [{ plantId: 'lost', cells: [0], artId: 'brinewick', strikes: ['rain', 'frost', 'aurora'] }],
    settlements: [{ plantId: 'lost', provenance: 'ordinary', netSuncoins: 20 }],
  };
  const view = (plantId: string, extra: Partial<PlantView> = {}): PlantView => ({
    plantId, kind: 'flora', bedId: 'b', cells: [0], speciesId: 'brinewick', rarity: 'common', state: 'GROWING', plantedAtMs: 0, readyAtMs: 0,
    redirect: null, strikes: ['rain', 'frost', 'aurora'], checksUsed: 3, goodReactions: 0, glassShell: false, weightRange: null, weightGrams: 2_000,
    releasedTransfers: 0, overnightRiskHold: false, ...extra,
  } as PlantView);
  const seen = (extra?: Partial<PlantView>) => new Map([['lost', view('lost', extra)], ['saved', view('saved')]]);

  it('lists only plants that really broke and offers the seed ad only where the server will honour it', () => {
    const codes = dareCodes([{ topic: 'garden.dare', payload: { code: 'abc', plantId: 'lost' } }, { topic: 'garden.dare', payload: {} }]);
    const [loss, ...rest] = shatterLosses(storm, seen(), codes);
    expect(rest).toEqual([]);
    expect(loss).toMatchObject({ plantId: 'lost', salvage: 20, dareCode: 'abc', seedAd: true });
    expect(loss!.appraisal).toBeGreaterThan(0);
    for (const extra of [{ rarity: 'mythic' }, { rarity: 'prismatic' }, { provenance: 'first_front' }] as const) {
      expect(shatterLosses(storm, seen(extra))[0]?.seedAd).toBe(false);
    }
    expect(shatterLosses(storm, new Map())[0]).toMatchObject({ plantId: 'lost', seedAd: false });
  });

  it('replants like for like and never spends a rarer seed', () => {
    const seed = (id: string, rarity: 'common' | 'mythic', speciesId: string, provenance?: 'first_front') =>
      ({ id, rarity, speciesId, kind: 'flora' as const, ...(provenance ? { provenance } : {}) });
    const [loss] = shatterLosses(storm, seen());
    expect(replantSeed(loss!, [seed('m', 'mythic', 'night_sail'), seed('s', 'common', 'brinewick', 'first_front')])).toBeUndefined();
    expect(replantSeed(loss!, [seed('x', 'common', 'rainspoon'), seed('y', 'common', 'brinewick')])?.id).toBe('y');
    const [sprint] = shatterLosses(storm, seen({ provenance: 'first_front' }));
    expect(replantSeed(sprint!, [seed('y', 'common', 'brinewick'), seed('s', 'common', 'rainspoon', 'first_front')])?.id).toBe('s');
  });

  it('reports what friends did only once somebody answers', () => {
    const [dare] = decodeSentDares({ dares: [{ code: 'abc', kind: 'shatter', artId: 'brinewick', plantName: 'Brinewick', shatterPercent: 45,
      createdAtMs: 1, heldCount: 3, cashedCount: 2, survivedCount: 1 }] });
    expect(dareFeedback(dare!)).toBe('3 friends held, 2 cashed out');
    expect(dareFeedback({ heldCount: 1, cashedCount: 0 })).toBe('1 friend held, 0 cashed out');
    expect(dareFeedback({ heldCount: 0, cashedCount: 0 })).toBeUndefined();
  });

  it('sends the link on every path, with or without the picture', () => {
    const message = shatterMessage({ name: 'Brinewick', shatterPercent: 45, dareCode: 'abc' });
    expect(message.split('\n').at(-1)).toBe('https://bloomshock.the9grounds.com/h/abc');
    expect(dareUrl('abc')).toBe('https://bloomshock.the9grounds.com/h/abc');
    const image = { uri: 'file:///card.png', contentUri: 'content://card' };
    expect(planShare('android', message, image, true)).toEqual({ via: 'native', message, contentUri: 'content://card' });
    expect(planShare('android', message, image, false)).toEqual({ via: 'system', content: { message } });
    expect(planShare('ios', message, image, false)).toEqual({ via: 'system', content: { message, url: image.uri } });
    expect(planShare('ios', message, undefined, false)).toEqual({ via: 'system', content: { message } });
  });
});
