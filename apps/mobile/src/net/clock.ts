export class ServerClock {
  private offsets: number[] = [];
  private restoredOffset?: number;
  private saveOffset?: (value: number) => void;

  constructor(private readonly wallNow: () => number, private readonly capacity = 7) {}

  persistOffset(saved: number, save: (value: number) => void): void {
    if (!this.offsets.length && Number.isFinite(saved)) this.restoredOffset = saved;
    this.saveOffset = save;
  }

  observe(header: string | null, sentAtMs: number, receivedAtMs: number): void {
    if (header === null || !/^\d+$/.test(header) || receivedAtMs < sentAtMs) return;
    const serverMs = Number(header);
    if (!Number.isSafeInteger(serverMs)) return;
    this.offsets = [...this.offsets, serverMs - (sentAtMs + (receivedAtMs - sentAtMs) / 2)].slice(-this.capacity);
    this.saveOffset?.(this.clock_offset_ms);
  }

  get clock_offset_ms(): number {
    const sorted = [...this.offsets].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const upper = sorted[middle];
    return upper === undefined ? this.restoredOffset ?? 0 : (upper + (sorted[Math.floor((sorted.length - 1) / 2)] ?? upper)) / 2;
  }

  wallTime(): number { return this.wallNow(); }
  now(): number { return Math.round(this.wallNow() + this.clock_offset_ms); }
}
