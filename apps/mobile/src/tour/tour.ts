import { DAILY_STORM } from '@bloomshock/engine';
import type { StringStorage } from '../platform/storage';

export const gardenTourStops = [
  { tab: 'shop', title: 'Seed Shop', description: 'Restock seeds between storms' },
  { tab: 'daily-storm', title: 'Daily Storm', description: `Compete on today's seeded ${DAILY_STORM.rows}×${DAILY_STORM.columns} board` },
  { tab: 'hatchery', title: 'Hatchery', description: 'Hatch rare storm companions' },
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
