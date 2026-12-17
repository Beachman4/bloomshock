import { SplitMix64, utcDay, WEATHER } from '@bloomshock/engine';
import { deferEvent } from '../deferred-events.js';
import { appendJob, weatherEpochSeed } from '../events.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, Reader, Transaction, WeatherEpochsRow } from '../store/index.js';
import { replayPageSize, resolveDueWeather } from './plants.js';

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;
export const weatherEpochMs = WEATHER.epochMinutes * minuteMs;

export function weatherEpochId(atMs: number): number {
  return Math.floor(atMs / weatherEpochMs);
}

function primeStarts(day: number): number[] {
  const phase = (day * WEATHER.primeDailyRotationHours) % WEATHER.primeSpacingHours;
  return Array.from({ length: WEATHER.primeWindows }, (_, index) =>
    day * dayMs + (phase + index * WEATHER.primeSpacingHours) * hourMs);
}

function isPrimeOpening(atMs: number): boolean {
  return primeStarts(utcDay(atMs)).includes(atMs);
}

const baseOdds = Object.entries(WEATHER.odds) as [WeatherEpochsRow['weather'], number][];

function weatherOdds(startsAt: number) {
  if (!isPrimeOpening(startsAt)) return baseOdds;
  return baseOdds.map(([weather, odds]): [WeatherEpochsRow['weather'], number] =>
    [weather, weather === 'clear' ? 0 : odds / (1 - WEATHER.odds.clear)]);
}

export async function seasonAt(tx: Reader, atMs: number) {
  const [season] = await tx.find('seasons', {}, {
    lte: { starts_at: atMs }, gt: { resets_at: atMs }, orderBy: [['starts_at', 'desc']], limit: 1,
  });
  return {
    season: season?.rules ?? 'S1' as const,
    inversion: season?.inversion_start_at != null && season.inversion_end_at != null &&
      atMs >= season.inversion_start_at && atMs < season.inversion_end_at ? season.inversion : null,
  };
}

export async function deriveWeatherEpoch(tx: Reader, deps: AppDeps, id: number): Promise<WeatherEpochsRow> {
  const starts_at = id * weatherEpochMs;
  const epoch_seed = weatherEpochSeed(deps.config.serverSecret, id);
  const rng = new SplitMix64(BigInt('0x' + epoch_seed));
  let roll = rng.nextDouble();
  let weather: WeatherEpochsRow['weather'] = 'aurora';
  for (const [type, odds] of weatherOdds(starts_at)) {
    roll -= odds;
    if (roll < 0) { weather = type; break; }
  }
  const wind = WEATHER.winds[Math.floor(rng.nextDouble() * WEATHER.winds.length)]!;
  return { id, starts_at, epoch_seed, weather, wind, ...await seasonAt(tx, starts_at) };
}

export async function ensureWeatherEpoch(tx: Transaction, deps: AppDeps, id: number): Promise<WeatherEpochsRow> {
  const prior = await tx.get('weather_epochs', id);
  if (prior) return prior;
  const derived = await deriveWeatherEpoch(tx, deps, id);
  return await tx.insertIfAbsent('weather_epochs', derived) ?? (await tx.get('weather_epochs', id))!;
}

function weatherView(row: WeatherEpochsRow) {
  return { epochId: row.id, startsAtMs: row.starts_at, weather: row.weather, wind: row.wind, season: row.season, inversion: row.inversion };
}

export async function forecastWeather(deps: AppDeps, account: AccountsRow) {
  const now = deps.clock.now();
  const currentId = weatherEpochId(now);
  return deps.store.read(async tx => {
    const getEpoch = async (id: number) => await tx.get('weather_epochs', id) ?? await deriveWeatherEpoch(tx, deps, id);
    const exact = await Promise.all(Array.from({ length: WEATHER.exactEpochs }, async (_, index) =>
      weatherView(await getEpoch(currentId + index + 1))));
    const bands = Array.from({ length: WEATHER.bandEpochs }, (_, index) => {
      const epochId = currentId + WEATHER.exactEpochs + index + 1;
      const startsAtMs = epochId * weatherEpochMs;
      return {
        epochId, startsAtMs, odds: Object.fromEntries(weatherOdds(startsAtMs).map(([weather, probability]) => {
          const percentage = probability * 100;
          return [weather, { minPercent: Math.floor(percentage), maxPercent: Math.ceil(percentage) }];
        })),
      };
    });
    const day = utcDay(now);
    const primeWindows = [...primeStarts(day), ...primeStarts(day + 1), ...primeStarts(day + 2)]
      .filter(at => at >= now).slice(0, WEATHER.primeWindows).map(startsAtMs => ({
        startsAtMs, endsAtMs: startsAtMs + weatherEpochMs,
        localTime: new Date(startsAtMs + account.utc_offset_minutes * minuteMs).toISOString().slice(0, 16),
        utcOffsetMinutes: account.utc_offset_minutes, guaranteedNonClear: true,
      }));
    return { current: weatherView(await getEpoch(currentId)), exact, bands, primeWindows };
  });
}

const armedAccountsPerRun = 32;
const armedPlantStates = ['GROWING', 'LOCKED', 'COMMITTED'] as const;

async function advanceArmedGardens(deps: AppDeps) {
  const current = weatherEpochId(deps.clock.now());
  for (let step = 0; step < armedAccountsPerRun; step++) {
    const more = await deps.store.transaction(async tx => {
      let cursor = await tx.get('armed_weather_cursor', 'gardens', { forUpdate: true });
      if (!cursor) {
        await tx.insertIfAbsent('armed_weather_cursor', { id: 'gardens', epoch_id: current });
        cursor = (await tx.get('armed_weather_cursor', 'gardens', { forUpdate: true }))!;
      }
      if (cursor.complete) {
        if (cursor.epoch_id >= current) return false;
        cursor = await tx.update('armed_weather_cursor', cursor.id, { epoch_id: current, account_id: null, complete: false });
      }
      const at = cursor.epoch_id * weatherEpochMs;
      const candidates = await Promise.all(armedPlantStates.map(state => tx.find('plants', { state, overnight_risk_hold: true }, {
        gt: { account_id: cursor.account_id ?? '' }, lte: { ready_at: at }, orderBy: [['account_id', 'asc']], limit: 1,
      })));
      const accountId = candidates.flatMap(rows => rows.map(row => row.account_id)).sort()[0];
      if (accountId === undefined) {
        await tx.update('armed_weather_cursor', cursor.id, { complete: true });
        return false;
      }
      const position = await tx.get('sync_cursors', accountId);
      if ((position?.last_epoch_id ?? -1) < cursor.epoch_id) {
        const result = await resolveDueWeather(tx, { ...deps, clock: { now: () => at } }, accountId, replayPageSize);
        if (result.catchingUp) return true;
      }
      await tx.update('armed_weather_cursor', cursor.id, { account_id: accountId });
      return true;
    });
    if (!more) break;
  }
}

export const weatherJobs: readonly PeriodicJob[] = [{
  name: 'weather-epoch', intervalMs: 1_000,
  async run(deps) {
    const id = weatherEpochId(deps.clock.now());
    await deps.store.transaction(async tx => {
      const epoch = await ensureWeatherEpoch(tx, deps, id);
      if (await tx.insertIfAbsent('weather_announcements', { epoch_id: id })) {
        deferEvent(tx, deps.clock, { topic: 'weather.epoch', payload: weatherView(epoch) });
        if (isPrimeOpening(epoch.starts_at)) await appendJob(tx, deps, {
          topic: 'push.weather_storms', dedupeKey: 'prime:' + id, payload: { epochId: id },
        });
      }
    });
  },
}, { name: 'weather-armed-gardens', intervalMs: 1_000, run: advanceArmedGardens }];
