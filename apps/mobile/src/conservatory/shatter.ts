import {
  matchReaction, plantAppraisal, REACTIONS, shatterProbability, spendableSuncoins, type GardenStormPayload, type StrikeWeather,
} from '@bloomshock/engine';
import { record } from '../net/api';
import { array, integer, object, text } from '../net/decode-fields';
import type { Seed } from '../game/model';
import { displayName, speciesArtId } from '../renderer/species';
import { boardPlant, type PlantView } from './view';

export interface ShatterLoss {
  readonly plantId: string;
  readonly cell: number;
  readonly artId: string;
  readonly name: string;
  /** Strikes it was holding when it broke. */
  readonly strikes: readonly StrikeWeather[];
  readonly weather: StrikeWeather;
  readonly shatterPercent: number;
  /** Unknown until the second strike reveals the weight. */
  readonly appraisal?: number;
  readonly bankSuncoins?: number;
  readonly salvage?: number;
  readonly dareCode?: string;
  /** The one rewarded placement here. The server refuses every other rarity and jar seeds. */
  readonly seedAd: boolean;
  readonly plant?: Pick<PlantView, 'kind' | 'rarity' | 'provenance'>;
}

type GameEvent = Readonly<Record<string, unknown>>;

export function dareCodes(events: readonly GameEvent[]): ReadonlyMap<string, string> {
  return new Map(events.flatMap(event => {
    const dare = event.topic === 'garden.dare' ? record(event.payload) : undefined;
    return typeof dare?.code === 'string' && typeof dare.plantId === 'string' ? [[dare.plantId, dare.code] as const] : [];
  }));
}

const adRarities: ReadonlySet<string> = new Set(['common', 'rare', 'epic']);

function valueBefore(plant: PlantView, strikes: readonly StrikeWeather[]) {
  if (plant.weightGrams === undefined) return {};
  let goodReactions = 0;
  let reweighed = false;
  strikes.forEach((weather, index) => {
    const reaction = matchReaction(strikes[index - 1], weather, goodReactions);
    if (reaction.class === 'good') goodReactions++;
    if (reaction.id === 'overload' && index >= plant.strikes.length) reweighed = true;
  });
  // An Overload inside the same storm can have changed the weight since we last saw it.
  if (reweighed) return {};
  const lost = { ...boardPlant(plant, plant.weightGrams), strikes,
    goodReactions: strikes.length === plant.strikes.length ? plant.goodReactions : goodReactions };
  return { appraisal: plantAppraisal(lost), bankSuncoins: Math.max(0,
    spendableSuncoins(lost.baseValue, strikes.length, lost.goodReactions, lost.weightGrams) - lost.releasedTransfers - (lost.escrowClaim ?? 0)) };
}

/**
 * The plants a storm really destroyed, biggest loss first. A Glasswort save never reaches this list,
 * so nothing on the card can be offered for one.
 */
export function shatterLosses(storm: GardenStormPayload, before: ReadonlyMap<string, PlantView>,
  dares: ReadonlyMap<string, string> = new Map()): readonly ShatterLoss[] {
  return storm.preShatterSnapshots.flatMap((snapshot): ShatterLoss[] => {
    const cell = Math.min(...snapshot.cells);
    const beat = storm.beats.find(item => item.kind === 'resolution' && item.cell === cell && item.outcome === 'shattered');
    if (beat?.kind !== 'resolution') return [];
    const plant = before.get(snapshot.plantId);
    const salvage = storm.settlements.find(item => item.plantId === snapshot.plantId)?.netSuncoins;
    const dareCode = dares.get(snapshot.plantId);
    return [{
      plantId: snapshot.plantId, cell, artId: snapshot.artId, name: displayName(snapshot.artId), strikes: snapshot.strikes,
      weather: beat.weather,
      shatterPercent: Math.round(shatterProbability(beat.depth, beat.reaction ? REACTIONS[beat.reaction].class : 'neutral') * 100),
      ...(plant ? valueBefore(plant, snapshot.strikes) : {}),
      ...(salvage === undefined ? {} : { salvage }), ...(dareCode === undefined ? {} : { dareCode }),
      ...(plant ? { plant } : {}),
      seedAd: !!plant && (plant.provenance ?? 'ordinary') === 'ordinary' && adRarities.has(plant.rarity),
    }];
  }).sort((a, b) => (b.appraisal ?? 0) - (a.appraisal ?? 0));
}

const rarityOrder = ['common', 'rare', 'epic', 'mythic', 'prismatic'];

/** The closest seed to what was lost. It never spends a rarer seed than the one that broke. */
export function replantSeed({ plant, artId }: ShatterLoss, seeds: readonly Seed[]): Seed | undefined {
  if (!plant) return undefined;
  const sprint = plant.provenance === 'first_front';
  const rank = rarityOrder.indexOf(plant.rarity);
  return seeds.filter(seed => seed.kind === plant.kind && (seed.provenance === 'first_front') === sprint && rarityOrder.indexOf(seed.rarity) <= rank)
    .sort((a, b) => Number(speciesArtId(b.speciesId, b.rarity) === artId) - Number(speciesArtId(a.speciesId, a.rarity) === artId) ||
      rarityOrder.indexOf(b.rarity) - rarityOrder.indexOf(a.rarity))[0];
}

export interface SentDare {
  readonly code: string;
  readonly plantName: string;
  readonly shatterPercent: number;
  readonly createdAtMs: number;
  readonly heldCount: number;
  readonly cashedCount: number;
  readonly survivedCount: number;
}

export function decodeSentDares(value: unknown): readonly SentDare[] {
  return array(object(value).dares, raw => {
    const dare = object(raw);
    return { code: text(dare.code), plantName: text(dare.plantName), shatterPercent: integer(dare.shatterPercent),
      createdAtMs: integer(dare.createdAtMs), heldCount: integer(dare.heldCount), cashedCount: integer(dare.cashedCount),
      survivedCount: integer(dare.survivedCount) };
  });
}

/** Undefined until somebody has answered. */
export function dareFeedback({ heldCount, cashedCount }: Pick<SentDare, 'heldCount' | 'cashedCount'>): string | undefined {
  if (!heldCount && !cashedCount) return undefined;
  return `${heldCount} ${heldCount === 1 ? 'friend' : 'friends'} held, ${cashedCount} cashed out`;
}
