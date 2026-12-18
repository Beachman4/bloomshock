import { EngineError } from './errors.js';
import type { CellId, RandomSource } from './types.js';

const uint64 = (value: bigint) => BigInt.asUintN(64, value);

/** SplitMix64 with wrapping unsigned 64-bit state. Each instance owns its stream. */
export class SplitMix64 {
  private state: bigint;

  constructor(seed: bigint) {
    this.state = uint64(seed);
  }

  nextUint64(): bigint {
    this.state = uint64(this.state + 0x9e3779b97f4a7c15n);
    let value = this.state;
    value = uint64((value ^ (value >> 30n)) * 0xbf58476d1ce4e5b9n);
    value = uint64((value ^ (value >> 27n)) * 0x94d049bb133111ebn);
    return value ^ (value >> 31n);
  }

  nextDouble = (): number => Number(this.nextUint64() >> 11n) / 2 ** 53;
}

export type SeedKey = string | number | bigint;

/** FNV-1a over length-prefixed, typed UTF-16 code units. Stable across runtimes. */
function stream(domain: string, ...keys: SeedKey[]): SplitMix64 {
  let hash = 0xcbf29ce484222325n;
  for (const key of [domain, ...keys]) {
    if (typeof key === 'number' && !Number.isSafeInteger(key)) {
      throw new EngineError('INVALID_SEED_KEY', 'Numeric seed keys must be safe integers.');
    }
    const value = String(key);
    const field = `${typeof key}:${value.length}:${value}`;
    for (let i = 0; i < field.length; i++) {
      const unit = field.charCodeAt(i);
      hash = uint64((hash ^ BigInt(unit & 255)) * 0x100000001b3n);
      hash = uint64((hash ^ BigInt(unit >>> 8)) * 0x100000001b3n);
    }
  }
  return new SplitMix64(hash);
}

export function offlineStream(epochSeed: SeedKey, userId: SeedKey, bedId: SeedKey, plantId: SeedKey): SplitMix64 {
  return stream('offline', epochSeed, userId, bedId, plantId);
}

export function dailyStormShatterRoll(daySeed: SeedKey, cellId: CellId, strikeDepth: number): number {
  return stream('daily-storm-shatter', daySeed, cellId, strikeDepth).nextDouble();
}

export function dailyStormForecastStream(daySeed: SeedKey): SplitMix64 {
  return stream('daily-storm-forecast', daySeed);
}

/** Isolated deterministic PRNG stream for server-side botanical genetic rolls, independent of rarity/weight/weather. */
export function geneRollStream(secret: SeedKey, accountId: SeedKey, day: number, ordinal: number, seedId: SeedKey): SplitMix64 {
  return stream('plant-gene', secret, accountId, day, ordinal, seedId);
}

export function uniformDraw(random: RandomSource): number {
  const value = random();
  if (!(value >= 0 && value < 1)) throw new EngineError('INVALID_RANDOM_DRAW', 'Expected a draw in [0, 1).');
  return value;
}
