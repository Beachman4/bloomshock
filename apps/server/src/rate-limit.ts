import type { RateLimiter } from './runtime.js';

export class MemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  private nextSweep = 0;

  allow(key: string, nowMs: number, limit: number, windowMs: number): boolean {
    if (nowMs >= this.nextSweep) {
      for (const [id, bucket] of this.buckets) if (bucket.resetAt <= nowMs) this.buckets.delete(id);
      this.nextSweep = nowMs + windowMs;
    }
    const current = this.buckets.get(key);
    if (!current || current.resetAt <= nowMs) {
      this.buckets.set(key, { count: 1, resetAt: nowMs + windowMs });
      return true;
    }
    if (current.count >= limit) return false;
    current.count++;
    return true;
  }
}
