import { describe, expect, it, vi } from 'vitest';
import {
  ATLAS_BYTES, ATLAS_SIZE, SLOT_COUNT, SLOT_SIZE, GPU_TIER_CONFIGS,
  ImageLruCache, selectGpuTier, SlotAllocator, SnapshotQueue,
} from '../src/atlas.js';

function image() {
  return { dispose: vi.fn() };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

describe('dynamic atlas', () => {
  it('uses all 16 fixed slots and reuses the lowest free slot', () => {
    expect([ATLAS_SIZE, ATLAS_BYTES, SLOT_SIZE, SLOT_COUNT]).toEqual([2048, 16777216, 512, 16]);
    const atlas = new SlotAllocator();
    const first = atlas.allocate('titan', 'original');
    expect(atlas.allocate('titan', 'original')).toBe(first);
    for (let index = 1; index < SLOT_COUNT; index++) {
      expect(atlas.allocate(`bed-${index}`, 'original')?.index).toBe(index);
    }
    expect(atlas.get('bed-15')?.rect).toEqual({ x: 1536, y: 1536, width: 512, height: 512 });
    expect(atlas.allocate('extra', 'original')).toBeUndefined();
    atlas.release('bed-9');
    atlas.release('bed-3');
    expect(atlas.allocate('extra', 'original')?.index).toBe(3);
  });

  it('tracks dirty content and rejects completions for old content or released slots', () => {
    const atlas = new SlotAllocator();
    const slot = atlas.allocate('bed', 'leaves')!;
    const leavesRevision = slot.revision;
    expect(slot.dirty).toBe(true);
    expect(atlas.markClean(slot, leavesRevision)).toBe(true);
    expect(atlas.allocate('bed', 'leaves')?.dirty).toBe(false);
    expect(atlas.allocate('bed', 'bloom')?.dirty).toBe(true);
    expect(atlas.markClean(slot, leavesRevision)).toBe(false);
    expect(atlas.markClean(slot, slot.revision)).toBe(true);
    atlas.release('bed');
    expect(atlas.allocate('bed', 'bloom')).not.toBe(slot);
    expect(atlas.markClean(slot, slot.revision)).toBe(false);
  });
});

describe('GPU tiers', () => {
  it('honors the RAM cutoff, inclusive p95 boundaries and resource budgets', () => {
    const mib = 1024 ** 2;
    expect(Object.values(GPU_TIER_CONFIGS)).toEqual([
      { targetFps: 60, lruBytes: 64 * mib, glowScale: 1, glowMode: 'live', refraction: true, maxRuntimeEffects: 2, compositeWeatherPasses: 1 },
      { targetFps: 60, lruBytes: 32 * mib, glowScale: 0.5, glowMode: 'live', refraction: true, maxRuntimeEffects: 2, compositeWeatherPasses: 1 },
      { targetFps: 30, lruBytes: 16 * mib, glowScale: 0, glowMode: 'baked', refraction: false, maxRuntimeEffects: 0, compositeWeatherPasses: 1 },
    ]);
    expect(selectGpuTier(3.99, 1)).toBe(3);
    expect(selectGpuTier(4, 8.33)).toBe(1);
    expect(selectGpuTier(4, 8.331)).toBe(2);
    expect(selectGpuTier(4, 16.67)).toBe(2);
    expect(selectGpuTier(4, 16.671)).toBe(3);
    expect(() => selectGpuTier(4, Number.NaN)).toThrow();
    expect(() => selectGpuTier(4, -1)).toThrow();
    expect(() => selectGpuTier(Infinity, 8)).toThrow();
    expect(() => selectGpuTier(0, 8)).toThrow();
  });
});

describe('image LRU', () => {
  it('updates recency, handles replacement and deletes or clears each image once', () => {
    const cache = new ImageLruCache<ReturnType<typeof image>>(8);
    const first = image();
    const second = image();
    const third = image();
    const replacement = image();
    cache.set('first', first, 4);
    cache.set('second', second, 4);
    expect(cache.get('first')).toBe(first);
    cache.set('first', first, 4);
    expect(first.dispose).not.toHaveBeenCalled();
    cache.set('third', third, 4);
    expect(second.dispose).toHaveBeenCalledTimes(1);
    cache.set('first', replacement, 4);
    expect(first.dispose).toHaveBeenCalledTimes(1);
    expect(cache.delete('first')).toBe(true);
    expect(cache.delete('first')).toBe(false);
    expect(replacement.dispose).toHaveBeenCalledTimes(1);
    cache.handleAppState('inactive');
    expect(cache.get('third')).toBe(third);
    cache.handleAppState('background');
    cache.handleAppState('active');
    cache.clear();
    expect(third.dispose).toHaveBeenCalledTimes(1);
    expect(cache.bytes).toBe(0);
  });

  it('disposes oversized input, rejects aliasing and keeps state consistent if disposal throws', () => {
    const cache = new ImageLruCache<ReturnType<typeof image>>(8);
    const first = image();
    const second = image();
    const oversized = image();
    first.dispose.mockImplementation(() => { throw new Error('dispose failed'); });
    cache.set('first', first, 4);
    cache.set('second', second, 4);
    expect(() => cache.set('alias', first, 4)).toThrow();
    expect(cache.set('first', oversized, 9)).toBe(false);
    expect(oversized.dispose).toHaveBeenCalledTimes(1);
    expect(cache.get('first')).toBe(first);
    expect(() => cache.clear()).toThrow(/dispose failed/);
    expect(cache.bytes).toBe(0);
    expect(cache.get('first')).toBeUndefined();
    expect(second.dispose).toHaveBeenCalledTimes(1);
    expect(() => cache.set('first', first, 4)).toThrow();
    expect(first.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('async snapshot queue', () => {
  it('runs one job at a time, admits two, and leaves the refused slot dirty', async () => {
    const atlas = new SlotAllocator();
    const queue = new SnapshotQueue<ReturnType<typeof image>>(atlas);
    const first = atlas.allocate('first', 'a')!;
    const second = atlas.allocate('second', 'b')!;
    const third = atlas.allocate('third', 'c')!;
    const pending = deferred<ReturnType<typeof image>>();
    const secondImage = image();
    const secondJob = vi.fn(async () => secondImage);
    const result = queue.enqueue(first, () => pending.promise);
    const secondResult = queue.enqueue(second, secondJob);
    expect(queue.enqueue(third, secondJob)).toBeUndefined();
    expect(queue.enqueue(first, secondJob)).toBeUndefined();
    expect(third.dirty).toBe(true);
    expect(secondJob).not.toHaveBeenCalled();
    const firstImage = image();
    pending.resolve(firstImage);
    await expect(result).resolves.toBe(firstImage);
    await expect(secondResult).resolves.toBe(secondImage);
    expect(firstImage.dispose).not.toHaveBeenCalled();
    expect(first.dirty).toBe(true);
  });

  it('retains dirty slots after failed, cancelled and flushed snapshots', async () => {
    const atlas = new SlotAllocator();
    const queue = new SnapshotQueue<ReturnType<typeof image>>(atlas);
    const first = atlas.allocate('first', 'old')!;
    atlas.markClean(first, first.revision);
    atlas.allocate('first', 'a');
    const failed = queue.enqueue(first, async () => { throw new Error('snapshot failed'); });
    await expect(failed).rejects.toThrow('snapshot failed');
    expect(atlas.get('first')).toBe(first);
    expect(first.dirty).toBe(true);
    expect(first.hasBaked).toBe(true);

    const pending = deferred<ReturnType<typeof image>>();
    const active = atlas.allocate('active', 'a')!;
    const result = queue.enqueue(active, () => pending.promise);
    const waiting = atlas.allocate('waiting', 'b')!;
    const neverStarted = vi.fn(async () => image());
    const cancelled = queue.enqueue(waiting, neverStarted);
    expect(queue.cancel('active')).toBe(true);
    queue.flush();
    expect(atlas.get('active')).toBe(active);
    expect(atlas.get('waiting')).toBe(waiting);
    expect(active.dirty && waiting.dirty).toBe(true);
    await expect(result).resolves.toBeUndefined();
    await expect(cancelled).resolves.toBeUndefined();
    const late = image();
    pending.resolve(late);
    await pending.promise;
    expect(late.dispose).toHaveBeenCalledTimes(1);
    expect(neverStarted).not.toHaveBeenCalled();
    const retryImage = image();
    await expect(queue.enqueue(active, async () => retryImage)).resolves.toBe(retryImage);
  });

  it('disposes snapshots made obsolete by a content change', async () => {
    const atlas = new SlotAllocator();
    const queue = new SnapshotQueue<ReturnType<typeof image>>(atlas);
    const slot = atlas.allocate('bed', 'old')!;
    const pending = deferred<ReturnType<typeof image>>();
    const result = queue.enqueue(slot, () => pending.promise);
    atlas.allocate('bed', 'new');
    const obsolete = image();
    pending.resolve(obsolete);
    await expect(result).resolves.toBeUndefined();
    expect(obsolete.dispose).toHaveBeenCalledTimes(1);
    expect(atlas.get('bed')).toBe(slot);
    expect(slot.dirty).toBe(true);
  });
});
