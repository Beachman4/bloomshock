import type { GenePattern, GeneVariant } from '@bloomshock/engine';
import type { PlantView } from './view';

/** The "New Leaf Unfurl" beat length. */
export const UNFURL_MS = 1_500;
export const seenRevealsKey = (account: string) => 'gene-reveal.v1:' + account;

export type Revealable = Pick<PlantView, 'plantId' | 'speciesId' | 'rarity' | 'kind' | 'state' | 'readyAtMs'> & {
  readonly gene?: GeneVariant; readonly genePattern?: GenePattern; readonly geneIntro?: boolean;
};

/** The first unseen genetic plant that has finished growing. The server only sends a gene once the sprout is ready. */
export function pendingGeneReveal<T extends Revealable>(plants: readonly T[], seen: ReadonlySet<string>, nowMs: number): T | undefined {
  return plants.find(plant => plant.gene && !seen.has(plant.plantId) && plant.readyAtMs <= nowMs &&
    plant.kind === 'flora' && (plant.state === 'GROWING' || plant.state === 'LOCKED'));
}

/** Seen reveal ids; anything malformed reads as nothing seen, so a reveal can replay but never vanish. */
export function parseSeenReveals(raw: string | undefined): Set<string> {
  try {
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
  } catch { return new Set(); }
}

/** Keeps the newest 200 ids so storage stays small. */
export function markSeenReveal(raw: string | undefined, plantId: string): string {
  return JSON.stringify([...parseSeenReveals(raw), plantId].slice(-200));
}
