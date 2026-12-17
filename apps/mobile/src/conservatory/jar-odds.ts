import { unleashJar, type Board, type PlantProvenance, type StormOptions, type StrikeWeather, type Wind } from '@bloomshock/engine';
import type { CanvasPop } from '../renderer/types';
import { actualShatterPercent, needsHeartbeat } from './risk';

export interface JarOdds {
  readonly cell: number;
  /** The real chance of losing the plant, so 0 behind a Glass Shell. */
  readonly shatterPercent: number;
  /** The same roll when a Glass Shell would take the hit instead. */
  readonly shellPercent: number;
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
    return [{ cell, shatterPercent: actualShatterPercent(roll, plant.glassShell), shellPercent: plant.glassShell ? roll : 0 }];
  });
}

export function oddsPops(odds: readonly JarOdds[]): readonly CanvasPop[] {
  return odds.map(({ cell, shatterPercent, shellPercent }) => ({
    id: `odds:${cell}:${shatterPercent}:${shellPercent}`, cell,
    text: shellPercent ? 'Shelled' : shatterPercent ? `${shatterPercent}% shatter` : 'Safe',
    tone: shellPercent ? 'teal' : needsHeartbeat(shatterPercent) ? 'crimson' : 'gold',
  }));
}

/** One line for the rack, and the whole story for a screen reader. */
export function oddsSummary(odds: readonly JarOdds[], bedName: (cell: number) => string): string {
  if (!odds.length) return 'This jar won’t strike anything right now.';
  return odds.map(({ cell, shatterPercent, shellPercent }) => `${bedName(cell)} ${shellPercent ? 'shelled' : `${shatterPercent}%`}`).join(' · ');
}
