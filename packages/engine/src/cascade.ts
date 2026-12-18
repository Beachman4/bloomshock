import { plantAppraisal } from './chemistry.js';
import type { SpeciesArtId } from './constants.js';
import { EngineError } from './errors.js';
import { isFlora, type StormResult } from './grid.js';
import type { CascadeBeat, GardenStormPayload } from './types.js';

type StormHeader = Pick<GardenStormPayload, 'stormId' | 'resolvedAtMs' | 'weather' | 'wind' | 'source'>;

/** Account-private projection. Never spread a candidate, result or board into the wire payload. */
export function buildGardenStormPayload(header: StormHeader, { board, events }: StormResult,
  artFor: (plantId: string) => SpeciesArtId): GardenStormPayload {
  const beats: CascadeBeat[] = [];
  const preShatterSnapshots: GardenStormPayload['preShatterSnapshots'][number][] = [];
  const settlements: GardenStormPayload['settlements'][number][] = [];
  for (const event of events) {
    if (event.kind === 'fern') {
      beats.push({ phase: 1, kind: 'fern', cell: event.cell, from: event.from });
    } else if (event.kind === 'shield') {
      beats.push({ phase: 2, kind: 'shield', cell: event.cell, from: event.from });
    } else if (event.kind === 'bolt') {
      beats.push({ phase: 3, kind: 'bolt', cell: event.cell, outcome: event.outcome,
        ...(event.redirect === undefined ? {} : { redirect: event.redirect }) });
    } else {
      const { cell, from, plant, plan } = event.candidate;
      const risk = { shatterProbability: plan.shatterProbability, reactionClass: plan.reaction.class };
      const strike = { cell, weather: plan.weather, depth: plan.depth, reaction: plan.reaction.id, ...risk,
        ...(from === undefined ? {} : { from }) };
      if (event.kind === 'resolution') {
        const { result } = event;
        const revealed = result.plant.strikes.length >= 2;
        beats.push({ ...strike, kind: 'resolution', phase: event.phase, outcome: result.outcome,
          ...(revealed && result.outcome === 'accepted'
            ? { revealedGain: plantAppraisal(result.plant) - plantAppraisal(plant) } : {}) });
        if (result.outcome === 'shattered') {
          const piece = board.pieces.find(item => isFlora(item) && item.plant.id === plant.id);
          if (!piece || !isFlora(piece)) throw new EngineError('MISSING_PLANT', 'Shatter snapshot requires the resolved board.');
          preShatterSnapshots.push({
            plantId: plant.id, cells: piece.cells, artId: artFor(plant.id), strikes: plant.strikes, ...risk,
            ...(plant.gene ? { gene: plant.gene } : {}),
            ...(plant.genePattern !== undefined ? { genePattern: plant.genePattern } : {}),
          });
          // A failed second strike has only one accepted strike. Its payout can disclose weight too.
          if (revealed) settlements.push({ plantId: plant.id, provenance: plant.provenance ?? 'ordinary',
            netSuncoins: result.defenderSuncoins });
        }
      } else if (event.kind === 'reaction') {
        beats.push({ ...strike, kind: 'reaction', phase: event.phase });
      } else {
        beats.push({ ...strike, kind: event.kind, phase: event.phase });
      }
    }
  }
  const { stormId, resolvedAtMs, weather, wind, source } = header;
  return { version: 2, stormId, resolvedAtMs, weather, wind, source, rows: board.rows, columns: board.columns,
    beats, preShatterSnapshots, settlements };
}

export type TimedBeat = { readonly beat: CascadeBeat; readonly startMs: number; readonly durationMs: number };

/** Phases 1–6 play concurrently within each phase. Only phase 7 gets one slot per plant. */
export function buildCascadeTimeline(beats: readonly CascadeBeat[], budgetMs: number): TimedBeat[] {
  if (!Number.isSafeInteger(budgetMs) || budgetMs < 0) throw new EngineError('INVALID_TIME', 'Expected a millisecond budget.');
  const groups: CascadeBeat[][] = [];
  for (let phase = 1; phase <= 6; phase++) {
    const group = beats.filter(beat => beat.phase === phase);
    if (group.length) groups.push(group);
  }
  const pops = beats.filter((beat): beat is Extract<CascadeBeat, { kind: 'resolution' }> => beat.phase === 7);
  const active = groups.length;
  const slots = active + pops.length;
  if (!slots) return [];
  const phaseMs = Math.min(220, Math.floor(budgetMs / slots));
  const leadMs = budgetMs >= active * 220 + pops.length ? 220 : phaseMs;
  const popMs = pops.length ? Math.min(220, Math.floor((budgetMs - leadMs * active) / pops.length)) : 0;
  pops.sort((a, b) => Number(a.outcome === 'shattered') - Number(b.outcome === 'shattered') ||
    (a.revealedGain ?? 0) - (b.revealedGain ?? 0));
  const timeline: TimedBeat[] = [];
  let startMs = 0;
  for (const group of groups) {
    for (const beat of group) timeline.push({ beat, startMs, durationMs: leadMs });
    startMs += leadMs;
  }
  for (const beat of pops) {
    timeline.push({ beat, startMs, durationMs: popMs });
    startMs += popMs;
  }
  return timeline;
}
