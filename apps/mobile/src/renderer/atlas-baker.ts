import { SlotAllocator, SnapshotQueue, type AtlasSlot, type DisposableImage } from '@bloomshock/art-pipeline';
import type { SpriteSource } from './scene';
import { SnapshotBusyError } from './snapshot-admission';

type Copy<T> = { readonly slot: AtlasSlot; readonly image: T };
export interface AtlasBackend<T extends DisposableImage> {
  bake(source: SpriteSource): Promise<T>;
  copy(previous: T | null, changes: readonly Copy<T>[]): Promise<T>;
  publish(image: T | null, slots: Pick<SlotAllocator, 'get'>): void;
  onError?(error: unknown): void;
}

/** Serializes slot writes and keeps the last complete atlas visible until a new one commits. */
export class AtlasBaker<T extends DisposableImage> {
  private slots = new SlotAllocator();
  private jobs = new SnapshotQueue<T>(this.slots);
  private sources = new Map<string, SpriteSource>();
  private image: T | null = null;
  private active = true;
  private busy = false;
  private revision = 0;

  constructor(private readonly backend: AtlasBackend<T>) {}

  update(sources: readonly SpriteSource[]): void {
    this.revision++;
    const next = new Map(sources.map(source => [source.id, source]));
    for (const id of this.sources.keys()) {
      if (next.has(id)) continue;
      this.jobs.cancel(id);
      this.slots.release(id);
    }
    for (const source of sources) this.slots.allocate(source.id, source.key);
    this.sources = next;
    void this.process();
  }

  suspend(): void {
    if (!this.active) return;
    this.revision++;
    this.active = false;
    this.jobs.flush();
    this.image = null;
    this.slots = new SlotAllocator();
    this.jobs = new SnapshotQueue(this.slots);
    this.backend.publish(null, this.slots);
  }

  resume(): void {
    if (this.active) return;
    this.active = true;
    this.update([...this.sources.values()]);
  }

  private async process(): Promise<void> {
    if (this.busy || !this.active) return;
    this.busy = true;
    const generation = this.revision;
    const slots = this.slots;
    const copies: (Copy<T> & { readonly revision: number })[] = [];
    try {
      for (const source of this.sources.values()) {
        if (generation !== this.revision) return;
        const slot = slots.get(source.id);
        if (!slot?.dirty) continue;
        const revision = slot.revision;
        const image = await this.jobs.enqueue(slot, () => this.backend.bake(source));
        if (image) copies.push({ slot, revision, image });
      }
      if (generation !== this.revision) return;
      if (copies.length) {
        const next = await this.backend.copy(this.image, copies);
        if (generation !== this.revision || copies.some(({ slot, revision }) => !slots.isCurrent(slot, revision))) {
          next.dispose();
          return;
        }
        for (const { slot, revision } of copies) slots.markClean(slot, revision);
        this.image = next;
      }
      const committed = new Map<string, AtlasSlot>();
      for (const id of this.sources.keys()) {
        const slot = slots.get(id);
        if (slot?.hasBaked) committed.set(id, { ...slot });
      }
      this.backend.publish(this.image, committed);
    } catch (error) {
      if (generation === this.revision) {
        if (error instanceof SnapshotBusyError) requestAnimationFrame(() => { void this.process(); });
        else this.backend.onError?.(error);
      }
    } finally {
      for (const { image } of copies) image.dispose();
      this.busy = false;
      if (generation !== this.revision) void this.process();
    }
  }
}
