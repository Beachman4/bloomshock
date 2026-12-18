import { canonicalArtIdV1, isFlora, isGenePattern, isGeneVariant, plantAppraisal, type GardenStormPayload, type GenePattern,
  type GeneVariant, type Plant, type ReactionClass, type ReactionId, type SpeciesArtId, type StrikeWeather, type Weather } from '@bloomshock/engine';
import { containsProfanity } from '../moderation/filter.js';
import { decodeStrikeLog, replayStrikeLog } from './replay-log.js';

export const replayFps = 30;
export const appraisalTransitionFrames = 15;

type Resolution = { reaction: ReactionId | null; reactionClass?: ReactionClass;
  outcome: 'accepted' | 'intercepted' | 'shattered' };

export type ReplayTimeline = {
  cues: readonly { frame: number; weather: Weather }[];
  states: readonly { appraisal?: number; weightGrams?: number; revealedGain?: number; stacks: number;
    reactions: readonly ReactionId[]; shattered: boolean; latest?: Resolution }[];
  artId: SpeciesArtId;
  /** Gene pigment for the featured specimen (Half-Moon or Ghost), rendered identically to mobile and web. */
  gene?: GeneVariant;
  genePattern?: GenePattern;
  speciesName: string;
  durationMs: number;
  frames: number;
  kind: 'shatter' | 'harvest';
  eventLog: { speciesId: string; speciesName: string; appraisal?: number; weightGrams?: number;
    strikes: StrikeWeather[]; reactions: ReactionId[]; source?: 'garden_storm'; gene?: GeneVariant; genePattern?: GenePattern };
};

function geneFields(source: { gene?: unknown; genePattern?: unknown } | undefined) {
  if (!source || !isGeneVariant(source.gene)) return {};
  const pattern = source.gene === 'half_moon' ? (isGenePattern(source.genePattern) ? source.genePattern : 0) : undefined;
  return { gene: source.gene, ...(pattern === undefined ? {} : { genePattern: pattern }) };
}

function displayName(speciesId: string) {
  return speciesId.replaceAll('_', ' ').replace(/\b[a-z]/g, letter => letter.toUpperCase());
}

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
  const speciesName = displayName(speciesId);

  const artId = canonicalArtIdV1(speciesId, initial?.rarity ?? 'common');
  type Resolution = { reaction: ReactionId | null; reactionClass: ReactionClass; shatterProbability: number;
    outcome: 'accepted' | 'intercepted' | 'shattered' };
  const snapshot = (plant: Plant | undefined, reactions: readonly ReactionId[], shattered = false, latest?: Resolution) => ({
    appraisal: plant && !shattered ? plantAppraisal(plant) : 0,
    weightGrams: plant?.weightGrams ?? 0,
    stacks: plant?.strikes.length ?? 0, reactions, shattered, ...(latest ? { latest } : {}),
  });
  const states = [snapshot(initial, [])];
  let plant = initial;
  const reactions: ReactionId[] = [];
  let shattered = false;
  for (const cue of cues) {
    let latest: Resolution | undefined;
    for (const event of cue.result.events) {
      if (event.kind !== 'resolution' || event.candidate.plant.id !== featured) continue;
      const reaction = event.candidate.plan.reaction.id;
      if (reaction) reactions.push(reaction);
      latest = { reaction, reactionClass: event.candidate.plan.reaction.class,
        shatterProbability: event.candidate.plan.shatterProbability, outcome: event.result.outcome };
      plant = event.result.plant;
      shattered = event.result.outcome === 'shattered';
    }
    states.push(snapshot(plant, [...reactions], shattered, latest));
  }
  const final = states.at(-1)!;
  const genes = geneFields(initial);
  return { cues, states, artId, speciesName, durationMs, frames: durationMs * replayFps / 1000, ...genes,
    kind: final.shattered ? 'shatter' as const : 'harvest' as const,
    eventLog: { speciesId, speciesName, appraisal: final.appraisal, weightGrams: final.weightGrams,
      strikes: cues.map(cue => cue.weather).filter(weather => weather !== 'clear'), reactions: [...final.reactions], ...genes },
  };
}

export function encodeGardenReplay(replay: GardenStormPayload) {
  return JSON.stringify({ gardenStorm: replay });
}

/** Online exports use recorded outcomes and only values already revealed by the server. */
export function exportReplayTimeline(encoded: string): ReplayTimeline {
  // Public strike logs must be V1 arrays. Only the authenticated stormId path queues an object.
  if (!encoded.startsWith('{')) return replayTimeline(encoded);
  const { gardenStorm: storm } = JSON.parse(encoded) as { gardenStorm: GardenStormPayload };
  const resolutions = storm.beats.filter(beat => beat.kind === 'resolution').sort((a, b) =>
    Number(b.outcome === 'shattered') - Number(a.outcome === 'shattered') ||
    (b.revealedGain ?? 0) - (a.revealedGain ?? 0) || b.depth - a.depth);
  const impact = resolutions[0];
  if (!impact) throw new Error('Garden replay has no strike resolution.');
  const snapshots = storm.preStormSnapshots ?? storm.preShatterSnapshots;
  const specimen = snapshots.find(snapshot => snapshot.cells.includes(impact.cell));
  const artId = specimen?.artId ?? 'brinewick';
  const speciesName = specimen ? displayName(artId) : 'Specimen';
  const shattered = impact.outcome === 'shattered';
  const stacks = specimen?.strikes.length ?? Math.max(0, impact.depth - 1);
  const reactions = impact.reaction ? [impact.reaction] : [];
  const durationMs = 6000;
  const cue = { frame: Math.round(720 * replayFps / 1000), weather: impact.weather };
  const genes = geneFields(specimen);
  return {
    cues: [cue], artId, speciesName, durationMs, frames: durationMs * replayFps / 1000, ...genes,
    states: [
      { stacks, reactions: [], shattered: false },
      { stacks: stacks + Number(impact.outcome === 'accepted'), reactions, shattered, latest: impact,
        ...(impact.revealedGain === undefined ? {} : { revealedGain: impact.revealedGain }) },
    ],
    kind: shattered ? 'shatter' : 'harvest',
    eventLog: { speciesId: specimen?.artId ?? 'specimen', speciesName, strikes: [impact.weather], reactions, source: 'garden_storm',
      ...genes },
  };
}
