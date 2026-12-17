import { expect, it } from 'vitest';
import { bottleStorm, isFlora, resolveSingleStrike, resolveStorm, unleashBottle, validateBoard } from '../src/index.js';
import type { Board, BoardPiece, FloraPiece, StrikeWeather, Weather, Wind } from '../src/index.js';

function flora(cell: number, strikes: readonly StrikeWeather[] = []): FloraPiece {
  return { kind: 'flora', cells: [cell], plant: {
    id: String(cell), baseValue: 25, rarity: 'common', weightGrams: 1000, strikes, checksUsed: strikes.length,
    goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0,
  } };
}

const board = (...pieces: BoardPiece[]): Board => ({ rows: 3, columns: 4, pieces });
const options = { nowMs: 0, decideShatter: () => false, fixedWeight: true };
const hits = (result: ReturnType<typeof resolveStorm>) => result.events.flatMap(event =>
  event.kind === 'resolution' ? [event.candidate.cell] : []);

it('validates expansion sizes, bounds, overlap, and the contiguous Titan footprint', () => {
  validateBoard({ rows: 2, columns: 2, pieces: [flora(3)] });
  validateBoard(board(flora(11)));
  validateBoard({ rows: 4, columns: 4, pieces: [flora(15)] });
  expect(() => validateBoard({ rows: 4, columns: 3, pieces: [] })).toThrow();
  expect(() => validateBoard(board(flora(12)))).toThrow();
  expect(() => validateBoard(board(flora(0), flora(0)))).toThrow();
  expect(() => validateBoard(board({ ...flora(3), kind: 'titan', cells: [3, 4, 7, 8] }))).toThrow();
});

const weatherCases = [
  ['N', [0, 1, 2, 4, 5], [0, 1, 2, 7]],
  ['S', [4, 7, 8, 10, 11], [5, 8, 10, 11]],
  ['E', [7, 10, 11], [2, 7, 11]],
  ['W', [0, 1, 4, 5, 8], [0, 4, 8]],
] as const;
const occupied = [0, 1, 2, 4, 5, 7, 8, 10, 11];

it.each(weatherCases)('targets every weather from %s in row-major order', (wind, frost, lightning) => {
  const layout = board(...occupied.map(cell => flora(cell)));
  const cases: readonly [Weather, readonly number[]][] = [
    ['clear', []], ['rain', occupied], ['blood_moon', occupied], ['aurora', occupied], ['frost', frost], ['lightning', lightning],
  ];
  for (const [weather, expected] of cases) expect(hits(resolveStorm(layout, { weather, wind }, options))).toEqual(expected);
});

it('rolls a Titan once through two lanes and protects it only with complete windward cover', () => {
  const titan = { ...flora(5, ['frost', 'rain']), kind: 'titan', cells: [5, 6, 9, 10] } as const;
  const a = { kind: 'canopy', cell: 1 } as const;
  const b = { kind: 'canopy', cell: 2 } as const;
  const storm = { weather: 'lightning', wind: 'N' } as const;
  const trials: number[] = [];
  const settings = { ...options, decideShatter: ({ cell }: { cell: number }) => { trials.push(cell); return false; } };
  expect(hits(resolveStorm(board(titan), storm, settings))).toEqual([5]);
  expect(trials).toEqual([5]);
  expect(hits(resolveStorm(board(titan, a), { weather: 'rain', wind: 'N' }, options))).toEqual([]);
  expect(hits(resolveStorm(board(titan, a), { weather: 'aurora', wind: 'N' }, options))).toEqual([5]);
  expect(hits(resolveStorm(board(titan, a, b), { weather: 'aurora', wind: 'N' }, options))).toEqual([]);
});

it('redirects once and fizzles into a second Reed, an empty cell, or a shielded cell', () => {
  const reed = { kind: 'copper_reed', cell: 4, redirect: 'E' } as const;
  const storm = { weather: 'lightning', wind: 'W' } as const;
  expect(hits(resolveStorm(board(reed, flora(5)), storm, options))).toEqual([5]);
  for (const layout of [board(reed), board(reed, { ...reed, cell: 5, redirect: 'W' })]) {
    const result = resolveStorm(layout, storm, options);
    expect(hits(result)).toEqual([]);
    expect(result.events).toContainEqual(expect.objectContaining({ phase: 3, outcome: 'fizzle' }));
  }
  // N wind shields cell 5 using Canopy 1, independently of the bolt redirected from Reed 4.
  const shielded = resolveStorm(board(reed, { kind: 'canopy', cell: 1 }, flora(5)), { weather: 'lightning', wind: 'N' }, options);
  expect(hits(shielded)).toEqual([]);
  expect(shielded.events).toContainEqual(expect.objectContaining({ phase: 3, cell: 4, outcome: 'fizzle' }));
});

it('Ferns Wet only 0-stack orthogonal plants before Lightning and never act under Clear', () => {
  const layout = board({ kind: 'mist_fern', cell: 4 }, flora(5), flora(8, ['frost']), flora(9));
  expect(resolveStorm(layout, { weather: 'clear', wind: 'N' }, options).events).toEqual([]);
  const result = resolveStorm(layout, { weather: 'lightning', wind: 'N' }, options);
  const fives = result.events.filter(event => event.kind === 'resolution' && event.candidate.cell === 5);
  expect(fives.map(event => event.phase)).toEqual([1, 7]);
  expect(fives[1]).toMatchObject({ result: { plant: { strikes: ['rain', 'lightning'], checksUsed: 2, goodReactions: 1 } } });
  const plants = result.board.pieces.filter(isFlora);
  expect(plants.map(piece => piece.plant.strikes)).toEqual([['rain', 'lightning'], ['frost'], []]);
});

it('arcs to the lowest eligible adjacent cell and never chains another arc', () => {
  const layout = board(flora(5, ['rain']), flora(6, ['rain']), flora(1, ['rain']), flora(0, ['rain']));
  const result = resolveSingleStrike(layout, { weather: 'lightning', cell: 5, source: 'weather' }, options);
  expect(hits(result)).toEqual([1, 5]);
  expect(result.events.map(event => event.phase)).toEqual([4, 5, 6, 6, 7, 7]);
  expect(result.events).toContainEqual(expect.objectContaining({
    phase: 6, kind: 'strike', candidate: expect.objectContaining({ cell: 1, from: 5 }),
  }));
});

it('retains an arc already sent when its source intercepts the strike and permits a re-strike', () => {
  const source = flora(0, ['aurora', 'rain']);
  const layout = board({ ...source, plant: { ...source.plant, glassShell: true } }, flora(1, ['rain']));
  const storm = { weather: 'lightning', wind: 'W' } as const;
  const result = resolveStorm(layout, storm, { ...options, decideShatter: () => true });
  expect(hits(result)).toEqual([0, 1]);
  expect(result.board.pieces.filter(isFlora).map(piece => piece.plant.strikes)).toEqual([
    ['aurora', 'rain'], ['rain', 'lightning'],
  ]);
  const again = resolveStorm(result.board, storm, options);
  expect(hits(again)).toEqual([0]);
  expect(again.board.pieces[0]).toMatchObject({ plant: { checksUsed: 4, goodReactions: 1, glassShell: false } });
});

it('applies S2 diagonal spread and S3 highest-stack targeting with a windward tie-break', () => {
  const layout = board(flora(1), flora(4), flora(5), flora(6));
  expect(hits(resolveStorm(layout, { weather: 'frost', wind: 'N' }, options))).toEqual([1, 5]);
  expect(hits(resolveStorm(layout, { weather: 'frost', wind: 'N' }, { ...options, season: 'S2' }))).toEqual([1, 4, 6]);
  const lane = board(flora(0), flora(4, ['rain']), flora(8, ['frost']));
  expect(hits(resolveStorm(lane, { weather: 'lightning', wind: 'N' }, options))).toEqual([0]);
  expect(hits(resolveStorm(lane, { weather: 'lightning', wind: 'N' }, { ...options, season: 'S3' }))).toEqual([4]);
});

it('only charges accepted strikes, and a bottle is one same-day capture with a 24-hour expiry', () => {
  const layout = board(flora(0, ['rain']), flora(1), flora(2));
  const storm = { weather: 'rain', wind: 'N' } as const;
  const result = resolveStorm(layout, storm, { ...options, strikeGate: ({ cell }) => cell === 1 ? 'skip' : 'queue' });
  expect(result.board).toEqual(layout);
  expect(result.events.map(event => event.kind)).toEqual(['skip', 'queue']);
  const day = 86_400_000;
  const bottle = bottleStorm({}, { weather: 'frost', wind: 'W' }, day - 10, 'personal');
  expect(() => bottleStorm(bottle, storm, day, 'personal')).toThrow();
  expect(() => unleashBottle(bottle, layout, 'N', 'daily_storm', { ...options, nowMs: day })).toThrow();
  expect(() => unleashBottle(bottle, layout, 'N', 'championship', { ...options, nowMs: day })).toThrow();
  expect(() => unleashBottle(bottle, layout, 'N', 'personal', { ...options, nowMs: 2 * day - 10 })).toThrow();
  const released = unleashBottle(bottle, layout, 'S', 'personal', { ...options, nowMs: day - 1 });
  expect(hits(released)).toEqual([]);
  expect(() => bottleStorm(released.bottle, storm, day - 1, 'personal')).toThrow();
  expect(hits(unleashBottle(bottle, layout, 'N', 'personal', { ...options, nowMs: day }))).toEqual([0, 1, 2]);
});

it('unleashes one bottled strike per target without starting a new Fern epoch', () => {
  const layout = board({ kind: 'mist_fern', cell: 4 }, flora(5));
  const storm = { weather: 'lightning', wind: 'N' } as const;
  const stored = bottleStorm({}, storm, 0, 'personal');
  const bottle = unleashBottle(stored, layout, 'N', 'personal', options);
  expect(bottle.board.pieces[1]).toMatchObject({ plant: { strikes: ['lightning'], checksUsed: 1 } });
  const global = resolveStorm(layout, storm, options);
  expect(global.board.pieces[1]).toMatchObject({ plant: { strikes: ['rain', 'lightning'], checksUsed: 2 } });
});
