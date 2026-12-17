import { array, boolean, integer, member, object, text } from '../net/decode-fields';
import type { StringStorage } from '../platform/storage';
import { wingIds, type WingId } from '../renderer/wing-ironwork';

/**
 * Looks for the glasshouse, earned by playing well. A wing never adds a bed, pays ☀ or moves an odd,
 * and no wing may ask the player to survive a roll.
 */
export const wings = {
  brass_skylight: { name: 'Brass Skylight', look: 'A brass rose window that pours lamplight over the beds.', task: 'Clear a Gauntlet run', goal: 1 },
  gilded_filigree: { name: 'Gilded Filigree', look: 'Gold vines and leaves climbing the arch.', task: 'Find 3 Almanac recipes', goal: 3 },
  astral_vault: { name: 'Astral Vault', look: 'Midnight glass, turning rings and a chart of stars.', task: 'Score in 3 ranked Daily Storms', goal: 3 },
} as const satisfies Record<WingId, { name: string; look: string; task: string; goal: number }>;

export interface WingProgress {
  readonly gauntletCleared: boolean;
  /** Distinct recipe IDs, kept only up to the goal. */
  readonly recipes: readonly string[];
  /** Distinct UTC days, kept only up to the goal. */
  readonly stormDays: readonly number[];
  readonly chosen?: WingId;
}
export interface WingMilestone { readonly gauntletCleared?: true; readonly recipes?: readonly string[]; readonly storm?: { readonly day: number; readonly score: number } }

export const noWings: WingProgress = { gauntletCleared: false, recipes: [], stormDays: [] };
const key = (account: string) => `conservatory.wings.v1:${account}`;

export function wingCount(progress: WingProgress, wing: WingId): number {
  if (wing === 'brass_skylight') return progress.gauntletCleared ? 1 : 0;
  return wing === 'gilded_filigree' ? progress.recipes.length : progress.stormDays.length;
}
export const wingUnlocked = (progress: WingProgress, wing: WingId) => wingCount(progress, wing) >= wings[wing].goal;
export const unlockedWings = (progress: WingProgress) => wingIds.filter(wing => wingUnlocked(progress, wing));

function collect<T>(known: readonly T[], found: readonly T[], goal: number): readonly T[] {
  const next = [...new Set([...known, ...found])].slice(0, goal);
  return next.length === known.length ? known : next;
}

/** Progress only goes up. Returns the same object when nothing changed. */
export function reachMilestone(progress: WingProgress, { gauntletCleared, recipes = [], storm }: WingMilestone): WingProgress {
  const next = {
    ...progress,
    gauntletCleared: progress.gauntletCleared || !!gauntletCleared,
    recipes: collect(progress.recipes, recipes, wings.gilded_filigree.goal),
    stormDays: collect(progress.stormDays, storm && storm.score > 0 ? [storm.day] : [], wings.astral_vault.goal),
  };
  return next.gauntletCleared === progress.gauntletCleared && next.recipes === progress.recipes && next.stormDays === progress.stormDays
    ? progress : next;
}

/** Pass undefined for plain glass. A locked wing can't be put up. */
export function chooseWing({ chosen, ...progress }: WingProgress, wing: WingId | undefined): WingProgress {
  if (wing && !wingUnlocked(progress, wing)) return { ...progress, ...(chosen ? { chosen } : {}) };
  return wing ? { ...progress, chosen: wing } : progress;
}

export function readWings(storage: StringStorage, account: string): WingProgress {
  try {
    const saved = object(JSON.parse(storage.getString(key(account)) ?? 'null'));
    const progress = reachMilestone(noWings, { recipes: array(saved.recipes, text), ...(boolean(saved.gauntletCleared) ? { gauntletCleared: true } : {}) });
    const days = { ...progress, stormDays: collect([], array(saved.stormDays, day => integer(day)), wings.astral_vault.goal) };
    return saved.chosen === undefined ? days : chooseWing(days, member(saved.chosen, wingIds));
  } catch { return noWings; }
}
export const saveWings = (storage: StringStorage, account: string, progress: WingProgress) =>
  storage.set(key(account), JSON.stringify(progress));
