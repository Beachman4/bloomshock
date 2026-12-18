import {
  buildCascadeTimeline, buildGardenStormPayload, canonicalArtIdV1, REACTIONS, shatterProbability, WEATHER,
  type BoardPiece, type CascadeBeat, type GardenStormPayload, type StormSpecimenSnapshot, type Wind,
} from '@bloomshock/engine';
import type { LocalGarden, StormLog } from '../game/model';
import { record } from '../net/api';
import { displayName } from '../renderer/species';
import type { CanvasPop, ConservatoryOccupant } from '../renderer/types';
import { reactionsFromStrikes } from './occupants';
import { actualShatterPercent, heartbeatMs, needsHeartbeat } from './risk';

type RollOdds = Pick<StormSpecimenSnapshot, 'shatterProbability' | 'reactionClass'>;
type Resolution = Extract<CascadeBeat, { kind: 'resolution' }>;
type GameEvent = Readonly<Record<string, unknown>>;

const budgetMs = 3_700;
const freshMs = 5_000;
const localFreshMs = 2_200;
export const cheatFreezeMs = 200;
export const shatterSilenceMs = 120;

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isStrike = (value: unknown) => typeof value === 'string' && value !== 'clear' && Object.hasOwn(WEATHER.odds, value);
const phasesByKind: Readonly<Record<string, readonly number[]>> = {
  fern: [1], shield: [2], bolt: [3], strike: [1, 4, 6], skip: [1, 4, 6], queue: [1, 4, 6], reaction: [1, 5, 6], resolution: [1, 7],
};

function decodeBeat(value: unknown, cellCount: number): CascadeBeat | undefined {
  const beat = record(value);
  const cell = (value: unknown) => isCount(value) && value < cellCount;
  if (!beat || typeof beat.kind !== 'string' || !Object.hasOwn(phasesByKind, beat.kind) ||
      !phasesByKind[beat.kind]!.includes(beat.phase as number) || !cell(beat.cell)) return;
  if ((beat.from !== undefined && !cell(beat.from)) || (beat.redirect !== undefined && !cell(beat.redirect))) return;
  if (beat.kind === 'fern' || beat.kind === 'shield') return beat.from === undefined ? undefined : value as CascadeBeat;
  if (beat.kind === 'bolt') {
    return ['hit', 'absorbed', 'fizzle'].includes(beat.outcome as string) ? value as CascadeBeat : undefined;
  }
  if (!isStrike(beat.weather) || !isCount(beat.depth) || beat.depth < 1 || beat.depth > WEATHER.maxStrikes ||
      (beat.reaction !== null && (typeof beat.reaction !== 'string' || !Object.hasOwn(REACTIONS, beat.reaction)))) return;
  if (beat.kind === 'resolution' && !['accepted', 'intercepted', 'shattered'].includes(beat.outcome as string)) return;
  const { revealedGain, shatterProbability: _probability, reactionClass: _class, ...hidden } = beat;
  // A gain on the first strike would give away the weight before its reveal.
  return { ...hidden, ...decodeRollOdds(beat),
    ...(isCount(revealedGain) && beat.outcome === 'accepted' && beat.depth >= 2 ? { revealedGain } : {}),
  } as unknown as CascadeBeat;
}

function decodeRollOdds(data: Record<string, unknown>): RollOdds {
  const { shatterProbability, reactionClass } = data;
  return {
    ...(typeof shatterProbability === 'number' && shatterProbability >= 0 && shatterProbability <= 1 ? { shatterProbability } : {}),
    ...(reactionClass === 'good' || reactionClass === 'neutral' || reactionClass === 'bad' ? { reactionClass } : {}),
  };
}

/** An unreadable storm returns undefined so its older strike events can still play. */
export function decodeGardenStorm(value: unknown): GardenStormPayload | undefined {
  const data = record(value);
  if (data?.version !== 2 || typeof data.stormId !== 'string' || !data.stormId || !isCount(data.resolvedAtMs) ||
      !isStrike(data.weather) || !WEATHER.winds.includes(data.wind as Wind) || !isCount(data.rows) || !isCount(data.columns) ||
      !Array.isArray(data.beats) || !Array.isArray(data.preShatterSnapshots) || !Array.isArray(data.settlements)) return;
  const count = data.rows * data.columns;
  const beats = data.beats.map(beat => decodeBeat(beat, count));
  const decodeSnapshots = (value: unknown) => {
    if (!Array.isArray(value)) return;
    const snapshots = value.map(record);
    if (snapshots.some(item => typeof item?.plantId !== 'string' || typeof item.artId !== 'string' ||
        !Array.isArray(item.cells) || !item.cells.length || item.cells.some(cell => !isCount(cell) || cell >= count) ||
        !Array.isArray(item.strikes) || !item.strikes.every(isStrike))) return;
    return snapshots.map(item => {
      const { shatterProbability: _probability, reactionClass: _class, ...snapshot } = item!;
      return { ...snapshot, ...decodeRollOdds(item!) } as unknown as StormSpecimenSnapshot;
    });
  };
  const preShatterSnapshots = decodeSnapshots(data.preShatterSnapshots);
  const preStormSnapshots = decodeSnapshots(data.preStormSnapshots);
  const settlements = data.settlements.map(record);
  if (beats.some(beat => !beat) || !preShatterSnapshots ||
      settlements.some(item => typeof item?.plantId !== 'string' || !isCount(item.netSuncoins))) return;
  const { preStormSnapshots: _snapshots, ...storm } = data;
  return { ...storm, beats, preShatterSnapshots, ...(preStormSnapshots ? { preStormSnapshots } : {}) } as unknown as GardenStormPayload;
}

/** Marks every storm in the batch as seen and returns the newest one that is recent enough to play. */
export function takeStorm(events: readonly GameEvent[], seen: Set<string>, nowMs: number) {
  let latest: GardenStormPayload | undefined;
  for (const event of events) {
    const storm = event.topic === 'garden.storm' ? decodeGardenStorm(event.payload) : undefined;
    if (!storm) continue;
    const createdAt = typeof event.createdAtMs === 'number' ? event.createdAtMs : storm.resolvedAtMs;
    if (!seen.has(storm.stormId) && nowMs - createdAt <= freshMs) latest = storm;
    seen.add(storm.stormId);
  }
  return latest;
}

export const isLocalStormFresh = (log: StormLog, nowMs: number) => nowMs - log.atMs <= localFreshMs;
export const localStormId = (log: StormLog) => `local:${log.atMs}:${log.weather}`;

/** Projects an offline storm through the server's payload, so both modes share one reveal. */
export function localStorm(log: StormLog, garden: Pick<LocalGarden, 'species' | 'offline'>, wind: Wind): GardenStormPayload {
  const { rows, columns } = garden.offline.board;
  const rarities = new Map(log.events.flatMap(event =>
    event.kind === 'resolution' ? [[event.result.plant.id, event.result.plant.rarity] as const] : []));
  const artFor = (id: string) => canonicalArtIdV1(garden.species[id] ?? 'flora', rarities.get(id) ?? 'common');
  const pieces = log.events.flatMap((event): BoardPiece[] => {
    if (event.kind !== 'resolution') return [];
    const { plant } = event.result;
    const { cell } = event.candidate;
    return artFor(plant.id) === 'starfruit_titan'
      ? [{ kind: 'titan', plant, cells: [cell, cell + 1, cell + columns, cell + columns + 1] }]
      : [{ kind: 'flora', plant, cells: [cell] }];
  });
  return buildGardenStormPayload({ stormId: localStormId(log), resolvedAtMs: log.atMs, wind,
    // Mist Ferns still wet their neighbors under clear skies.
    weather: log.weather === 'clear' ? 'rain' : log.weather, source: 'epoch' },
  { board: { rows, columns, pieces }, events: log.events }, artFor);
}

export interface CascadeStep {
  readonly beat: CascadeBeat;
  readonly startMs: number;
  /** Later than `startMs` when the moment freezes before its outcome shows. */
  readonly revealMs: number;
}

export interface CascadePlan {
  readonly steps: readonly CascadeStep[];
  readonly heartbeat?: { readonly startMs: number; readonly cells: readonly number[] };
  readonly endMs: number;
}

const isPop = (beat: CascadeBeat): beat is Resolution & { phase: 7 } => beat.kind === 'resolution' && beat.phase === 7;

export function preRollShatterPercent(beat: Resolution, snapshot?: RollOdds): number {
  const effectiveClass = beat.reactionClass ?? snapshot?.reactionClass ?? (beat.reaction ? REACTIONS[beat.reaction].class : 'neutral');
  return Math.round((beat.shatterProbability ?? snapshot?.shatterProbability ?? shatterProbability(beat.depth, effectiveClass)) * 100);
}

/** `shelled` holds the cells whose plant has a Glass Shell after the storm. */
export function planCascade(storm: GardenStormPayload, { reducedMotion, shelled }: {
  reducedMotion: boolean; shelled: ReadonlySet<number>;
}): CascadePlan {
  const pops = storm.beats.filter(isPop);
  const risky = reducedMotion ? [] : pops.filter(beat => needsHeartbeat(actualShatterPercent(
    preRollShatterPercent(beat, (beat.outcome === 'shattered' ? storm.preShatterSnapshots : storm.preStormSnapshots)
      ?.find(item => Math.min(...item.cells) === beat.cell)),
    beat.outcome === 'intercepted' || (shelled.has(beat.cell) && beat.reaction !== 'glasswort'),
  )));
  const cheats = pops.filter(pop => pop.outcome === 'intercepted').length;
  const reserved = cheats * cheatFreezeMs + (risky.length ? heartbeatMs : 0) +
    (!reducedMotion && pops.some(pop => pop.outcome === 'shattered') ? shatterSilenceMs : 0);
  const timeline = buildCascadeTimeline(storm.beats, reducedMotion ? 0 : Math.max(0, budgetMs - reserved));
  const steps: CascadeStep[] = [];
  let shift = 0;
  let endMs = 0;
  let heartbeat: CascadePlan['heartbeat'];
  let silenced = false;
  for (const { beat, startMs: baseMs, durationMs } of timeline) {
    if (risky.length && !heartbeat && isPop(beat)) {
      // Every risky plant is marked, including survivors, so the buildup never gives away the outcome.
      heartbeat = { startMs: baseMs + shift, cells: risky.map(pop => pop.cell) };
      shift += heartbeatMs;
    }
    const startMs = baseMs + shift;
    let hold = 0;
    if (isPop(beat) && beat.outcome === 'intercepted' && !reducedMotion) hold = cheatFreezeMs;
    if (!reducedMotion && isPop(beat) && beat.outcome === 'shattered' && !silenced) {
      hold = shatterSilenceMs;
      silenced = true;
    }
    shift += hold;
    steps.push({ beat, startMs, revealMs: startMs + hold });
    endMs = Math.max(endMs, startMs + hold + durationMs);
  }
  return { steps, endMs, ...(heartbeat ? { heartbeat } : {}) };
}

/** Every time at which the picture or the sound changes. */
export function cascadeMoments({ steps, heartbeat, endMs }: CascadePlan): number[] {
  return [...new Set([...steps.flatMap(step => [step.startMs, step.revealMs]), ...(heartbeat ? [heartbeat.startMs] : []), endMs])]
    .sort((a, b) => a - b);
}

function popFor(storm: GardenStormPayload, beat: Resolution): CanvasPop {
  const id = [storm.stormId, beat.phase, beat.cell].join(':');
  if (beat.outcome === 'shattered') return { id, cell: beat.cell, text: 'Shattered', tone: 'crimson' };
  if (beat.outcome === 'intercepted') return { id, cell: beat.cell, text: 'CHEATED', tone: 'crystal' };
  return { id, cell: beat.cell, tone: 'gold', text: beat.revealedGain !== undefined ? '✦ +' + beat.revealedGain.toLocaleString()
    : beat.reaction ? displayName(beat.reaction) : 'Struck' };
}

/**
 * Living Weather Circuit: every conducted arc and Copper Reed redirect revealed so far, joined into one ordered
 * bed-to-bed path. Presentation only — resolution order, the 3-reaction cap and payouts are untouched.
 */
export function weatherCircuit(beats: readonly CascadeBeat[]): readonly number[] {
  const path: number[] = [];
  const link = (from: number, to: number) => {
    if (from === to) return;
    if (path.at(-1) !== from) path.push(from);
    path.push(to);
  };
  for (const beat of beats) {
    if (beat.kind === 'bolt' && beat.redirect !== undefined) link(beat.cell, beat.redirect);
    else if ((beat.kind === 'strike' || beat.kind === 'resolution') && beat.from !== undefined && beat.weather === 'lightning') {
      link(beat.from, beat.cell);
    }
  }
  return path;
}

/** Reactions chained so far in this storm. Two or more light the OVERCHARGED bar. */
export function chainCount(resolutions: readonly Resolution[]): number {
  return resolutions.filter(beat => beat.outcome === 'accepted' && beat.reaction !== null).length;
}

export const overchargeThreshold = 2;

export function cascadeFrame(storm: GardenStormPayload, plan: CascadePlan, elapsedMs: number) {
  const revealed = plan.steps.flatMap(({ beat, revealMs }) => beat.kind === 'resolution' && revealMs <= elapsedMs ? [beat] : []);
  const shown = plan.steps.flatMap(({ beat, revealMs }) => revealMs <= elapsedMs ? [beat] : []);
  const chain = chainCount(revealed);
  const shattered = new Set(revealed.filter(beat => beat.outcome === 'shattered').map(beat => beat.cell));
  const lost = storm.preShatterSnapshots.filter(snapshot => shattered.has(Math.min(...snapshot.cells)));
  const { heartbeat, endMs, steps } = plan;
  return {
    playing: elapsedMs < endMs,
    resolutions: revealed,
    beats: steps.filter(step => step.revealMs === elapsedMs).map(step => step.beat),
    /** Cells holding still on a cracked plant. A saved plant looks exactly like a lost one here. */
    frozen: steps.filter(step => step.startMs <= elapsedMs && elapsedMs < step.revealMs).map(step => step.beat.cell),
    heartbeat: heartbeat && heartbeat.startMs <= elapsedMs && elapsedMs < heartbeat.startMs + heartbeatMs ? heartbeat.cells : [],
    pops: revealed.map(beat => popFor(storm, beat)),
    /** Gains hidden by the weight reveal are left out rather than estimated. */
    total: revealed.reduce((sum, beat) => sum + (beat.revealedGain ?? 0), 0),
    waiting: storm.preShatterSnapshots.filter(snapshot => !lost.includes(snapshot)),
    shattered: shattered.size,
    /** A plant took its fifth strike and lived. */
    jackpot: revealed.some(beat => beat.outcome === 'accepted' && beat.depth === WEATHER.maxStrikes),
    salvage: storm.settlements.filter(item => lost.some(snapshot => snapshot.plantId === item.plantId))
      .reduce((sum, item) => sum + item.netSuncoins, 0),
    /** Ordered bed cells for the one continuous ricocheting bolt. */
    circuit: weatherCircuit(shown),
    chain,
    overcharged: chain >= overchargeThreshold,
  };
}

export type CascadeFrame = ReturnType<typeof cascadeFrame>;

/** The garden has already dropped shattered plants. Keep each one on its bed until its turn to break. */
export function withWaitingPlants(occupants: readonly ConservatoryOccupant[], waiting: CascadeFrame['waiting'], columns: number) {
  if (!waiting.length) return occupants;
  const taken = new Set(occupants.flatMap(({ cellId, footprint }) =>
    footprint === 2 ? [cellId, cellId + 1, cellId + columns, cellId + columns + 1] : [cellId]));
  const ids = new Set(occupants.map(occupant => occupant.id));
  return [...occupants, ...waiting.flatMap((snapshot): ConservatoryOccupant[] =>
    ids.has(snapshot.plantId) || snapshot.cells.some(cell => taken.has(cell)) ? [] : [{
      id: snapshot.plantId, cellId: Math.min(...snapshot.cells), speciesId: snapshot.artId, rarity: 'common',
      strikes: snapshot.strikes, reactions: reactionsFromStrikes(snapshot.strikes), footprint: snapshot.cells.length === 4 ? 2 : 1,
      ...(snapshot.gene ? { gene: snapshot.gene, ...(snapshot.genePattern === undefined ? {} : { genePattern: snapshot.genePattern }) } : {}),
    }])];
}
