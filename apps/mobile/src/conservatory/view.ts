import {
  canonicalArtIdV1, DAILY_STORM, ECONOMY, FIRST_FRONT, isFlora, matchReaction, pieceCell, plantAppraisal, planStrike,
  previewStrike, resolveStorm, spendableSuncoins, WEATHER, WEIGHT_TIERS,
  type Board, type Plant, type ReactionId, type StormEvent, type StrikeWeather, type Weather,
} from '@bloomshock/engine';
import type { GardenStore } from '../game/store';
import type { localForecast } from '../game/weather';
import type { ServerSnapshot } from '../game/server-sync';
import { record } from '../net/api';
import { revealedBucket } from '../renderer/breakage';
import type { CanvasPop, CanvasStrike, ConservatoryOccupant } from '../renderer/types';
import { reactionsFromStrikes } from './occupants';

export type PlantView = Omit<ServerSnapshot['garden']['plants'][number], 'plantedAtMs' | 'strikes' | 'cells'> & {
  readonly plantedAtMs: number | null;
  readonly strikes: readonly StrikeWeather[];
  readonly cells: readonly number[];
};
export const compass = { N: 'North', E: 'East', S: 'South', W: 'West' };
export const sunGlyph = '\u2600\uFE0E';
export const amount = (value: number) => Math.round(value).toLocaleString();
export type Range = readonly [number, number];

export type GraftCandidate = Pick<PlantView, 'plantId' | 'kind' | 'state' | 'readyAtMs'> & {
  readonly gene?: PlantView['gene'] | undefined;
};

export function eligibleGraftPartners<P extends readonly GraftCandidate[]>(
  plants: P,
  plantId: string,
  nowMs: number,
): P[number][] {
  const partners: P[number][] = [];
  for (const other of plants) {
    if (other.plantId !== plantId && (other.kind === 'titan' || other.kind === 'flora') &&
        other.state !== 'COMMITTED' && other.readyAtMs <= nowMs && other.gene !== 'ghost') {
      partners.push(other);
    }
  }
  return partners;
}

function isLiving(state: PlantView['state']) {
  return state === 'GROWING' || state === 'LOCKED' || state === 'COMMITTED';
}

export function occupiedBeds(
  beds: readonly Pick<ServerSnapshot['garden']['beds'][number], 'bedId' | 'cell'>[],
  plants: readonly Pick<PlantView, 'state' | 'cells' | 'bedId'>[],
): ReadonlySet<number> {
  const occupied = new Set<number>();
  for (const plant of plants) {
    if (!isLiving(plant.state)) continue;
    for (const bed of beds) {
      if (plant.bedId === bed.bedId || plant.cells.includes(bed.cell)) occupied.add(bed.cell);
    }
  }
  return occupied;
}

export function openBedsLabel(count: number) {
  if (count === 0) return 'All beds planted';
  return count === 1 ? '1 bed open' : count + ' beds open';
}

/** `fixedWeight` marks boards like the Daily Storm, where every plant has the same published weight. */
export function strikeFeedback(events: readonly StormEvent[], id: string, fixedWeight = false): {
  arc?: { fromCell: number; toCell: number }; pops: CanvasPop[];
} {
  const pops: CanvasPop[] = [];
  let arc: { fromCell: number; toCell: number } | undefined;
  for (const event of events) {
    if (event.kind !== 'resolution') continue;
    const { candidate, result } = event;
    if (candidate.source === 'arc' && candidate.from !== undefined) {
      arc ??= { fromCell: candidate.from, toCell: candidate.cell };
    }
    const shatter = result.outcome === 'shattered';
    const accepted = result.outcome === 'accepted';
    const value = fixedWeight || result.plant.strikes.length >= 2 ? '✦ ' + amount(plantAppraisal(result.plant)) : 'Struck';
    pops.push({
      id: id + ':' + pops.length, cell: candidate.cell,
      text: shatter ? 'Shattered' : accepted ? value : 'Saved by shell',
      tone: shatter ? 'crimson' : accepted ? 'gold' : 'teal',
    });
  }
  return { ...(arc ? { arc } : {}), pops };
}

export function specimenOccupants(
  plants: readonly PlantView[], beds: ServerSnapshot['garden']['beds'], events: readonly Record<string, unknown>[],
): readonly ConservatoryOccupant[] {
  return plants.flatMap((plant): ConservatoryOccupant[] => {
    const cellId = plant.cells[0] ?? beds.find(bed => bed.bedId === plant.bedId)?.cell;
    if (cellId === undefined || !isLiving(plant.state)) return [];
    const counted = events.flatMap(event => {
      const data = record(event.payload);
      return event.topic === 'garden.strike' && data?.plantId === plant.plantId && data.outcome === 'accepted' &&
        typeof data.reaction === 'string' ? [data.reaction as ReactionId] : [];
    });
    const reactions = [...new Set([...reactionsFromStrikes(plant.strikes), ...counted])];
    return [{ id: plant.plantId, cellId, speciesId: plant.speciesId, kind: plant.kind, rarity: plant.rarity, strikes: plant.strikes,
      reactions, footprint: plant.kind === 'titan' ? 2 : 1, weightBucket: revealedBucket(plant.strikes.length, plant.weightGrams),
      ...(plant.gene ? { gene: plant.gene, ...(plant.genePattern === undefined ? {} : { genePattern: plant.genePattern }) } : {}) }];
  });
}

export function latestStrike(
  events: readonly Record<string, unknown>[], occupants: readonly ConservatoryOccupant[], nowMs: number,
): { readonly animation: CanvasStrike; readonly shattered: boolean; readonly id: number; readonly pop?: CanvasPop } | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    const data = record(event.payload);
    if (event.topic !== 'garden.strike' || typeof event.id !== 'number' || typeof event.createdAtMs !== 'number' ||
        nowMs - event.createdAtMs > 3500 || typeof data?.weather !== 'string' || !Object.hasOwn(WEATHER.odds, data.weather)) continue;
    const targetCell = occupants.find(occupant => occupant.id === data.plantId)?.cellId;
    const shatter = data.outcome === 'shattered';
    const intercept = data.outcome === 'intercepted';
    const text = shatter ? 'Shattered' : intercept ? 'Saved by shell'
      : typeof data.reaction === 'string' ? data.reaction.replaceAll('_', ' ').replace(/^./, char => char.toUpperCase()) : 'Struck';
    return {
      ...(targetCell === undefined ? {} : { pop: { id: String(event.id), cell: targetCell, text,
        tone: shatter ? 'crimson' : intercept ? 'teal' : 'gold' } }),
      id: event.id, shattered: data.outcome === 'shattered',
      animation: { atMs: Date.now(), weather: data.weather as Weather, events: [],
        targetCell },
    };
  }
}

export function boardPlant(plant: PlantView, weightGrams: number): Plant {
  const base = plant.provenance === 'first_front' ? FIRST_FRONT.baseValue : ECONOMY.seedClasses[plant.rarity === 'prismatic' ? 'mythic' : plant.rarity].baseValue;
  return {
    id: plant.plantId, rarity: plant.rarity, baseValue: base * (plant.kind === 'titan' ? DAILY_STORM.titanMultiplier : 1),
    weightGrams, strikes: plant.strikes, checksUsed: plant.checksUsed, goodReactions: plant.goodReactions,
    readyAtMs: plant.readyAtMs, glassShell: plant.glassShell, releasedTransfers: plant.releasedTransfers ?? 0,
    ...(plant.escrowClaim === undefined ? {} : { escrowClaim: plant.escrowClaim }),
    ...(plant.provenance === undefined ? {} : { provenance: plant.provenance }),
    overloadUsed: plant.strikes.some((weather, index) => matchReaction(plant.strikes[index - 1], weather, 0).id === 'overload'),
    harvestDisabled: plant.state === 'COMMITTED',
    // Ghost fragility (+10 shatter points) must show up in every Hold/Harvest preview.
    ...(plant.gene ? { gene: plant.gene, ...(plant.genePattern === undefined ? {} : { genePattern: plant.genePattern }) } : {}),
  };
}

export function boardView(garden: Pick<ServerSnapshot['garden'], 'rows' | 'columns' | 'beds'> & { readonly plants: readonly PlantView[] }): Board {
  return { rows: garden.rows, columns: garden.columns, pieces: garden.plants.flatMap((plant): Board['pieces'][number][] => {
    if (!isLiving(plant.state)) return [];
    const cell = plant.cells[0] ?? garden.beds.find(bed => bed.bedId === plant.bedId)?.cell;
    if (cell === undefined) return [];
    if (plant.kind === 'flora' || plant.kind === 'titan') {
      return [{ kind: plant.kind, cells: plant.cells, plant: boardPlant(plant, WEIGHT_TIERS[0]!.lowerKg * 1000) }];
    }
    if (plant.kind === 'copper_reed') return plant.redirect ? [{ kind: plant.kind, cell, redirect: plant.redirect }] : [];
    return [{ kind: plant.kind, cell }];
  }) };
}

export function inspectValues(state: GardenStore, plant: PlantView, forecast: ReturnType<typeof localForecast> | null) {
  const exact = state.mode === 'demo';
  const full = exact ? state.demo.offline.board.pieces.filter(isFlora).find(piece => piece.plant.id === plant.plantId)?.plant : undefined;
  const bounds = plant.weightRange ?? { minKg: WEIGHT_TIERS[0]!.lowerKg, maxKg: WEIGHT_TIERS.at(-1)!.upperKg };
  const weight = full?.weightGrams ?? plant.weightGrams;
  const weights: Range = weight === undefined ? [bounds.minKg * 1000, bounds.maxKg * 1000] : [weight, weight];
  const specimens = weights.map(weight => full ?? boardPlant(plant, weight));
  const nominal = specimens[0]!;
  const transfers = nominal.releasedTransfers + (nominal.escrowClaim ?? 0);
  const estimateBeforeDeductions = !exact && (plant.releasedTransfers === undefined || plant.escrowClaim === undefined);
  const repayment = full?.releasedTransfers ?? plant.releasedTransfers;
  const nowSuncoins = plant.harvestSuncoins === undefined ? specimens.map(item => Math.max(0,
    spendableSuncoins(item.baseValue, item.strikes.length, item.goodReactions, item.weightGrams) - (estimateBeforeDeductions ? 0 : transfers)))
    : [plant.harvestSuncoins];
  const nowAppraisal = plant.harvestAppraisal === undefined ? specimens.map(plantAppraisal) : [plant.harvestAppraisal];
  const board = exact ? state.demo.offline.board : state.server?.snapshot.garden && boardView(state.server.snapshot.garden);
  const speciesByPlant = exact ? undefined : new Map(state.server?.snapshot.garden.plants.map(item => [item.plantId, item.speciesId]));
  const target = board?.pieces.filter(isFlora).find(piece => piece.plant.id === plant.plantId);
  let next: { readonly weather: StrikeWeather; readonly atMs: number; readonly inversion: ReactionId | null } | null = null;
  if (board && target) for (const storm of forecast?.exact ?? []) {
    if (storm.weather === 'clear' || storm.startsAtMs < state.nowMs) continue;
    const preview = resolveStorm(board, storm, {
      nowMs: storm.startsAtMs, decideShatter: () => false,
      ...(speciesByPlant
        ? { weightRandom: () => () => 0, openGardenArt: item => canonicalArtIdV1(speciesByPlant.get(item.id) ?? 'flora', item.rarity) }
        : { fixedWeight: true }),
      ...('season' in storm && (storm.season === 'S1' || storm.season === 'S2' || storm.season === 'S3') ? { season: storm.season } : {}),
      ...(storm.inversion ? { inversion: storm.inversion } : {}),
    });
    const strike = preview.events.find(event => event.kind === 'resolution' && event.candidate.cell === pieceCell(target));
    if (strike?.kind === 'resolution') {
      next = { weather: strike.candidate.plan.weather, atMs: storm.startsAtMs, inversion: storm.inversion };
      break;
    }
  }
  const plan = next ? planStrike(nominal, next.weather, next.atMs, next.inversion ?? undefined) : null;
  const values = plan ? specimens.map(item => previewStrike({
    baseValue: item.baseValue, weightGrams: item.weightGrams, stacks: item.strikes.length, goodReactions: item.goodReactions,
    reaction: plan.reaction.class, raidProbability: 0, releasedTransfers: estimateBeforeDeductions ? 0 : item.releasedTransfers,
    escrowClaim: estimateBeforeDeductions ? 0 : item.escrowClaim ?? 0, glassShell: item.glassShell,
    overload: plan.reaction.id === 'overload' && !item.overloadUsed, gene: item.gene ?? null,
  })) : [];
  return { exact, weights, nowSuncoins, nowAppraisal, next, plan, values, repayment, estimateBeforeDeductions,
    authoritativeHarvest: plant.harvestSuncoins !== undefined,
    overload: plan?.reaction.id === 'overload' && !nominal.overloadUsed };
}

export function rangeLabel(values: readonly number[], glyph: string, format = amount): string {
  if (!values.length) return '—';
  const low = Math.min(...values);
  const high = Math.max(...values);
  return (format(low) === format(high) ? format(low) : format(low) + '–' + format(high)) + glyph;
}
