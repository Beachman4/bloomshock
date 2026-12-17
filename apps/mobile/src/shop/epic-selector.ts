import { SKU_REGISTRY } from '@bloomshock/engine';
import type { Seed } from '../game/model';
import type { ApiClient } from '../net/api';
import { integer, object, text } from '../net/decode-fields';
import { speciesArtId } from '../renderer/species';

const choices = Array.from({ length: SKU_REGISTRY.bs_starter_299.entitlements.epicSelector.launchChoices }, (_, index) =>
  'sp_epic_' + String(index + 1).padStart(2, '0'));

export interface EpicOption {
  readonly artId: string;
  readonly speciesId: string;
  /** Every matching seed is already in the tray, so the server pays Dust instead. */
  readonly duplicate: boolean;
}

/**
 * The server lists more species IDs than there are different Epic plants. Show each plant once,
 * and pick an ID the player isn't holding so the choice becomes a seed and not Dust.
 */
export function epicSelectorOptions(seeds: readonly Pick<Seed, 'speciesId' | 'rarity'>[]): readonly EpicOption[] {
  const held = new Set(seeds.filter(seed => seed.rarity === 'epic').map(seed => seed.speciesId));
  const byArt = new Map<string, EpicOption>();
  for (const speciesId of choices) {
    const artId = speciesArtId(speciesId, 'epic');
    const current = byArt.get(artId);
    if (!current || (current.duplicate && !held.has(speciesId))) byArt.set(artId, { artId, speciesId, duplicate: held.has(speciesId) });
  }
  return [...byArt.values()];
}

export function redeemEpicSelector(api: ApiClient, inventoryId: string, speciesId: string) {
  return api.request('/v1/commerce/epic-selector/redeem', value => {
    const data = object(value);
    return { speciesId: text(data.speciesId), seedId: data.seedId === null ? null : text(data.seedId), duplicateDust: integer(data.duplicateDust) };
  }, { method: 'POST', body: { inventoryId, speciesId } });
}
