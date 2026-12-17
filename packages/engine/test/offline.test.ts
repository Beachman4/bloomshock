import { expect, it } from 'vitest';
import { growthReadyAt, nextLoginPrompt, offlineStream, replayOffline, resolveLoginChoice, SplitMix64 } from '../src/index.js';
import type { Board, FloraPiece, OfflineEpoch, OfflineState, Storm, StrikeWeather } from '../src/index.js';

function flora(cell: number, strikes: readonly StrikeWeather[] = [], readyAtMs = 0): FloraPiece {
  return { kind: 'flora', cells: [cell], plant: {
    id: String(cell), baseValue: 60, rarity: 'rare', weightGrams: 1000, strikes, checksUsed: strikes.length,
    goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0, readyAtMs,
  } };
}
const initial = (...pieces: Board['pieces']): OfflineState => ({ board: { rows: 2, columns: 2, pieces }, queue: [] });
function epoch(id: number, weather: Storm['weather']): OfflineEpoch {
  return { id, atMs: id * 720_000, seed: 10 + id, storm: { weather, wind: 'N' } };
}
const options = { userId: 'gardener' };

it('skips a bad second strike with no cost and queues each later eligible epoch in order', () => {
  const state = replayOffline(initial(flora(0, ['frost'])), [
    epoch(1, 'lightning'), epoch(2, 'rain'), epoch(3, 'aurora'), epoch(4, 'aurora'), epoch(5, 'blood_moon'),
  ], options);
  expect(state.board.pieces[0]).toMatchObject({ plant: { strikes: ['frost', 'rain'], checksUsed: 2 } });
  expect(state.queue.map(entry => entry.epoch.id)).toEqual([3, 4, 5]);
  const first = nextLoginPrompt(state, 4_000_000);
  expect(first.prompt).toMatchObject({ strike: { weather: 'aurora' }, shatterPercent: 25, plan: { reaction: { class: 'neutral' } } });
  const harvest = resolveLoginChoice(first.state, 'harvest', { nowMs: 4_000_000, userId: options.userId });
  expect(harvest.harvest?.defenderSuncoins).toBe(360);
  expect(harvest.prompt).toBeNull();
});

it('rechecks eligibility after a Hold and discards duplicate queued weather', () => {
  const base = initial(flora(0, ['frost', 'rain']));
  const nowMs = 4_000_000;
  const chosen = Array.from({ length: 100 }, (_, seed) => ({ ...epoch(1, 'lightning'), seed })).find(first =>
    resolveLoginChoice(replayOffline(base, [first], options), 'hold', { nowMs, userId: options.userId })
      .state.board.pieces.some(piece => 'plant' in piece && piece.plant.strikes.includes('lightning')))!;
  const state = replayOffline(base, [chosen, epoch(2, 'lightning'), epoch(3, 'blood_moon')], options);
  const held = resolveLoginChoice(state, 'hold', { nowMs, userId: options.userId });
  expect(held.prompt).toMatchObject({
    strike: { weather: 'blood_moon' }, plan: { depth: 4, reaction: { id: 'overload' } }, shatterPercent: 30,
  });
});

it('displays actual shell protection and the separate chance of consuming the shell', () => {
  const rooted = flora(0, ['rain', 'frost']);
  const base = initial({ ...rooted, plant: { ...rooted.plant, goodReactions: 1, glassShell: true } });
  const replayed = replayOffline(base, [epoch(1, 'lightning')], options);
  expect(nextLoginPrompt(replayed, 720_000).prompt).toMatchObject({
    shatterPercent: 0, interceptPercent: 40, plan: { reaction: { id: 'fracture' } },
  });
});

it('uses growth timers and only permits overnight shatters for armed beds', () => {
  expect(growthReadyAt(0, 'common', true)).toBe(0);
  expect(growthReadyAt(0, 'rare', true)).toBe(900_000);
  expect(growthReadyAt(0, 'epic', true)).toBe(1_800_000);
  expect(growthReadyAt(0, 'prismatic')).toBe(3_600_000);
  const growth = replayOffline(initial(flora(0, [], growthReadyAt(0, 'rare', true))),
    [epoch(1, 'aurora'), epoch(2, 'blood_moon')], options);
  expect(growth.board.pieces[0]).toMatchObject({ plant: { strikes: ['blood_moon'] } });

  const base = initial(flora(0, ['frost', 'rain']), flora(1, ['frost', 'rain']));
  const armedOptions = { ...options, overnightRiskHold: [0] };
  const chosen = Array.from({ length: 100 }, (_, seed) => ({ ...epoch(1, 'aurora'), seed })).find(first =>
    replayOffline(base, [first], armedOptions).events.some(({ event }) =>
      event.kind === 'resolution' && event.result.outcome === 'shattered'))!;
  const replay = replayOffline(base, [chosen], armedOptions);
  expect(replay.board.pieces[0]).toMatchObject({ plant: { terminal: 'shatter', checksUsed: 3 } });
  expect(replay.board.pieces[1]).toMatchObject({ plant: { strikes: ['frost', 'rain'], checksUsed: 2 } });
  expect(replay.queue.map(entry => entry.cell)).toEqual([1]);
});

it('produces identical replay state and event order across randomized chunk partitions', () => {
  const weather = ['clear', 'rain', 'frost', 'lightning', 'blood_moon', 'aurora'] as const;
  const wind = ['N', 'S', 'E', 'W'] as const;
  const random = new SplitMix64(503n).nextDouble;
  for (let trial = 0; trial < 50; trial++) {
    const base = initial(flora(0), flora(1, ['frost']), flora(2, ['rain']), { kind: 'mist_fern', cell: 3 });
    const replayOptions = { ...options, overnightRiskHold: trial % 2 ? [0, 1] : [] };
    const log = Array.from({ length: 24 }, (_, index) => ({
      ...epoch(index + 1, weather[Math.floor(random() * weather.length)]!),
      seed: Math.floor(random() * 1_000_000),
      storm: { weather: weather[Math.floor(random() * weather.length)]!, wind: wind[Math.floor(random() * wind.length)]! },
    }));
    const whole = replayOffline(base, log, replayOptions);
    let partial = base;
    const events: typeof whole.events = [];
    for (let index = 0; index < log.length;) {
      const end = index + 1 + Math.floor(random() * 7);
      const next = replayOffline(partial, log.slice(index, end), replayOptions);
      const { events: chunkEvents, ...state } = next;
      events.push(...chunkEvents);
      partial = state;
      index = end;
    }
    expect({ ...partial, events }).toEqual(whole);
    if (!replayOptions.overnightRiskHold.length) {
      for (const piece of whole.board.pieces) if ('plant' in piece) {
        expect(piece.plant.strikes.length).toBeLessThanOrEqual(2);
        expect(piece.plant.terminal).toBeUndefined();
      }
    }
  }
});

it('keeps a later eligible weather after repeated offline strikes of one type', () => {
  const start = initial(flora(0, ['frost', 'rain']));
  const safeSeed = Array.from({ length: 100 }, (_, seed) => seed).find(seed =>
    offlineStream(seed, options.userId, 0, '0').nextDouble() >= 0.25)!;
  const epochs = [...Array.from({ length: 14 }, (_, index) => ({ ...epoch(index + 1, 'aurora'), seed: safeSeed })),
    epoch(15, 'blood_moon')];
  const full = replayOffline(start, epochs, options);
  const chunked = replayOffline(replayOffline(start, epochs.slice(0, 7), options), epochs.slice(7), options);
  expect(full.queue.map(entry => entry.epoch.id)).toEqual([1, 2, 15]);
  expect(chunked.queue).toEqual(full.queue);
  const login = resolveLoginChoice(full, 'hold', { nowMs: epochs[14]!.atMs, userId: options.userId });
  expect(login.prompt?.strike).toMatchObject({ weather: 'blood_moon' });
});
