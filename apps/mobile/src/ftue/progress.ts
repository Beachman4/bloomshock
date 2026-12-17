import type { FtueStep } from '../game/model';

export const tutorialStepCount = 7;

const progress = {
  plant: 1, first_storm: 2, lightning: 2, blood_moon: 3,
  siren: 4, aurora: 4, what_if: 4, harvest: 4, north_wing: 4,
  raid_ready: 5, raid: 5, consignment: 6, welcome_plant: 6, push: 7, complete: 7,
} as const satisfies Record<FtueStep, number>;

export function tutorialProgress(step: FtueStep) {
  return progress[step];
}
