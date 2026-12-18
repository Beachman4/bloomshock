import type { ReactionId, Rarity, StormEvent } from '@bloomshock/engine';
import type { CascadePlan } from '../conservatory/cascade';
import type { CueId } from './cues';

const weatherSounds: Readonly<Partial<Record<string, CueId>>> = {
  lightning: 'weather_thunder', rain: 'weather_wet', frost: 'weather_frost',
  blood_moon: 'weather_blood_moon', aurora: 'weather_aurora',
};

export function weatherCue(weather: string | undefined): CueId | undefined {
  return weather && Object.hasOwn(weatherSounds, weather) ? weatherSounds[weather] : undefined;
}

export function strikeCues(strikes: readonly {
  weather?: unknown; outcome?: unknown; reaction?: unknown; depth?: number;
}[]): CueId[] {
  const sounds = new Set<CueId>();
  if (strikes.some(strike => strike.weather === 'lightning')) sounds.add('storm_lightning');
  for (const strike of strikes) {
    if (strike.outcome === 'shattered') sounds.add('plant_shatter');
    if (strike.outcome === 'intercepted') sounds.add('shield_up');
    if (strike.outcome !== 'accepted') continue;
    if (strike.reaction === 'conducted') sounds.add('reaction_conducted');
    else if (strike.reaction === 'eclipse') sounds.add('reaction_eclipse');
    else if (typeof strike.reaction === 'string' && strike.reaction) sounds.add('reaction_generic');
  }
  if (strikes.some(strike => strike.outcome === 'accepted' && ((strike.depth ?? 0) >= 3 || strike.reaction === 'eclipse'))) {
    sounds.add('multiplier_pop');
  }
  return [...sounds];
}

export function stormCues(events: readonly StormEvent[]): CueId[] {
  return strikeCues(events.flatMap(event => event.kind === 'resolution' ? [{
    weather: event.candidate.plan.weather, outcome: event.result.outcome,
    reaction: event.candidate.plan.reaction.id, depth: event.candidate.plan.depth,
  }] : []));
}

const ladder = ['cascade_01', 'cascade_02', 'cascade_03', 'cascade_04', 'cascade_05', 'cascade_06', 'cascade_07', 'cascade_08',
] as const satisfies readonly CueId[];

/** `pop` counts accepted strikes in this cascade, from 1. The top note repeats on longer runs. */
export function cascadeNote(pop: number): CueId {
  return ladder[Math.min(pop, ladder.length) - 1]!;
}

function reactionCue(reaction: ReactionId): CueId {
  return reaction === 'conducted' ? 'reaction_conducted' : reaction === 'eclipse' ? 'reaction_eclipse' : 'reaction_generic';
}

export interface CascadeEffect {
  readonly atMs: number;
  readonly cues: readonly CueId[];
  /** Cut everything still ringing. The outcome lands on silence. */
  readonly hush: boolean;
  readonly pop?: number;
  readonly shatter: boolean;
  readonly heartbeat: boolean;
}

/** One entry per moment, so plants that resolve together share one note instead of stacking voices. */
export function cascadeEffects({ steps, heartbeat }: CascadePlan): CascadeEffect[] {
  const effects = new Map<number, { cues: Set<CueId>; hush: boolean; pop?: number; shatter: boolean; heartbeat: boolean }>();
  const at = (atMs: number) => {
    let effect = effects.get(atMs);
    if (!effect) effects.set(atMs, effect = { cues: new Set(), hush: false, shatter: false, heartbeat: false });
    return effect;
  };
  let pops = 0;
  if (heartbeat) at(heartbeat.startMs).heartbeat = true;
  for (const { beat, startMs, revealMs } of steps) {
    if (revealMs > startMs) at(startMs).hush = true;
    const effect = at(revealMs);
    if (beat.kind === 'bolt' || (beat.kind === 'strike' && beat.weather === 'lightning')) effect.cues.add('storm_lightning');
    else if (beat.kind === 'fern') effect.cues.add('weather_wet');
    else if (beat.kind === 'reaction' && beat.reaction) effect.cues.add(reactionCue(beat.reaction));
    else if (beat.kind === 'resolution' && beat.phase === 7) {
      if (beat.outcome === 'accepted') effect.pop = ++pops;
      else if (beat.outcome === 'intercepted') effect.cues.add('shield_up');
      else {
        effect.cues.add('plant_shatter');
        effect.shatter = true;
      }
    }
  }
  return [...effects].sort(([a], [b]) => a - b).map(([atMs, { cues, pop, ...effect }]) => ({
    atMs, ...effect, ...(pop === undefined ? {} : { pop }),
    cues: effect.hush ? [] : pop === undefined ? [...cues] : [...cues, cascadeNote(pop)],
  }));
}

export function raidCutCues(revealed: string | undefined): CueId[] {
  return revealed === 'trap' ? ['raid_vine_snip', 'raid_trap_alarm'] : ['raid_vine_snip'];
}

export function hatchCue(rarities: readonly Rarity[]): CueId | undefined {
  if (rarities.includes('prismatic')) return 'hatch_prismatic';
  if (rarities.includes('mythic')) return 'hatch_mythic';
  return rarities.length ? 'hatch_fanfare' : undefined;
}

export function harvestCues(rarity: Rarity | undefined, preserve = false): CueId[] {
  const base: CueId = preserve ? 'cloche_place' : 'harvest_coins';
  if (rarity === 'prismatic') return [base, 'harvest_prismatic'];
  if (rarity === 'mythic') return [base, 'harvest_mythic'];
  return [base];
}
