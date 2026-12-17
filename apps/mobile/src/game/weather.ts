import {
  isFlora, nextLoginPrompt, offlineStream, replayOffline, resolveStorm, utcDay, WEATHER,
  type OfflineEpoch, type ReactionId, type Storm, type StormOptions, type Weather,
} from '@bloomshock/engine';
import type { LocalGarden, StormLog } from './model';
import { bedCell } from './beds';
import { recordStrike } from '../replay/record';
import { reserveStormRack } from './racks';

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const EPOCH_MS = WEATHER.epochMinutes * MINUTE_MS;

const weatherTypes = Object.keys(WEATHER.odds) as Weather[];

export function primeStarts(day: number): number[] {
  const phase = day * WEATHER.primeDailyRotationHours % WEATHER.primeSpacingHours;
  return Array.from({ length: WEATHER.primeWindows }, (_, offset) =>
    day * DAY_MS + (phase + offset * WEATHER.primeSpacingHours) * HOUR_MS);
}

function oddsAt(atMs: number): Record<Weather, number> {
  if (!primeStarts(utcDay(atMs)).includes(atMs)) return WEATHER.odds;
  return { clear: 0, rain: WEATHER.odds.rain / (1 - WEATHER.odds.clear),
    frost: WEATHER.odds.frost / (1 - WEATHER.odds.clear), lightning: WEATHER.odds.lightning / (1 - WEATHER.odds.clear),
    blood_moon: WEATHER.odds.blood_moon / (1 - WEATHER.odds.clear), aurora: WEATHER.odds.aurora / (1 - WEATHER.odds.clear) };
}

export function localEpoch(userId: string, id: number): OfflineEpoch {
  const atMs = id * EPOCH_MS;
  const seed = `demo-weather:${id}`;
  const random = offlineStream(seed, userId, 0, 'forecast').nextDouble;
  const odds = oddsAt(atMs);
  let roll = random();
  const weather = weatherTypes.find(type => (roll -= odds[type]) < 0) ?? 'aurora';
  const wind = WEATHER.winds[Math.floor(random() * WEATHER.winds.length)] ?? 'N';
  return { id, atMs, seed, storm: { weather, wind } };
}

interface ExactForecast extends Storm {
  readonly epochId: number;
  readonly startsAtMs: number;
  readonly season: 'S1' | 'S2' | 'S3';
  readonly inversion: ReactionId | null;
}

export function localForecast(userId: string, nowMs: number, utcOffsetMinutes = 0) {
  const currentId = Math.floor(nowMs / EPOCH_MS);
  const exact = (epochId: number): ExactForecast => {
    const epoch = localEpoch(userId, epochId);
    return { epochId, startsAtMs: epoch.atMs, ...epoch.storm, season: 'S1' as const, inversion: null };
  };
  const day = utcDay(nowMs);
  return {
    current: exact(currentId),
    exact: Array.from({ length: WEATHER.exactEpochs }, (_, index) => exact(currentId + index + 1)),
    bands: Array.from({ length: WEATHER.bandEpochs }, (_, index) => {
      const epochId = currentId + WEATHER.exactEpochs + index + 1;
      const startsAtMs = epochId * EPOCH_MS;
      const odds = oddsAt(startsAtMs);
      return { epochId, startsAtMs, odds: Object.fromEntries(weatherTypes.map(weather => {
        const percent = Number((odds[weather] * 100).toFixed(8));
        return [weather, { minPercent: Math.floor(percent), maxPercent: Math.ceil(percent) }];
      })) };
    }),
    primeWindows: [...primeStarts(day), ...primeStarts(day + 1), ...primeStarts(day + 2)]
      .filter(at => at >= nowMs).slice(0, WEATHER.primeWindows).map(startsAtMs => ({
        startsAtMs, endsAtMs: startsAtMs + EPOCH_MS, utcOffsetMinutes, guaranteedNonClear: true as const,
        localTime: new Date(startsAtMs + utcOffsetMinutes * MINUTE_MS).toISOString().slice(0, 16),
      })),
  };
}

export function stormOptions(userId: string, seed: OfflineEpoch['seed'], nowMs: number): StormOptions {
  return {
    nowMs,
    account: userId,
    decideShatter: ({ cell, plant, plan }) => offlineStream(seed, userId, cell, plant.id).nextDouble() < plan.shatterProbability,
    weightRandom: ({ cell, plant }) => {
      const stream = offlineStream(seed, userId, cell, plant.id);
      stream.nextDouble();
      return stream.nextDouble;
    },
  };
}

export function applyStormLog(garden: LocalGarden, log: StormLog): LocalGarden {
  const payout = log.events.reduce((balance, event) => event.kind === 'resolution'
    ? balance + event.result.defenderSuncoins : balance, 0);
  const shatters = new Set(log.events.flatMap(event =>
    event.kind === 'resolution' && event.result.outcome === 'shattered' ? [event.result.plant.id] : []));
  return {
    ...garden,
    suncoins: garden.suncoins + payout,
    events: log.events.length ? [...garden.events, log].slice(-32) : garden.events,
    offline: { ...garden.offline, board: { ...garden.offline.board,
      pieces: garden.offline.board.pieces.filter(piece => !isFlora(piece) || !piece.plant.terminal) },
    queue: shatters.size ? garden.offline.queue.filter(entry => !shatters.has(entry.plantId)) : garden.offline.queue },
  };
}

export function pruneQueue(garden: LocalGarden, nowMs: number): LocalGarden {
  if (!garden.offline.queue.length) return garden;
  const { state } = nextLoginPrompt(garden.offline, nowMs);
  return state.queue.length < garden.offline.queue.length ? { ...garden, offline: state } : garden;
}

export function advanceWeather(initial: LocalGarden, nowMs: number, foregroundSinceMs: number | null): LocalGarden {
  let garden = initial;
  const startingAt = garden.gardenStartedAtMs;
  if (startingAt === undefined) return garden;
  const last = Math.floor(nowMs / EPOCH_MS);
  const first = (garden.offline.lastEpochId ?? Math.floor(startingAt / EPOCH_MS)) + 1;
  const claim = reserveStormRack(garden, first, last, nowMs, foregroundSinceMs);
  garden = claim.garden;
  const riskCells = garden.overnightBeds.map(bed => bedCell(bed, garden.offline.board.columns));
  for (let id = first; id <= last; id++) {
    if (claim.reserved.has(id)) {
      garden = { ...garden, offline: { ...garden.offline, lastEpochId: id, lastEpochAtMs: id * EPOCH_MS } };
      continue;
    }
    const board = garden.offline.board;
    if (!board.pieces.some(piece => isFlora(piece) && !piece.plant.terminal &&
        piece.plant.checksUsed < WEATHER.maxChecks && piece.plant.strikes.length < WEATHER.maxStrikes)) {
      return { ...garden, offline: { ...garden.offline, lastEpochId: last, lastEpochAtMs: last * EPOCH_MS } };
    }
    const epoch = localEpoch(garden.userId, id);
    const inactive = foregroundSinceMs === null || foregroundSinceMs > epoch.atMs;
    if (!inactive) garden = pruneQueue(garden, epoch.atMs);
    const offline = inactive || garden.offline.queue.length > 0;
    if (offline) {
      const { events, ...next } = replayOffline(garden.offline, [epoch], {
        userId: garden.userId, overnightRiskHold: riskCells,
      });
      const replayLog = typeof epoch.seed === 'string' && events.some(entry => entry.event.kind === 'resolution')
        ? recordStrike(garden, { kind: 'offline', ...epoch.storm, seed: epoch.seed, atMs: epoch.atMs, epoch: epoch.id, armed: riskCells })
        : undefined;
      garden = applyStormLog({ ...garden, offline: next, ...(replayLog ? { replayLog } : {}) }, {
        atMs: epoch.atMs, weather: epoch.storm.weather, events: events.map(entry => entry.event),
      });
    } else {
      const result = resolveStorm(board, epoch.storm, stormOptions(garden.userId, epoch.seed, epoch.atMs));
      const replayLog = typeof epoch.seed === 'string' && result.events.some(event => event.kind === 'resolution')
        ? recordStrike(garden, { kind: 'live', ...epoch.storm, seed: epoch.seed, atMs: epoch.atMs }) : undefined;
      garden = applyStormLog({ ...garden, offline: {
        ...garden.offline, board: result.board, lastEpochId: id, lastEpochAtMs: epoch.atMs,
      }, ...(replayLog ? { replayLog } : {}) }, { atMs: epoch.atMs, weather: epoch.storm.weather, events: result.events });
    }
  }
  return garden;
}
