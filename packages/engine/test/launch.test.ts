import { expect, it, vi } from 'vitest';
import {
  FIRST_FRONT, OFFER_GOVERNANCE, REACTIONS, SPECIES_RULES, WEATHER, buildCascadeTimeline, buildGardenStormPayload,
  canonicalArtIdV1, harvestPlant, isFlora, raidBeacon, resolveSingleStrike, resolveStorm, rollWeightAtLeast,
  selectStormRack, unleashBottle, unleashJar,
} from '../src/index.js';
import type { Board, CascadeBeat, FloraPiece, Plant, StrikeWeather } from '../src/index.js';

function flora(cell: number, overrides: Partial<Plant> = {}): FloraPiece {
  return { kind: 'flora', cells: [cell], plant: { id: String(cell), rarity: 'common', baseValue: 25,
    strikes: [], weightGrams: 1234, checksUsed: 0, goodReactions: 0, glassShell: false, overloadUsed: false,
    releasedTransfers: 0, ...overrides } };
}
const garden = (...pieces: Board['pieces']): Board => ({ rows: 3, columns: 4, pieces });
const options = { nowMs: 0, decideShatter: () => false, weightRandom: () => () => 0 };
const front = { ...options, provenance: 'first_front' } as const;
const bolt = { weather: 'lightning', wind: 'N' } as const;
const wet = { strikes: ['rain'] } as const;
const sprint = { provenance: 'first_front', noFractureDrop: true } as const;
const hits = (result: ReturnType<typeof resolveStorm>) => result.events.flatMap(event =>
  event.kind === 'resolution' ? [event.candidate.cell] : []);

it('freezes the opening hand, timing, two heavy seeds and ad limits', () => {
  expect(FIRST_FRONT.deck.slice(0, 3)).toEqual(expect.arrayContaining(['rain', 'lightning']));
  expect(FIRST_FRONT.deck).toHaveLength(12);
  expect(FIRST_FRONT.seeds.map(seed => seed.weight_floor_grams)).toEqual([null, 10_000, null, null, null, 50_000, null, null]);
  expect(FIRST_FRONT.seeds.every(seed => seed.bound && seed.no_fracture_drop && Object.isFrozen(seed))).toBe(true);
  expect(FIRST_FRONT).toMatchObject({ fastJars: 6, fastIntervalMs: 25000, slowIntervalMs: 60000, expiryMs: 86400000 });
  expect(OFFER_GOVERNANCE.rewardedAds).toMatchObject({ perDay: 6, restockPeek: 1, shatterSeed: 1 });
  expect(Object.keys(SPECIES_RULES).length).toBeGreaterThanOrEqual(6);
  expect(canonicalArtIdV1('sp_mythic_03', 'mythic')).toBe('fulmen_coil');
});

it('reserves only distinct missed storms within the age and UTC caps', () => {
  const epochs = FIRST_FRONT.deck.map((weather, id) => ({ id, storm: { ...bolt, weather } }));
  expect(selectStormRack([epochs[0]!, epochs[0]!, epochs[1]!, { id: 2, storm: { ...bolt, weather: 'clear' } }], 0, 0)).toBeNull();
  expect(selectStormRack(epochs, 0, 0)?.epochIds).toEqual([0, 1, 2]);
  expect(selectStormRack(epochs, 86_400_000, 2)?.epochIds).toEqual([0, 1, 2, 3, 4]);
  expect(selectStormRack(epochs, 86_400_000, 3)).toBeNull();
});

it('clamps a single two-draw weight roll without changing the upper tail', () => {
  const draw = vi.fn(() => 0);
  expect(rollWeightAtLeast(draw, 50_000)).toBe(50_000);
  expect(draw).toHaveBeenCalledTimes(2);
  expect(rollWeightAtLeast(() => 0, 0)).toBe(1000);
  expect(rollWeightAtLeast(() => .999999, 10_000)).toBeGreaterThan(1_000_000);
  for (const floor of [NaN, Infinity, -1, 0.1, 4_500_001]) expect(() => rollWeightAtLeast(draw, floor)).toThrow();
  expect(draw).toHaveBeenCalledTimes(2);
});

it('blocks the mature Mythic exploit before spatial targeting, gating and secondary rewards', () => {
  const board = garden(...[0, 1, 2, 3].map(cell => flora(cell, { rarity: 'mythic', baseValue: 250, ...wet })));
  const gate = vi.fn(() => 'apply' as const);
  for (const weather of FIRST_FRONT.deck) for (const wind of WEATHER.winds) {
    const result = unleashJar(board, { weather, wind }, { ...front, strikeGate: gate });
    expect(result).toEqual({ board, events: [] });
  }
  expect(gate).not.toHaveBeenCalled();
  const mixed = garden(flora(0, { ...wet, ...sprint }), flora(4, wet), flora(1, { ...wet, provenance: 'experiment' }),
    flora(2, { ...wet, ...sprint, rarity: 'mythic' }), flora(3, { ...wet, rarity: 'mythic' }));
  expect(hits(unleashJar(mixed, bolt, front))).toEqual([0]);
  expect(hits(resolveStorm(mixed, bolt, options))).toEqual([3, 4]);
  expect(hits(unleashBottle({ jar: { weather: 'lightning', expiresAtMs: 1 } }, mixed, 'N', 'personal', options))).toEqual([3, 4]);
  expect(hits(resolveSingleStrike(mixed, { cell: 0, weather: 'frost', source: 'weather' }, options))).toEqual([]);
  const fractured = unleashJar(garden(flora(0, { ...sprint, strikes: ['frost'] })), bolt, front).board.pieces[0]!;
  if (!isFlora(fractured)) throw new Error('Missing plant');
  expect(harvestPlant(fractured.plant, { account: 'a', nowMs: 0 }).seeds).toEqual([]);
});

it('opts into spatial passives only in the open garden, leaving standardized trays and private jars alone', () => {
  const board = garden(flora(1, wet), flora(4, wet), flora(5, wet), flora(6, wet));
  const withArt = { ...options, openGardenArt: () => 'fulmen_coil' as const };
  const arcs = (result: ReturnType<typeof resolveStorm>) => result.events.filter(e => e.kind === 'strike' && e.phase === 6);
  const layout = garden(flora(1, wet), flora(4, wet), flora(5, wet), flora(6, wet),
    { kind: 'mist_fern', cell: 0 }, { kind: 'mist_fern', cell: 2 });
  const horizontal = { ...bolt, wind: 'W' } as const;
  const coil = garden(flora(5, wet), flora(6, wet), flora(9, wet), { kind: 'copper_reed', cell: 4, redirect: 'E' },
    { kind: 'mist_fern', cell: 8 });
  expect(arcs(resolveStorm(coil, horizontal, options))).toHaveLength(1);
  expect(arcs(resolveStorm(coil, horizontal, withArt))).toHaveLength(2);
  expect(hits(resolveStorm(layout, bolt, { ...options, openGardenArt: () => 'stormvein_orchid' }))).toContain(4);
  const frost = { ...bolt, weather: 'frost' } as const;
  expect(hits(resolveStorm(garden(flora(0), flora(4)), frost, { ...options, openGardenArt: () => 'blackglass_thistle' })))
    .toEqual([0]);
  expect(hits(resolveStorm(garden(flora(0), flora(4)), { ...bolt, weather: 'rain' },
    { ...options, openGardenArt: () => 'gutter_umbel' }))).toEqual([0]);
  expect(hits(resolveStorm(coil, horizontal, { ...options, openGardenArt: p => p.id === '9' ? 'rainspoon' : 'brinewick' })))
    .toEqual([5, 9]);
  expect(hits(resolveStorm(board, bolt, { ...options, openGardenArt: () => 'night_sail' })))
    .toEqual(hits(resolveStorm(board, { ...bolt, wind: 'E' }, options)));
  for (const art of Object.keys(SPECIES_RULES) as (keyof typeof SPECIES_RULES)[]) {
    const fixed = { ...options, fixedWeight: true };
    expect(resolveStorm(coil, horizontal, { ...fixed, openGardenArt: () => art })).toEqual(resolveStorm(coil, horizontal, fixed));
  }
  const hook = vi.fn(withArt.openGardenArt);
  unleashJar(garden(flora(0, sprint)), bolt, { ...front, openGardenArt: hook });
  expect(hook).not.toHaveBeenCalled();
});

it('keeps experiments isolated from ordinary plants, wallet postings and fracture rewards', () => {
  const board = garden(flora(0, { provenance: 'experiment', strikes: ['frost'] }), flora(1));
  const result = unleashJar(board, bolt, { ...options, provenance: 'experiment' });
  expect(hits(result)).toEqual([0]);
  const piece = result.board.pieces[0]!;
  if (!isFlora(piece)) throw new Error('Missing plant');
  expect(harvestPlant(piece.plant, { account: 'a', nowMs: 0 })).toMatchObject({ grossSuncoins: 0, postings: [], seeds: [] });
});

it('never serializes candidates, unrevealed gains or hidden shatter payouts', () => {
  const header = { ...bolt, stormId: 's', resolvedAtMs: 42, source: 'epoch' } as const;
  const project = (strikes: StrikeWeather[], weightGrams: number) => buildGardenStormPayload(header,
    resolveStorm(garden(flora(0, { strikes, weightGrams })), bolt, { ...options, decideShatter: () => true }), () => 'brinewick');
  expect(project([], 1234)).toEqual(project([], 89999));
  expect(project(['frost'], 1234)).toEqual(project(['frost'], 89999));
  const hidden = project(['frost'], 1234);
  expect(hidden.preShatterSnapshots).toEqual([{ plantId: '0', cells: [0], artId: 'brinewick', strikes: ['frost'],
    shatterProbability: 0.15, reactionClass: 'bad' }]);
  expect(hidden.settlements).toEqual([]);
  expect(JSON.stringify(hidden)).not.toMatch(/weight|appraisal|candidate|revealedGain/i);
  expect(project(['rain', 'frost'], 1234).settlements[0]?.netSuncoins).toBeGreaterThan(0);
  expect(project(['rain'], 1234).beats.at(-1)).toMatchObject({ phase: 7, revealedGain: expect.any(Number) });
});

it.each(Object.entries(REACTIONS) as [keyof typeof REACTIONS, typeof REACTIONS[keyof typeof REACTIONS]][])(
  'projects the exact rolled probability and effective class for %s', (id, reaction) => {
    const [previous, weather] = reaction.pair;
    const strikes = [...(['rain', 'lightning', 'frost', 'blood_moon', 'aurora'] as const)
      .filter(item => item !== previous && item !== weather).slice(0, 2), previous];
    for (const inverted of [false, true]) {
      const cell = flora(0, { strikes, checksUsed: strikes.length });
      const storm = { ...bolt, weather };
      const result = resolveSingleStrike(garden(cell), { cell: 0, weather, source: 'weather' }, {
        ...options, decideShatter: () => true, ...(inverted ? { inversion: id } : {}),
      });
      const payload = buildGardenStormPayload({ ...storm, source: 'queued', stormId: 'r', resolvedAtMs: 0 }, result, () => 'brinewick');
      const reactionClass = ((reaction.class === 'good') !== inverted) ? 'good' : 'bad';
      const shatterProbability = reactionClass === 'bad' ? 0.60 : 0.30;
      expect(payload.beats.at(-1)).toMatchObject({ outcome: 'shattered', reaction: id, reactionClass, shatterProbability });
      expect(payload.preShatterSnapshots).toMatchObject([{ reactionClass, shatterProbability }]);
    }
  },
);

it('skips empty phases, preserves fern and arc order, then sorts safe gains and ends with shatters', () => {
  const strike = { cell: 0, depth: 3, weather: 'lightning', reaction: null } as const;
  const pop = { ...strike, phase: 7, kind: 'resolution', outcome: 'accepted' } as const;
  const beats: CascadeBeat[] = [
    { ...pop, phase: 1 }, { ...strike, phase: 6, kind: 'strike' }, { ...strike, phase: 6, kind: 'reaction' },
    { ...pop, outcome: 'shattered' }, { ...pop, cell: 1, revealedGain: 200 }, { ...pop, cell: 2, revealedGain: 10 },
  ];
  const timeline = buildCascadeTimeline(Object.freeze(beats), 3700);
  expect(timeline.map(t => t.startMs)).toEqual([0, 220, 220, 440, 660, 880]);
  expect(timeline.slice(3).map(t => t.beat.cell)).toEqual([2, 1, 0]);
  expect(buildCascadeTimeline([], 0)).toEqual([]);
  for (const budget of [0, 1, 60, 3700, 4800]) {
    const full = buildCascadeTimeline([...beats, ...Array<CascadeBeat>(16).fill(pop)], budget);
    expect(full.every(t => t.startMs >= 0 && t.durationMs >= 0 && t.startMs + t.durationMs <= budget)).toBe(true);
  }
  for (const invalid of [-1, Infinity, NaN]) expect(() => buildCascadeTimeline(beats, invalid)).toThrow();
});

it('honors the separate onboarding shield and never exposes practice fruit', () => {
  const account = { balance: 0, charges: 0, shields: 0, voluntaryHold: true, immunityUntil: 1, onboardingImmunityUntil: 10 };
  const fruit = { owner: 'a', bedId: 'b', stacks: 4, suncoins: 100, releasedTransfers: 0 };
  const clock = { quiet: { startMinute: 0, durationMinutes: 0 }, offsetMinutes: 0 };
  expect(raidBeacon(account, fruit, clock, 2).exposed).toBe(false);
  expect(raidBeacon(account, fruit, clock, 10).exposed).toBe(true);
  expect(raidBeacon(account, { ...fruit, privateGarden: true }, clock, 10).exposed).toBe(false);
});
