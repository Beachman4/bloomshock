import { REACTIONS, unleashJar, type Board, type PlantProvenance, type ReactionId, type StormOptions, type StrikeWeather, type Wind } from '@bloomshock/engine';
import type { CanvasPop } from '../renderer/types';
import { displayName } from '../renderer/species';
import { actualShatterPercent, needsHeartbeat } from './risk';

export interface JarOdds {
  readonly cell: number;
  /** The real chance of losing the plant, so 0 behind a Glass Shell. */
  readonly shatterPercent: number;
  /** The same roll when a Glass Shell would take the hit instead. */
  readonly shellPercent: number;
  readonly reactionId?: ReactionId | null;
  readonly reactionClass?: 'good' | 'neutral' | 'bad';
  readonly possibleRecipe?: boolean;
  /** A Ghost plant: its +10 shatter points are already inside `shatterPercent`. */
  readonly fragile?: boolean;
}

/**
 * Every plant a jar would strike, with its odds. Targets and arcs are fixed before any plant rolls,
 * so one pass that shatters nothing gives the exact numbers.
 */
export function jarOdds(board: Board, weather: StrikeWeather, wind: Wind, nowMs: number,
  provenance: PlantProvenance = 'ordinary', openGardenArt?: StormOptions['openGardenArt']): readonly JarOdds[] {
  const { events } = unleashJar(board, { weather, wind }, {
    nowMs, provenance, ...(openGardenArt ? { openGardenArt } : {}), decideShatter: () => false,
    // An Overload weight draw cannot affect targets, which are already fixed.
    weightRandom: () => () => 0,
  });
  return events.flatMap(event => {
    if (event.kind !== 'resolution') return [];
    const { cell, plant, plan } = event.candidate;
    const roll = Math.round(plan.shatterProbability * 100);
    return [{
      cell,
      shatterPercent: actualShatterPercent(roll, plant.glassShell),
      shellPercent: plant.glassShell ? roll : 0,
      reactionId: plan.reaction.id,
      reactionClass: plan.reaction.class,
      possibleRecipe: provenance === 'ordinary' && plan.reaction.class === 'good' && plant.strikes.length >= 2,
      ...(plant.gene === 'ghost' ? { fragile: true } : {}),
    }];
  });
}

export function oddsPops(odds: readonly JarOdds[]): readonly CanvasPop[] {
  return odds.map(({ cell, shatterPercent, shellPercent }) => ({
    id: `odds:${cell}:${shatterPercent}:${shellPercent}`, cell,
    text: shellPercent ? 'Shelled' : shatterPercent ? `${shatterPercent}% shatter` : 'Safe',
    tone: shellPercent ? 'teal' : needsHeartbeat(shatterPercent) ? 'crimson' : 'gold',
  }));
}

export function richOddsPops(odds: readonly JarOdds[]): readonly CanvasPop[] {
  return odds.map(({ cell, shatterPercent, shellPercent, reactionId, reactionClass, possibleRecipe, fragile }) => {
    const mult = reactionId && reactionId in REACTIONS && 'multiplier' in REACTIONS[reactionId]
      ? ` ×${(REACTIONS[reactionId] as { multiplier: number }).multiplier}` : '';
    const reactionText = reactionId ? `${displayName(reactionId).toUpperCase()}${mult}` : undefined;
    const text = possibleRecipe
      ? `✨ NEW #0001!`
      : shellPercent ? `🛡 SHELLED${reactionText ? ' · ' + reactionText : ''}`
      : shatterPercent > 0 ? `⚠ ${shatterPercent}%${fragile ? ' GHOST' : ''}${reactionText ? ' · ' + reactionText : ' SHATTER'}`
      : reactionText ?? 'SAFE';
    const tone = possibleRecipe ? 'gold'
      : shellPercent ? 'teal'
      : needsHeartbeat(shatterPercent) || reactionClass === 'bad' ? 'crimson'
      : 'gold';
    return { id: `rich-odds:${cell}:${shatterPercent}:${reactionId ?? 'none'}`, cell, text, tone };
  });
}

/** One line for the rack, and the whole story for a screen reader. */
export function oddsSummary(odds: readonly JarOdds[], bedName: (cell: number) => string): string {
  if (!odds.length) return 'This jar won’t strike anything right now.';
  return odds.map(({ cell, shatterPercent, shellPercent, fragile }) =>
    `${bedName(cell)} ${shellPercent ? 'shelled' : `${shatterPercent}%${fragile ? ' (Ghost +10)' : ''}`}`).join(' · ');
}
