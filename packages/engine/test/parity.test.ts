import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  advanceDailyStorm, completeDailyStorm, dailyStormEmoji, dailyStormForecast, dailyStormShare, dailyStormShatterRoll,
  decideDailyStorm, effectiveCompetitiveLoadout, harvestPlant, hatchRoster, isFlora, pieceCell, starsForCopies,
  resolveStorm, revealDailyStorm, specimenEligibility, submitDailyStormPlacement, updateDailyStormPlacement,
} from '../src/index.js';
import type {
  Board, BoardPiece, ExhibitionLoadout, RankedLoadoutContext, RealizedStorm, TrayPlacement, VirtualPiece, rankedLoadout,
} from '../src/index.js';

const free: ExhibitionLoadout = {
  inventory: [], bellJar: [], paidPetStatsAndProcs: [], exhibitionRows: [], paidGuildStorms: [],
  bottledStorms: [], legacyCrates: [], fertilizers: [], specimens: [],
};

const maxSpend: ExhibitionLoadout = {
  inventory: ['paid-rare-seed-1', 'paid-rare-seed-2', 'epic-selector'],
  bellJar: ['premium-bell-jar-1', 'premium-bell-jar-2'],
  paidPetStatsAndProcs: hatchRoster('year1').map(id => id + ':' + starsForCopies(16) + '-stars'),
  exhibitionRows: [['purchased-titan'], ['purchased-epic']],
  paidGuildStorms: ['blood-moon-plaque', 'aurora-emblem', 'prismatic-tier-x'],
  bottledStorms: ['bottled-aurora'],
  // One of each season's Head-Start Crate through Year 1.
  legacyCrates: Array.from({ length: 12 }, (_, index) => 'head-start-season-' + (index + 1)),
  fertilizers: Array.from({ length: 16 }, (_, index) => 'speed-grow-' + (index + 1)),
  specimens: [{ specimenId: 'purchased-titan', purchased: true }, { specimenId: 'purchased-epic', purchased: true }],
};

const pool = [
  { virtualId: 'shared-flora-1', kind: 'flora' },
  { virtualId: 'shared-flora-2', kind: 'flora' },
  { virtualId: 'shared-titan', kind: 'titan' },
  { virtualId: 'shared-reed', kind: 'copper_reed' },
  { virtualId: 'shared-fern', kind: 'mist_fern' },
  { virtualId: 'shared-canopy', kind: 'canopy' },
] as const satisfies readonly VirtualPiece[];
const contexts = [
  { kind: 'daily_storm' },
  { kind: 'botanical_championship', standardizedPool: pool },
  { kind: 'guild_conservation_cup', virtualInventory: pool },
] as const satisfies readonly RankedLoadoutContext[];

type Loadout = ReturnType<typeof rankedLoadout>;

const cells = [0, 11, 5, 7, 4, 3] as const;
const kinds = ['flora', 'flora', 'titan', 'copper_reed', 'mist_fern', 'canopy'] as const;

function placedPieces(loadout: Loadout) {
  const available = [...loadout.pieces];
  return kinds.map((kind, index) => {
    const position = available.findIndex(piece => piece.kind === kind);
    if (position < 0) throw new Error('Missing virtual piece ' + kind);
    const [piece] = available.splice(position, 1);
    return { ...piece!, cell: cells[index]! };
  });
}

function playDailyStorm(loadout: Loadout, seed: number) {
  const start = seed * 86_400_000;
  const { attempt, ledger } = revealDailyStorm('ranked', seed, seed, start);
  const placements: TrayPlacement[] = placedPieces(loadout).map(({ virtualId, kind, cell }) =>
    ({ pieceId: virtualId, cell, ...(kind === 'copper_reed' ? { redirect: 'W' as const } : {}) }));
  let play = submitDailyStormPlacement(updateDailyStormPlacement(attempt, placements, start + 1), start + 20_000);
  for (let index = 0; index < play.forecast.length; index++) {
    const now = start + 30_000 + index * 12_000;
    play = advanceDailyStorm(play, now);
    for (const piece of play.board.pieces.filter(isFlora)) {
      if (piece.plant.terminal) continue;
      const cell = pieceCell(piece);
      play = decideDailyStorm(play, cell, index === 2 && cell === 0 ? 'harvest' : 'hold', now);
    }
  }
  play = advanceDailyStorm(play, start + 90_000);
  const completion = completeDailyStorm(play, ledger);
  return {
    state: { play, completion }, score: completion.score,
    share: dailyStormShare(seed, 'parity', play.storms, completion.score, completion.par),
    eligibility: completion.ledger.completedDay === seed,
  };
}

function playVirtualPool(loadout: Loadout, seed: number) {
  let board: Board = {
    ...loadout.board,
    pieces: placedPieces(loadout).map(({ virtualId, kind, cell }): BoardPiece => {
      if (kind === 'copper_reed') return { kind, cell, redirect: 'W' };
      if (kind === 'canopy' || kind === 'mist_fern') return { kind, cell };
      return {
        kind, cells: kind === 'titan' ? [5, 6, 9, 10] : [cell],
        plant: { id: virtualId, rarity: 'epic', baseValue: kind === 'titan' ? 600 : 120, weightGrams: 1000,
          strikes: [], checksUsed: 0, goodReactions: 0, releasedTransfers: 0, glassShell: false, overloadUsed: false },
      };
    }),
  };
  const storms: RealizedStorm[] = [];
  let score = 0;
  let fracture = { day: 0, seedsDropped: 0 };
  const forecast = dailyStormForecast(seed);
  for (const [index, storm] of forecast.entries()) {
    const harvested: number[] = [];
    let appraisal = 0;
    const harvest = (piece: BoardPiece, final: boolean): BoardPiece => {
      if (!isFlora(piece) || piece.plant.terminal || (!final && (index !== 2 || pieceCell(piece) !== 0))) return piece;
      const result = harvestPlant(piece.plant, { nowMs: index, account: 'virtual', fracture });
      fracture = result.fracture;
      harvested.push(pieceCell(piece));
      appraisal += result.appraisal;
      return { ...piece, plant: result.plant };
    };
    board = { ...board, pieces: board.pieces.map(piece => harvest(piece, false)) };
    const resolved = resolveStorm(board, storm, {
      nowMs: index,
      fixedWeight: true,
      decideShatter: ({ cell, plan }) => dailyStormShatterRoll(seed, cell, plan.depth) < plan.shatterProbability,
    });
    board = index === forecast.length - 1 ? { ...resolved.board, pieces: resolved.board.pieces.map(piece => harvest(piece, true)) }
      : resolved.board;
    score += appraisal;
    storms.push({ board, events: resolved.events, harvested, appraisal, presented: {} });
  }
  // These contexts have no dedicated share formatter. Compare their replay emoji output.
  return { state: { board, storms, fracture }, score, share: storms.map(storm => dailyStormEmoji(storm)).join(''),
    eligibility: board.pieces.filter(isFlora).every(piece =>
      loadout.pieces.some(virtual => virtual.virtualId === piece.plant.id)) };
}

function resolveRanked(context: RankedLoadoutContext, account: ExhibitionLoadout, seed: number) {
  const loadout = effectiveCompetitiveLoadout(context, account);
  return context.kind === 'daily_storm' ? playDailyStorm(loadout, seed) : playVirtualPool(loadout, seed);
}

function assertParity(a: ReturnType<typeof resolveRanked>, b: ReturnType<typeof resolveRanked>) {
  expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  expect(Object.is(a.score, b.score)).toBe(true);
}

describe('mandatory CI Competitive Parity (§5.2)', () => {
  for (const context of contexts) {
    it('preserves state, score, share and eligibility in ' + context.kind, () => {
      const trace = createHash('sha256');
      for (let seed = 1; seed <= 64; seed++) {
        const first = resolveRanked(context, free, seed);
        const second = resolveRanked(context, maxSpend, seed);
        expect(first.eligibility).toBe(true);
        assertParity(first, second);
        trace.update(JSON.stringify(first));
      }
      // Full state, score, share and eligibility from the same 64 seeds at 9904501.
      expect(trace.digest('hex')).toBe(context.kind === 'daily_storm'
        ? 'f7c5d2c56acd56fbec710308758433743c5fa77767743445d7c7391de52279b2'
        : 'f229400a069ab7858d1b685b0b3de6dd47dc40afdaacd73676756d2692488933');
      for (const specimen of maxSpend.specimens) {
        expect(specimenEligibility(context.kind, specimen).eligible).toBe(false);
      }
    }, context.kind === 'daily_storm' ? 30_000 : undefined);
  }

  it('detects a deliberately leaky resolver and preserves paid loadout differences in Open Exhibition', () => {
    const context = contexts[0];
    const leakyResolver = (account: ExhibitionLoadout) => {
      const result = resolveRanked(context, account, 41);
      return { ...result, score: result.score + account.paidPetStatsAndProcs.length };
    };
    expect(() => assertParity(leakyResolver(free), leakyResolver(maxSpend))).toThrow();
    const exhibition = { kind: 'open_exhibition' } as const;
    const paid = effectiveCompetitiveLoadout(exhibition, maxSpend);
    expect(paid).not.toEqual(effectiveCompetitiveLoadout(exhibition, free));
    expect(paid.specimens).toEqual(maxSpend.specimens.map(specimen =>
      ({ ...specimen, eligible: true, provenanceMark: 'purchased' })));
  });
});
