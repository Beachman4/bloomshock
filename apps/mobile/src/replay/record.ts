import type { LocalGarden } from '../game/model';
import { decodeStrikeLog, encodeStrikeLog, type ReplayStep } from './log';

/** Replays are an optional by-product of a resolved demo strike. A full log never blocks gameplay. */
export function recordStrike(garden: LocalGarden, step: ReplayStep): string | undefined {
  try {
    const prior = step.kind === 'scripted' && garden.replayLog ? decodeStrikeLog(garden.replayLog) : undefined;
    const continues = prior?.steps.every(item => item.kind === 'scripted');
    return encodeStrikeLog({
      initial: continues ? prior!.initial : garden.offline.board, account: garden.userId, species: garden.species,
      steps: continues ? [...prior!.steps, step] : [step],
    });
  } catch { return garden.replayLog; }
}
