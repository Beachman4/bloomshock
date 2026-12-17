import type { RateLimiter } from './runtime.js';
import type { Redis } from 'ioredis';

const consumeBucket = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count >= tonumber(ARGV[1]) then return 0 end
if redis.call('INCR', KEYS[1]) == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return 1
`;

export class RedisRateLimiter implements RateLimiter {
  constructor(private readonly redis: Pick<Redis, 'eval'>) {}

  async allow(key: string, _nowMs: number, limit: number, windowMs: number): Promise<boolean> {
    const result = await this.redis.eval(consumeBucket, 1, 'bloomshock:rate:' + key, limit, windowMs);
    if (result === 1) return true;
    if (result === 0) return false;
    throw new Error('Unexpected Redis rate limit result');
  }
}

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
