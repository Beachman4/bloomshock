export const ATLAS_SIZE = 2048;
export const SLOT_SIZE = 512;
const SLOTS_PER_ROW = ATLAS_SIZE / SLOT_SIZE;
export const SLOT_COUNT = SLOTS_PER_ROW ** 2;
export const ATLAS_BYTES = ATLAS_SIZE ** 2 * 4;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const SLOT_RECTS: readonly Rect[] = Array.from({ length: SLOT_COUNT }, (_, index) => Object.freeze({
  x: (index % SLOTS_PER_ROW) * SLOT_SIZE,
  y: Math.floor(index / SLOTS_PER_ROW) * SLOT_SIZE,
  width: SLOT_SIZE,
  height: SLOT_SIZE,
}));

export interface AtlasSlot {
  readonly occupantId: string;
  readonly index: number;
  readonly rect: Rect;
  readonly contentKey: string;
  readonly revision: number;
  readonly dirty: boolean;
  /** True once the current occupant has pixels in this slot. */
  readonly hasBaked: boolean;
}

type MutableAtlasSlot = { -readonly [K in keyof AtlasSlot]: AtlasSlot[K] };

export class SlotAllocator {
  private readonly occupants = new Map<string, MutableAtlasSlot>();
  private readonly slots: (MutableAtlasSlot | undefined)[] = Array(SLOT_COUNT).fill(undefined);

  allocate(occupantId: string, contentKey: string): AtlasSlot | undefined {
    const current = this.occupants.get(occupantId);
    if (current !== undefined) {
      if (current.contentKey !== contentKey) {
        current.contentKey = contentKey;
        current.revision++;
        current.dirty = true;
      }
      return current;
    }
    const index = this.slots.indexOf(undefined);
    if (index === -1) return undefined;
    const slot = {
      occupantId, index, rect: SLOT_RECTS[index]!, contentKey, revision: 0, dirty: true, hasBaked: false,
    };
    this.slots[index] = slot;
    this.occupants.set(occupantId, slot);
    return slot;
  }

  get(occupantId: string): AtlasSlot | undefined {
    return this.occupants.get(occupantId);
  }

  release(occupantId: string): boolean {
    const slot = this.occupants.get(occupantId);
    if (slot === undefined) return false;
    this.slots[slot.index] = undefined;
    this.occupants.delete(occupantId);
    return true;
  }

  isCurrent(slot: AtlasSlot, revision: number): boolean {
    return this.occupants.get(slot.occupantId) === slot && slot.revision === revision;
  }

  /** Call after validating the revision, clearing the slot rect and copying in the snapshot. */
  markClean(slot: AtlasSlot, revision: number): boolean {
    const current = this.occupants.get(slot.occupantId);
    if (current !== slot || current.revision !== revision) return false;
    current.dirty = false;
    current.hasBaked = true;
    return true;
  }
}

export type GpuTier = 1 | 2 | 3;

const MIB = 1024 ** 2;
export const GPU_TIER_CONFIGS = {
  1: { targetFps: 60, lruBytes: 64 * MIB, glowScale: 1, glowMode: 'live', refraction: true, maxRuntimeEffects: 2, compositeWeatherPasses: 1 },
  2: { targetFps: 60, lruBytes: 32 * MIB, glowScale: 0.5, glowMode: 'live', refraction: true, maxRuntimeEffects: 2, compositeWeatherPasses: 1 },
  3: { targetFps: 30, lruBytes: 16 * MIB, glowScale: 0, glowMode: 'baked', refraction: false, maxRuntimeEffects: 0, compositeWeatherPasses: 1 },
} as const;

export function selectGpuTier(ramGb: number, p95FrameMs: number): GpuTier {
  if (!Number.isFinite(ramGb) || ramGb <= 0) throw new RangeError('RAM must be positive and finite');
  if (!Number.isFinite(p95FrameMs) || p95FrameMs < 0) throw new RangeError('p95 frame time must be nonnegative and finite');
  if (ramGb < 4) return 3;
  if (p95FrameMs <= 8.33) return 1;
  return p95FrameMs <= 16.67 ? 2 : 3;
}

export interface DisposableImage {
  dispose(): void;
}

interface ImageEntry<T> {
  readonly image: T;
  readonly bytes: number;
}

export class ImageLruCache<T extends DisposableImage> {
  private readonly entries = new Map<string, ImageEntry<T>>();
  private readonly keysByImage = new Map<T, string>();
  private readonly disposed = new WeakSet<T>();
  private byteCount = 0;

  constructor(readonly byteBudget: number) {
    if (!Number.isSafeInteger(byteBudget) || byteBudget < 0) {
      throw new RangeError('Image cache budget must be a nonnegative safe integer');
    }
  }

  get bytes(): number {
    return this.byteCount;
  }

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.image;
  }

  /** Valid input transfers ownership, including oversized images that are disposed and return false.
   * An oversized replacement leaves the existing entry in place. Read images are borrowed. */
  set(key: string, image: T, bytes: number): boolean {
    if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new RangeError('Image bytes must be a positive safe integer');
    if (this.disposed.has(image)) throw new Error('Image has already been disposed by this cache');
    const existingKey = this.keysByImage.get(image);
    if (existingKey !== undefined) {
      if (existingKey !== key) throw new Error('Image is already owned under a different key');
      if (this.entries.get(key)!.bytes !== bytes) throw new Error('Cached image byte size cannot change');
      this.get(key);
      return true;
    }
    if (bytes > this.byteBudget) {
      this.disposeImages([image]);
      return false;
    }

    const retired: T[] = [];
    const previous = this.remove(key);
    if (previous !== undefined) retired.push(previous.image);
    while (this.byteCount > this.byteBudget - bytes) {
      const oldest = this.entries.keys().next().value!;
      retired.push(this.remove(oldest)!.image);
    }
    this.entries.set(key, { image, bytes });
    this.keysByImage.set(image, key);
    this.byteCount += bytes;
    this.disposeImages(retired);
    return true;
  }

  delete(key: string): boolean {
    const entry = this.remove(key);
    if (entry === undefined) return false;
    this.disposeImages([entry.image]);
    return true;
  }

  clear(): void {
    const retired = Array.from(this.keysByImage.keys());
    this.entries.clear();
    this.keysByImage.clear();
    this.byteCount = 0;
    this.disposeImages(retired);
  }

  handleAppState(state: 'background' | 'inactive' | 'active'): void {
    if (state === 'background') this.clear();
  }

  private remove(key: string): ImageEntry<T> | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    this.entries.delete(key);
    this.keysByImage.delete(entry.image);
    this.byteCount -= entry.bytes;
    return entry;
  }

  private disposeImages(images: readonly T[]): void {
    for (const image of images) this.disposed.add(image);
    const failures: unknown[] = [];
    for (const image of images) {
      try {
        image.dispose();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Multiple image disposals failed');
  }
}

interface SnapshotJob<T> {
  readonly slot: AtlasSlot;
  readonly revision: number;
  readonly snapshot: () => Promise<T>;
  readonly resolve: (image: T | undefined) => void;
  readonly reject: (error: unknown) => void;
  cancelled: boolean;
}

export class SnapshotQueue<T extends DisposableImage> {
  private running: SnapshotJob<T> | undefined;
  private waiting: SnapshotJob<T> | undefined;

  constructor(private readonly atlas: SlotAllocator) {}

  /** A returned image belongs to the caller. Keep the revision to validate before blitting and marking clean. */
  enqueue(slot: AtlasSlot, makeImageSnapshotAsync: () => Promise<T>): Promise<T | undefined> | undefined {
    const revision = slot.revision;
    if (this.waiting || !slot.dirty || !this.atlas.isCurrent(slot, revision)) return undefined;
    if (this.running?.slot === slot && this.running.revision === revision && !this.running.cancelled) return undefined;

    return new Promise<T | undefined>((resolve, reject) => {
      this.waiting = { slot, revision, snapshot: makeImageSnapshotAsync, resolve, reject, cancelled: false };
      this.startNext();
    });
  }

  cancel(occupantId: string): boolean {
    let cancelled = false;
    if (this.running?.slot.occupantId === occupantId && !this.running.cancelled) {
      this.cancelJob(this.running);
      cancelled = true;
    }
    if (this.waiting?.slot.occupantId === occupantId) {
      this.cancelJob(this.waiting);
      this.waiting = undefined;
      cancelled = true;
    }
    return cancelled;
  }

  flush(): void {
    if (this.running && !this.running.cancelled) this.cancelJob(this.running);
    if (this.waiting) {
      this.cancelJob(this.waiting);
      this.waiting = undefined;
    }
  }

  private cancelJob(job: SnapshotJob<T>): void {
    job.cancelled = true;
    job.resolve(undefined);
  }

  private startNext(): void {
    if (this.running || !this.waiting) return;
    const job = this.waiting;
    this.waiting = undefined;
    this.running = job;
    void this.run(job);
  }

  private async run(job: SnapshotJob<T>): Promise<void> {
    try {
      if (!this.atlas.isCurrent(job.slot, job.revision)) {
        job.resolve(undefined);
        return;
      }
      const image = await job.snapshot();
      if (job.cancelled || !this.atlas.isCurrent(job.slot, job.revision)) {
        image.dispose();
        job.resolve(undefined);
      } else {
        job.resolve(image);
      }
    } catch (error) {
      if (!job.cancelled) job.reject(error);
    } finally {
      this.running = undefined;
      this.startNext();
    }
  }
}
