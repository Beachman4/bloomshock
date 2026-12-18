import { BELL_JAR, DAILY_STORM } from '@bloomshock/engine';
import type { StringStorage } from '../platform/storage';

export const gardenTourStops = [
  { tab: 'shop', title: 'Shop', description: `Claim your Daily Free Gift, browse the Seed Market, and check Season Pass tiers here. Seed stock refreshes every ${BELL_JAR.shopMinutes} minutes.` },
  { tab: 'daily-storm', title: 'Play', description: `Compete in the ${DAILY_STORM.totalSeconds}-second Daily Storm, draft Brass Instruments in The Gauntlet, or raid rivals.` },
  { tab: 'hatchery', title: 'Hatchery', description: 'Use your Welcome Hatch Ticket to hatch storm companions with Personal Conservatory perks.' },
] as const;

type TourState = 0 | 1 | 2 | 'done' | undefined;
const storageKey = 'onboarding.garden-tour.v1';

export function readGardenTour(storage: StringStorage): TourState {
  switch (storage.getString(storageKey)) {
    case 'pending': return 0;
    case 'pending:1': return 1;
    case 'pending:2': return 2;
    case 'done': return 'done';
  }
}

export function queueGardenTour(storage: StringStorage): boolean {
  if (readGardenTour(storage) !== undefined) return false;
  storage.set(storageKey, 'pending');
  return true;
}

export function cancelQueuedGardenTour(storage: StringStorage) {
  if (readGardenTour(storage) === 0) storage.delete(storageKey);
}

export function showGardenTour(state: TourState, onGarden: boolean): state is 0 | 1 | 2 {
  return onGarden && typeof state === 'number';
}

export function advanceGardenTour(storage: StringStorage, action: 'next' | 'skip'): TourState {
  const current = readGardenTour(storage);
  if (typeof current !== 'number') return current;
  if (action === 'skip' || current === gardenTourStops.length - 1) storage.set(storageKey, 'done');
  else storage.set(storageKey, `pending:${current + 1}`);
  return readGardenTour(storage);
}
