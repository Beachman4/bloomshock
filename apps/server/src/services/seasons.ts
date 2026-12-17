import { seasonDurationMs } from '../config.js';
import { HttpError } from '../errors.js';
import type { Reader, Store } from '../store/index.js';

export const seasonOneId = 'season-1';
const dayMs = 86_400_000;

export async function bootstrapSeasonOne(store: Store, now: number, configuredStart?: number) {
  return store.transaction(async tx => {
    const startsAt = configuredStart ?? now;
    const [existing] = await tx.find('seasons', { rules: 'S1' }, { orderBy: [['starts_at', 'asc']], limit: 1 });
    const season = existing ?? await tx.insertIfAbsent('seasons', {
      id: seasonOneId, starts_at: startsAt, resets_at: startsAt + seasonDurationMs, rules: 'S1',
      inversion: 'conducted', inversion_start_at: startsAt + 14 * dayMs, inversion_end_at: startsAt + 17 * dayMs,
    }) ?? await tx.get('seasons', seasonOneId);
    if (!season) throw new Error('Season 1 could not be initialized');
    await tx.insertIfAbsent('auction_treasury', { season_id: season.id, balance: 0, seasonal_supply: 0, updated_at: now });
    return season;
  });
}

export async function currentSeason(tx: Reader, now: number) {
  const [season] = await tx.find('seasons', { settled_at: null }, {
    lte: { starts_at: now }, gt: { resets_at: now }, orderBy: [['starts_at', 'desc']], limit: 1,
  });
  if (season) {
    const prior = await tx.find('seasons', {}, { lte: { resets_at: now, starts_at: season.starts_at - 1 } });
    for (const archived of prior) {
      const [due] = await tx.find('auctions', { season_id: archived.id, status: 'open' }, { lte: { end_at: now }, limit: 1 });
      if (due) return undefined;
    }
  }
  return season;
}

export async function requireSeason(tx: Reader, now: number) {
  const season = await currentSeason(tx, now);
  if (!season) throw new HttpError(409, 'SEASON_UNAVAILABLE', 'There is no active season.');
  return season;
}
