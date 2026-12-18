import { describe, expect, it } from 'vitest';
import {
  applyStrike, buildCascadeTimeline, buildGardenStormPayload, dailyStormBoard, dailyStormDecisionScore,
  dailyStormMedal, dailyStormPar, dailyStormPhase, dailyStormThreats, dailyStormTray, decideDailyStorm,
  harvestPlant, matchReaction, planStrike, plantAppraisal, raidFruitFromPlant, replayOffline, resolveLoginChoice, resolveStorm, revealDailyStorm, advanceDailyStorm,
  submitDailyStormPlacement, unleashJar, updateDailyStormPlacement, validateBoard,
  DAILY_STORM, REACTIONS, SPECIES_RULES, WEATHER,
  type Board, type BoardPiece, type Plant, type ReactionId, type SpeciesArtId, type Storm, type StrikeWeather, type Wind,
} from '../src/index.js';

const strikeWeathers: readonly StrikeWeather[] = ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'];
const allWeathers: readonly (StrikeWeather | 'clear')[] = ['clear', ...strikeWeathers];
const winds: readonly Wind[] = ['N', 'E', 'S', 'W'];
const reactionIds = Object.keys(REACTIONS) as ReactionId[];

function makePlant(id: string, overrides: Partial<Plant> = {}): Plant {
  return {
    id,
    rarity: 'epic',
    baseValue: 100,
    weightGrams: 1000,
    strikes: [],
    checksUsed: 0,
    goodReactions: 0,
    glassShell: false,
    overloadUsed: false,
    releasedTransfers: 0,
    ...overrides,
  };
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) out.push([items[i]!, ...tail]);
  }
  return out;
}

describe('Engine exhaustive permutation bug bash', () => {
  it('handles every (previous, next, goodReactions, inversion) chemistry permutation without invariant violations', () => {
    const prevOptions: readonly (StrikeWeather | undefined)[] = [undefined, ...strikeWeathers];
    const inversions: readonly (ReactionId | undefined)[] = [undefined, ...reactionIds];

    for (const prev of prevOptions) {
      for (const next of strikeWeathers) {
        for (let good = 0; good <= 3; good++) {
          for (const inversion of inversions) {
            const reaction = matchReaction(prev, next, good, inversion);
            if (reaction.id !== null) {
              expect(REACTIONS[reaction.id].pair).toEqual([prev, next]);
              if (good >= 3) expect(reaction.class).not.toBe('good');
            }
            if (prev === next) continue;
            const plant = makePlant('p', {
              strikes: prev ? [prev] : [],
              checksUsed: prev ? 1 : 0,
              goodReactions: good,
            });
            const plan = planStrike(plant, next, 1_000_000, inversion);
            expect(plan).not.toBeNull();
            expect(plan!.shatterProbability).toBeGreaterThanOrEqual(0);
            expect(plan!.shatterProbability).toBeLessThanOrEqual(1);

            const survived = applyStrike(plant, plan!, { nowMs: 1_000_000, failed: false, random: () => 0.5 });
            expect(survived.outcome).toBe('accepted');
            expect(survived.plant.strikes).toEqual(prev ? [prev, next] : [next]);
            expect(survived.plant.checksUsed).toBe((prev ? 1 : 0) + 1);
            expect(plantAppraisal(survived.plant)).toBeGreaterThanOrEqual(plantAppraisal(plant));

            if (plan!.shatterProbability > 0) {
              const shattered = applyStrike(plant, plan!, { nowMs: 1_000_000, failed: true, account: 'acct' });
              expect(shattered.outcome).toBe('shattered');
              expect(shattered.plant.terminal).toBe('shatter');
              const shelled = applyStrike({ ...plant, glassShell: true }, plan!, { nowMs: 1_000_000, failed: true, account: 'acct' });
              expect(shelled.outcome).toBe('intercepted');
              expect(shelled.plant.glassShell).toBe(false);
              expect(shelled.plant.terminal).toBeUndefined();
            }
          }
        }
      }
    }
  });

  it('resolves all board sizes × weathers × winds × seasons × species passives × supports cleanly', () => {
    const speciesKeys = Object.keys(SPECIES_RULES) as SpeciesArtId[];
    const sizes: readonly [number, number][] = [[2, 2], [3, 4], [4, 4]];
    const seasons = ['S1', 'S2', 'S3'] as const;

    for (const [rows, columns] of sizes) {
      const pieces: BoardPiece[] = rows === 2
        ? [
            { kind: 'flora', cells: [0], plant: makePlant('p0', { strikes: ['rain'], checksUsed: 1 }) },
            { kind: 'flora', cells: [1], plant: makePlant('p1', { strikes: ['rain'], checksUsed: 1, glassShell: true }) },
            { kind: 'canopy', cell: 2 },
            { kind: 'copper_reed', cell: 3, redirect: 'N' },
          ]
        : [
            { kind: 'titan', cells: [0, 1, columns, columns + 1], plant: makePlant('titan', { strikes: ['rain'], checksUsed: 1 }) },
            { kind: 'flora', cells: [2], plant: makePlant('p2', { strikes: ['frost'], checksUsed: 1 }) },
            { kind: 'mist_fern', cell: 3 },
            { kind: 'canopy', cell: columns + 2 },
            { kind: 'copper_reed', cell: columns + 3, redirect: 'W' },
            { kind: 'flora', cells: [2 * columns], plant: makePlant('p3') },
            { kind: 'flora', cells: [2 * columns + 1], plant: makePlant('p4', { strikes: ['rain', 'frost', 'blood_moon'], checksUsed: 3, goodReactions: 2 }) },
          ];
      const board: Board = { rows, columns, pieces };
      validateBoard(board);

      for (const weather of allWeathers) {
        for (const wind of winds) {
          for (const season of seasons) {
            const artMap = new Map<string, SpeciesArtId>();
            board.pieces.forEach((piece, idx) => {
              if ('plant' in piece) artMap.set(piece.plant.id, speciesKeys[idx % speciesKeys.length]!);
            });
            const result = resolveStorm(board, { weather, wind }, {
              nowMs: 1_000_000,
              season,
              decideShatter: ({ cell }) => cell % 2 === 0,
              weightRandom: () => () => 0.5,
              openGardenArt: plant => artMap.get(plant.id) ?? 'brinewick',
            });
            validateBoard(result.board);
            if (weather !== 'clear') {
              const payload = buildGardenStormPayload(
                { stormId: 's', resolvedAtMs: 1_000_000, weather, wind, source: 'epoch' },
                result,
                id => artMap.get(id) ?? 'brinewick',
              );
              for (const budget of [0, 50, 500, 2000]) {
                const timeline = buildCascadeTimeline(payload.beats, budget);
                for (const item of timeline) {
                  expect(item.startMs).toBeGreaterThanOrEqual(0);
                  expect(item.durationMs).toBeGreaterThanOrEqual(0);
                  expect(item.startMs + item.durationMs).toBeLessThanOrEqual(budget);
                }
              }
            }
          }
        }
      }
    }
  });

  it('computes finite positive Par and valid medals across all 120 Daily Storm weather permutations', () => {
    const allWeatherOrders = permutations(strikeWeathers);
    expect(allWeatherOrders).toHaveLength(120);
    for (let i = 0; i < allWeatherOrders.length; i++) {
      const order = allWeatherOrders[i]!;
      const forecast: Storm[] = order.map((weather, idx) => ({ weather, wind: winds[(i + idx) % 4]! }));
      const par = dailyStormPar(forecast);
      expect(Number.isFinite(par)).toBe(true);
      expect(par).toBeGreaterThan(0);
      expect(dailyStormMedal(par, par)).toEqual({ medal: 'Storm', parDelta: 0 });
      expect(dailyStormMedal(0, par).medal).toBe('No Medal');
    }
  });

  it('preserves strict provenance isolation in unleashJar across all weathers and winds', () => {
    const board: Board = {
      rows: 3,
      columns: 4,
      pieces: [
        { kind: 'flora', cells: [0], plant: makePlant('ord', { rarity: 'common', provenance: 'ordinary' }) },
        { kind: 'flora', cells: [1], plant: makePlant('ff', { rarity: 'common', provenance: 'first_front' }) },
        { kind: 'flora', cells: [2], plant: makePlant('ff-rare', { rarity: 'rare', provenance: 'first_front' }) },
        { kind: 'flora', cells: [3], plant: makePlant('exp', { rarity: 'epic', provenance: 'experiment' }) },
        { kind: 'mist_fern', cell: 4 },
        { kind: 'canopy', cell: 5 },
      ],
    };
    for (const provenance of ['ordinary', 'first_front', 'experiment'] as const) {
      for (const weather of strikeWeathers) {
        const res = unleashJar(board, { weather, wind: 'N' }, {
          nowMs: 1_000_000,
          provenance,
          decideShatter: () => false,
          weightRandom: () => () => 0.5,
        });
        for (const piece of res.board.pieces) {
          if (!('plant' in piece)) continue;
          const p = piece.plant;
          if (provenance === 'ordinary' && p.id !== 'ord') expect(p.strikes).toEqual([]);
          if (provenance === 'first_front' && p.id !== 'ff') expect(p.strikes).toEqual([]);
          if (provenance === 'experiment' && p.id !== 'exp') expect(p.strikes).toEqual([]);
        }
      }
    }
  });

  it('handles every Daily Storm lifecycle boundary timestamp without drift or crash', () => {
    const start = 1_800_000_000_000;
    const day = Math.floor(start / 86_400_000) - 1;
    const placementMs = DAILY_STORM.placementSeconds * 1000;
    const stormMs = DAILY_STORM.stormSeconds * 1000;
    const decisionMs = DAILY_STORM.decisionSeconds * 1000;
    let attempt = revealDailyStorm('practice', day, 'perm-seed', start).attempt;
    const tray = dailyStormTray();
    attempt = updateDailyStormPlacement(attempt, [
      { pieceId: tray[0]!.id, cell: 0 },
      { pieceId: tray[1]!.id, cell: 1 },
      { pieceId: 'titan-1', cell: 5 },
      { pieceId: 'canopy-1', cell: 2 },
      { pieceId: 'mist_fern-1', cell: 4 },
      { pieceId: 'copper_reed-1', cell: 7, redirect: 'W' },
    ], start + 1_000);
    expect(dailyStormPhase(attempt, start + placementMs - 1)).toBe('placement');
    attempt = submitDailyStormPlacement(attempt, start + 5_000);
    expect(dailyStormPhase(attempt, start + placementMs - 1)).toBe('submitted');
    expect(dailyStormPhase(attempt, start + placementMs)).toBe('decision');

    for (let s = 0; s < DAILY_STORM.stormCount; s++) {
      const decStart = start + placementMs + s * stormMs;
      attempt = advanceDailyStorm(attempt, decStart);
      expect(dailyStormPhase(attempt, decStart)).toBe('decision');
      expect(dailyStormThreats(attempt.board, attempt.forecast[s]!)).toBeDefined();
      const live = attempt.board.pieces.filter(p => 'plant' in p && !p.plant.terminal);
      if (live[0] && 'plant' in live[0]) {
        attempt = decideDailyStorm(attempt, Math.min(...live[0].cells), s === 2 ? 'harvest' : 'hold', decStart + 1_000);
      }
      attempt = advanceDailyStorm(attempt, decStart + decisionMs);
      expect(dailyStormPhase(attempt, decStart + decisionMs)).toBe('resolution');
    }
    const end = start + placementMs + DAILY_STORM.stormCount * stormMs;
    attempt = advanceDailyStorm(attempt, end);
    expect(dailyStormPhase(attempt, attempt.updatedAtMs)).toBe('complete');
    expect(attempt.finishedAtMs).toBe(end);
    const score = dailyStormDecisionScore(attempt.placement, attempt.forecast, attempt.storms.map(s => s.presented));
    expect(Number.isFinite(score)).toBe(true);
    expect(score).toBeGreaterThan(0);
  });

  it('harvests fracture-pending plants cleanly and enforces daily cap across UTC midnight rollover', () => {
    const dayStart = 86_400_000 * 100;
    const frosted = makePlant('f', { strikes: ['frost'], checksUsed: 1 });
    const fractured = applyStrike(frosted, planStrike(frosted, 'lightning', dayStart)!, {
      nowMs: dayStart,
      failed: false,
    }).plant;
    expect(fractured.fracturePending).toBe(true);
    const h1 = harvestPlant(fractured, { nowMs: dayStart + 86_399_999, account: 'u', fracture: { day: 100, seedsDropped: 0 } });
    expect(h1.seeds).toHaveLength(2);
    const h2 = harvestPlant(fractured, { nowMs: dayStart + 86_399_999, account: 'u', fracture: h1.fracture });
    expect(h2.seeds).toHaveLength(2);
    const h3 = harvestPlant(fractured, { nowMs: dayStart + 86_399_999, account: 'u', fracture: h2.fracture });
    expect(h3.seeds).toHaveLength(0);
    // Exact UTC midnight rollover resets daily cap
    const h4 = harvestPlant(fractured, { nowMs: dayStart + 86_400_000, account: 'u', fracture: h3.fracture });
    expect(h4.seeds).toHaveLength(2);
    expect(h4.fracture).toEqual({ day: 101, seedsDropped: 2 });
  });

  it('honors open-garden species passives during queued offline login resolution', () => {
    const now = 1_800_000_000_000;
    const board: Board = {
      rows: 3,
      columns: 4,
      pieces: [
        { kind: 'flora', cells: [0], plant: makePlant('blk0', { strikes: ['lightning'], checksUsed: 1 }) },
        { kind: 'copper_reed', cell: 1, redirect: 'S' },
        { kind: 'flora', cells: [2], plant: makePlant('blk2', { strikes: ['lightning'], checksUsed: 1 }) },
        { kind: 'flora', cells: [4], plant: makePlant('wet1', { strikes: ['rain'], checksUsed: 1 }) },
        { kind: 'flora', cells: [5], plant: makePlant('coil', { strikes: ['aurora', 'rain'], checksUsed: 2 }) },
        { kind: 'flora', cells: [6], plant: makePlant('wet2', { strikes: ['rain'], checksUsed: 1 }) },
      ],
    };
    const art = (plant: Plant): SpeciesArtId => (plant.id === 'coil' ? 'fulmen_coil' : 'brinewick');
    const replayed = replayOffline(
      { board, queue: [] },
      [{ id: 1, atMs: now - 60_000, seed: 's1', storm: { weather: 'lightning', wind: 'N' } }],
      { userId: 'u1', openGardenArt: art },
    );
    expect(replayed.queue).toHaveLength(1);
    const resolved = resolveLoginChoice(replayed, 'hold', { nowMs: now, userId: 'u1', openGardenArt: art });
    // fulmen_coil has double_arc, so holding the queued depth-3 lightning strike queues arcs to BOTH wet1 (4) and wet2 (6).
    const arcCells = resolved.events.flatMap(e => (e.kind === 'queue' ? [e.candidate.cell] : [])).sort((a, b) => a - b);
    expect(arcCells).toEqual([4, 6]);
  });

  it('keeps experiment-provenance plants zero-suncoin and private in raidFruitFromPlant', () => {
    const exp = makePlant('exp', { provenance: 'experiment', strikes: ['rain', 'lightning', 'frost'], checksUsed: 3 });
    const fruit = raidFruitFromPlant(exp, { owner: 'def', bedId: 'b1' });
    expect(fruit.suncoins).toBe(0);
    expect(fruit.privateGarden).toBe(true);
  });

  it('disables species passives when harvestDisabled is set without weatherFrozen', () => {
    const board: Board = {
      rows: 2,
      columns: 2,
      pieces: [
        { kind: 'flora', cells: [0], plant: makePlant('sail', { harvestDisabled: true }) },
        { kind: 'flora', cells: [1], plant: makePlant('target') },
        { kind: 'canopy', cell: 2 },
      ],
    };
    const res = resolveStorm(board, { weather: 'frost', wind: 'N' }, {
      nowMs: 1_000_000,
      decideShatter: () => false,
      weightRandom: () => () => 0.5,
      openGardenArt: p => (p.id === 'sail' ? 'night_sail' : 'brinewick'),
    });
    // With wind N (not rotated to E by frozen night_sail), edge is [0, 1], so cell 1 is hit directly.
    const hits = res.events.filter(e => e.kind === 'resolution').map(e => e.candidate.cell);
    expect(hits).toEqual([1]);
  });
});
