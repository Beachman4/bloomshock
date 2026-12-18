import type { GenePattern, GeneVariant, Rarity } from '@bloomshock/engine';
import { record } from '../net/api';
import { array, boolean, integer, member, object, text } from '../net/decode-fields';
import type { GardenStore } from '../game/store';

const seedRarities = ['common', 'rare', 'epic', 'mythic', 'prismatic'] as const;
const provenance = ['earned', 'purchased', 'exhibition', 'heirloom'] as const;
type Provenance = typeof provenance[number];

export type DomeTrophy = {
  id: string; speciesId?: string; rarity?: Rarity; appraisal: number; mark: Provenance; harvestReceipt: boolean;
  /** Provenance card fields, present for server trophies. Genes never change the payout. */
  gene?: GeneVariant; genePattern?: GenePattern; weightGrams?: number | null; stormsSurvived?: number | null;
  peakShatterPercent?: number | null; cultivatedBy?: string | null; serial?: number | null; createdAtMs?: number;
};

export function speciesRarity(speciesId: string): Rarity {
  if (speciesId === 'ftue_starfruit') return 'mythic';
  return seedRarities.find(value => speciesId.startsWith(`sp_${value}_`)) ?? 'common';
}

export function selectOwnedTrophies(state: GardenStore): readonly DomeTrophy[] {
  if (state.mode === 'demo') return state.demo.trophies.map(trophy => ({
    id: trophy.id, speciesId: trophy.speciesId, rarity: speciesRarity(trophy.speciesId), appraisal: trophy.appraisal,
    mark: trophy.heirloom ? 'heirloom' : 'earned', harvestReceipt: !trophy.heirloom,
  }));
  const snapshot = state.server?.snapshot;
  if (!snapshot) return [];
  if (!snapshot.hasOwnedTrophies) return mergeTrophyEvents([], snapshot.events, snapshot.garden.plants);
  return snapshot.ownedTrophies.map(trophy => ({
    id: trophy.trophyId, appraisal: trophy.appraisal, harvestReceipt: false,
    speciesId: trophy.speciesId, rarity: trophy.rarity ?? speciesRarity(trophy.speciesId),
    mark: trophy.provenance === 'auction_purchase' ? 'purchased' :
      trophy.provenance === 'ineligible' ? 'earned' : trophy.provenance,
    ...(trophy.gene ? { gene: trophy.gene, ...(trophy.genePattern === undefined ? {} : { genePattern: trophy.genePattern }) } : {}),
    weightGrams: trophy.weightGrams, stormsSurvived: trophy.stormsSurvived, peakShatterPercent: trophy.peakShatterPercent,
    cultivatedBy: trophy.cultivatedBy, serial: trophy.serial, createdAtMs: trophy.createdAtMs,
  }));
}

export function decodeDomeCache(value: unknown): DomeTrophy[] {
  return array(value, raw => {
    const data = object(raw);
    return { id: text(data.id), appraisal: integer(data.appraisal), mark: member(data.mark, provenance),
      harvestReceipt: boolean(data.harvestReceipt), ...(data.speciesId === undefined ? {} : { speciesId: text(data.speciesId) }),
      ...(data.rarity === undefined ? {} : { rarity: member(data.rarity, seedRarities) }) };
  });
}

export function mergeTrophyEvents(
  previous: readonly DomeTrophy[],
  events: readonly Record<string, unknown>[],
  plants: readonly { plantId: string; speciesId: string; rarity: Rarity }[],
): DomeTrophy[] {
  const trophies = new Map(previous.map(trophy => [trophy.id, trophy]));
  const identified = new Map(plants.map(plant => [plant.plantId, { speciesId: plant.speciesId, rarity: plant.rarity }]));
  for (const event of events) {
    const payload = record(event.payload);
    if (!payload) continue;
    if (event.topic === 'garden.planted' && typeof payload.plantId === 'string' && typeof payload.speciesId === 'string') {
      const rarity = seedRarities.find(value => value === payload.rarity) ?? speciesRarity(payload.speciesId);
      identified.set(payload.plantId, { speciesId: payload.speciesId, rarity });
    }
    if (event.topic !== 'garden.terminal') continue;
    const trophy = record(payload.trophy);
    const mark = provenance.find(value => value === trophy?.provenance);
    if (!mark || typeof trophy?.trophyId !== 'string' || typeof trophy.appraisal !== 'number' ||
        !Number.isSafeInteger(trophy.appraisal) || trophy.appraisal < 0) continue;
    const plant = typeof payload.plantId === 'string' ? identified.get(payload.plantId) : undefined;
    trophies.set(trophy.trophyId, { ...trophies.get(trophy.trophyId), ...plant,
      id: trophy.trophyId, appraisal: trophy.appraisal, mark, harvestReceipt: payload.terminal === 'harvest' });
  }
  return [...trophies.values()];
}
