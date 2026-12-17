import { isFlora, plantAppraisal, type Plant, type ReactionId } from '@bloomshock/engine';
import { containsProfanity } from '../moderation/filter.js';
import { decodeStrikeLog, replayStrikeLog } from './replay-log.js';

export const replayFps = 30;
export const appraisalTransitionFrames = 15;

export function interpolateAppraisal(previous: number, target: number, framesSinceStrike: number) {
  const progress = Math.max(0, Math.min(1, framesSinceStrike / appraisalTransitionFrames));
  const eased = 1 - (1 - progress) ** 3;
  return Math.round(previous + (target - previous) * eased);
}

export function replayTimeline(encoded: string) {
  const log = decodeStrikeLog(encoded);
  const results = replayStrikeLog(log);
  const durationMs = log.steps.length > 3 ? 8000 : 6000;
  const interval = Math.min(1200, (durationMs - 720 - 1400) / Math.max(1, log.steps.length - 1));
  const cues = log.steps.map((step, index) => ({
    ...step, frame: Math.round((720 + index * interval) * replayFps / 1000), result: results[index]!,
  }));
  const resolutions = cues.flatMap(cue => cue.result.events.flatMap(event => event.kind === 'resolution' ? [event] : []));
  const lastShatter = cues.at(-1)?.result.events.find(event => event.kind === 'resolution' && event.result.outcome === 'shattered');
  const struck = new Set(resolutions.map(event => event.candidate.plant.id));
  const flora = results.at(-1)!.board.pieces.filter(isFlora).filter(piece => piece.plant.terminal !== 'shatter');
  const best = flora.filter(piece => struck.has(piece.plant.id)).sort((a, b) =>
    plantAppraisal(b.plant) - plantAppraisal(a.plant) || a.cells[0]! - b.cells[0]!)[0];
  const featured = lastShatter?.kind === 'resolution' ? lastShatter.candidate.plant.id
    : best?.plant.id ?? resolutions.at(-1)?.candidate.plant.id ?? flora[0]?.plant.id;
  const initial = log.initial.pieces.filter(isFlora).find(piece => piece.plant.id === featured)?.plant;
  const rawSpecies = featured ? log.species[featured] : undefined;
  const speciesId = rawSpecies && /^[a-z][a-z0-9_]{0,47}$/.test(rawSpecies) && !containsProfanity(rawSpecies)
    ? rawSpecies : 'specimen';
  const speciesName = speciesId.replaceAll('_', ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());

  const snapshot = (plant: Plant | undefined, reactions: readonly ReactionId[], shattered = false) => ({
    appraisal: plant && !shattered ? plantAppraisal(plant) : 0,
    weightGrams: plant?.weightGrams ?? 0,
    stacks: plant?.strikes.length ?? 0, reactions, shattered,
  });
  const states = [snapshot(initial, [])];
  let plant = initial;
  const reactions: ReactionId[] = [];
  let shattered = false;
  for (const cue of cues) {
    for (const event of cue.result.events) {
      if (event.kind !== 'resolution' || event.candidate.plant.id !== featured) continue;
      const reaction = event.candidate.plan.reaction.id;
      if (reaction) reactions.push(reaction);
      plant = event.result.plant;
      shattered = event.result.outcome === 'shattered';
    }
    states.push(snapshot(plant, [...reactions], shattered));
  }
  const final = states.at(-1)!;
  return { cues, states, speciesName, durationMs, frames: durationMs * replayFps / 1000,
    kind: final.shattered ? 'shatter' as const : 'harvest' as const,
    eventLog: { speciesId, speciesName, appraisal: final.appraisal, weightGrams: final.weightGrams,
      strikes: cues.map(cue => cue.weather).filter(weather => weather !== 'clear'), reactions: [...final.reactions] },
  };
}

export type ReplayTimeline = ReturnType<typeof replayTimeline>;
