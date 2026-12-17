import { describe, expect, it } from 'vitest';
import { memoryStorage } from '../src/platform/storage';
import { advanceGardenTour, cancelQueuedGardenTour, gardenTourStops, queueGardenTour, readGardenTour, showGardenTour } from '../src/tour/tour';

describe('post-tutorial garden tour', () => {
  it('does not show to existing players without a pending marker', () => {
    const storage = memoryStorage();
    expect(showGardenTour(readGardenTour(storage), true)).toBe(false);
    expect(advanceGardenTour(storage, 'next')).toBeUndefined();
  });

  it('waits for Garden and resumes at the next stored stop after interruption', () => {
    const storage = memoryStorage();
    expect(queueGardenTour(storage)).toBe(true);
    expect(showGardenTour(readGardenTour(storage), false)).toBe(false);
    expect(showGardenTour(readGardenTour(storage), true)).toBe(true);
    expect(gardenTourStops.map(stop => stop.tab)).toEqual(['shop', 'daily-storm', 'hatchery']);
    expect(advanceGardenTour(storage, 'next')).toBe(1);
    expect(queueGardenTour(storage)).toBe(false);
    expect(readGardenTour(storage)).toBe(1);
    expect(advanceGardenTour(storage, 'next')).toBe(2);
    expect(advanceGardenTour(storage, 'next')).toBe('done');
    expect(showGardenTour(readGardenTour(storage), true)).toBe(false);
  });

  it('persists Skip and allows a failed tutorial completion to be retried', () => {
    const storage = memoryStorage();
    queueGardenTour(storage);
    cancelQueuedGardenTour(storage);
    expect(readGardenTour(storage)).toBeUndefined();
    queueGardenTour(storage);
    expect(advanceGardenTour(storage, 'skip')).toBe('done');
    expect(queueGardenTour(storage)).toBe(false);
  });
});
