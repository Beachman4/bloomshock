import { WEATHER, type Rarity, type StrikeWeather } from '@bloomshock/engine';
import { record } from '../net/api';
import { array, boolean, integer, member, object, text } from '../net/decode-fields';
import type { StringStorage } from '../platform/storage';
import { speciesArtId } from '../renderer/species';

/** Launch sizes only. Which plant and which storms stay on the server until somebody finds them. */
export const families = {
  Signature: { total: 12, strikes: 2, clue: 'Two strikes, one plant, the right order.' },
  Stormline: { total: 12, strikes: 3, clue: 'Three strikes in a chain.' },
  Perfect: { total: 8, strikes: 5, clue: 'Five strikes, then a harvest.' },
  Disaster: { total: 8, strikes: undefined, clue: 'Some recipes only finish when the plant shatters.' },
} as const;
export type Family = keyof typeof families;
export const familyNames = Object.keys(families) as Family[];
export const recipeTotal = familyNames.reduce((sum, family) => sum + families[family].total, 0);
const maxHints = 3;

export interface Discovery { readonly recipeId: string; readonly serial: number; readonly family: Family; readonly discoveredAtMs: number }
export interface Almanac {
  readonly foundingDiscovery: boolean;
  readonly discoveries: readonly Discovery[];
  readonly hints: readonly { readonly plantId: string; readonly family: Family; readonly remainingStrikes: number }[];
}
export const emptyAlmanac: Almanac = { foundingDiscovery: false, discoveries: [], hints: [] };

export function decodeAlmanac(value: unknown): Almanac {
  const data = object(value);
  return {
    foundingDiscovery: boolean(data.foundingDiscovery),
    discoveries: array(data.discoveries, raw => {
      const item = object(raw);
      return { recipeId: text(item.recipeId), serial: integer(item.serial, 1), family: member(item.family, familyNames),
        discoveredAtMs: integer(item.discoveredAtMs) };
    }),
    // A near miss names the plant and the family. It never names the storm.
    hints: array(data.hints, raw => {
      const item = object(raw);
      return { plantId: text(item.plantId), family: member(item.family, familyNames), remainingStrikes: integer(item.remainingStrikes, 1) };
    }).slice(0, maxHints),
  };
}

/** What this device saw when a recipe landed. The server lists serials but not which plant earned them. */
export interface Find {
  readonly recipeId: string;
  readonly serial: number;
  readonly plantId: string;
  readonly artId?: string;
  readonly strikes?: readonly StrikeWeather[];
  readonly trophyId?: string;
}

interface KnownPlant { readonly plantId: string; readonly speciesId: string; readonly rarity: Rarity; readonly strikes: readonly StrikeWeather[] }
const rarities = ['common', 'rare', 'epic', 'mythic', 'prismatic'] as const;

export function mergeFinds(previous: readonly Find[], events: readonly Record<string, unknown>[], plants: readonly KnownPlant[]): readonly Find[] {
  const art = new Map<string, string>();
  const strikes = new Map<string, readonly StrikeWeather[]>();
  const trophies = new Map<string, string>();
  for (const { plantId, speciesId, rarity, strikes: taken } of plants) {
    art.set(plantId, speciesArtId(speciesId, rarity));
    if (taken.length >= (strikes.get(plantId)?.length ?? 0)) strikes.set(plantId, taken);
  }
  const found = new Map(previous.map(find => [find.recipeId, find]));
  for (const event of events) {
    const payload = record(event.payload);
    const plantId = payload?.plantId;
    if (!payload || typeof plantId !== 'string') continue;
    if (event.topic === 'garden.planted' && typeof payload.speciesId === 'string' && !art.has(plantId)) {
      const rarity = rarities.find(value => value === payload.rarity);
      if (rarity) art.set(plantId, speciesArtId(payload.speciesId, rarity));
    }
    if (event.topic === 'garden.strike' && Array.isArray(payload.strikes)) {
      const taken = payload.strikes.filter((weather): weather is StrikeWeather => typeof weather === 'string' && weather !== 'clear' &&
        Object.hasOwn(WEATHER.odds, weather));
      if (taken.length > (strikes.get(plantId)?.length ?? 0)) strikes.set(plantId, taken);
    }
    const trophyId = event.topic === 'garden.terminal' ? record(payload.trophy)?.trophyId : undefined;
    if (typeof trophyId === 'string') trophies.set(plantId, trophyId);
    if (event.topic === 'garden.discovery' && typeof payload.recipeId === 'string' && typeof payload.serial === 'number' &&
        Number.isSafeInteger(payload.serial) && payload.serial > 0) {
      found.set(payload.recipeId, { ...found.get(payload.recipeId), recipeId: payload.recipeId, serial: payload.serial, plantId });
    }
  }
  let changed = false;
  const next = [...found.values()].map((find): Find => {
    const artId = find.artId ?? art.get(find.plantId);
    const taken = find.strikes ?? strikes.get(find.plantId);
    const trophyId = find.trophyId ?? trophies.get(find.plantId);
    const merged = { ...find, ...(artId ? { artId } : {}), ...(taken ? { strikes: taken } : {}), ...(trophyId ? { trophyId } : {}) };
    if (artId === find.artId && taken === find.strikes && trophyId === find.trophyId && previous.includes(find)) return find;
    changed = true;
    return merged;
  });
  return changed ? next : previous;
}

const findsKey = (account: string) => `almanac.finds.v1:${account}`;
const almanacKey = (account: string) => `almanac.v1:${account}`;

export function readFinds(storage: StringStorage, account: string): readonly Find[] {
  try {
    const value: unknown = JSON.parse(storage.getString(findsKey(account)) ?? '[]');
    return array(value, raw => {
      const find = object(raw);
      return { recipeId: text(find.recipeId), serial: integer(find.serial, 1), plantId: text(find.plantId),
        ...(find.artId === undefined ? {} : { artId: text(find.artId) }), ...(find.trophyId === undefined ? {} : { trophyId: text(find.trophyId) }),
        ...(find.strikes === undefined ? {} : { strikes: array(find.strikes, weather =>
          member(weather, ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'] as const)) }) };
    });
  } catch { return []; }
}

export function rememberFinds(storage: StringStorage, account: string, events: readonly Record<string, unknown>[], plants: readonly KnownPlant[]) {
  if (!events.some(event => event.topic === 'garden.discovery' || event.topic === 'garden.terminal')) return;
  const previous = readFinds(storage, account);
  const next = mergeFinds(previous, events, plants);
  if (next !== previous) storage.set(findsKey(account), JSON.stringify(next));
}

export function readAlmanac(storage: StringStorage, account: string): Almanac | undefined {
  try { return decodeAlmanac(JSON.parse(storage.getString(almanacKey(account)) ?? 'null')); } catch { return undefined; }
}
export const saveAlmanac = (storage: StringStorage, account: string, almanac: Almanac) => storage.set(almanacKey(account), JSON.stringify(almanac));

/** The lowest serial each trophy earned. */
export function trophySerials(finds: readonly Find[]): ReadonlyMap<string, number> {
  const serials = new Map<string, number>();
  for (const { trophyId, serial } of finds) if (trophyId) serials.set(trophyId, Math.min(serial, serials.get(trophyId) ?? Infinity));
  return serials;
}

/** The sequence that completed the recipe, when this device knows all of it. */
export function recipeStrikes(family: Family, find: Find | undefined): readonly StrikeWeather[] | undefined {
  const { strikes } = families[family];
  return strikes !== undefined && find?.strikes && find.strikes.length >= strikes ? find.strikes.slice(0, strikes) : undefined;
}
