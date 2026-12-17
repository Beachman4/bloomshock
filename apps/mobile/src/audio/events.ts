import type { Rarity, StormEvent } from '@bloomshock/engine';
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

export function raidCutCues(revealed: string | undefined): CueId[] {
  return revealed === 'trap' ? ['raid_vine_snip', 'raid_trap_alarm'] : ['raid_vine_snip'];
}

export function hatchCue(rarities: readonly Rarity[]): CueId | undefined {
  if (rarities.some(rarity => rarity === 'mythic' || rarity === 'prismatic')) return 'hatch_mythic';
  return rarities.length ? 'hatch_fanfare' : undefined;
}
