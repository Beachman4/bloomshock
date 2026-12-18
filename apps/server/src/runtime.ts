import type { KeyObject } from 'node:crypto';
import type { RandomSource } from '@bloomshock/engine';
import type { Config } from './config.js';
import type { PushSegmentIndex } from './push-segments.js';
import type { ReplayObjectStore } from './services/replay-r2.js';
import type { OAuthVerifier } from './services/oauth-verify.js';
import type { PostHogClient } from './services/posthog.js';
import type { Json, Store } from './store/index.js';

export interface Clock { now(): number }
export interface IdSource { next(): string }
export interface AsnResolver { resolve(ip: string): Promise<number | null> }

export interface Queue {
  enqueue(topic: string, payload: Json, jobId: string): Promise<void>;
  close?(): Promise<void>;
}

export interface Notifier {
  publish(accountId: string | null, eventId: number): Promise<void>;
  close?(): Promise<void>;
}

export interface RateLimiter {
  allow(key: string, nowMs: number, limit: number, windowMs: number): boolean | Promise<boolean>;
}

export interface AppDeps {
  readonly store: Store;
  readonly clock: Clock;
  readonly ids: IdSource;
  readonly random: RandomSource;
  readonly config: Config;
  readonly asnResolver: AsnResolver;
  readonly notifier: Notifier;
  readonly queue: Queue;
  readonly pushSegments: PushSegmentIndex;
  readonly limiter?: RateLimiter;
  readonly replayRenderer?: (strikeLog: string, shareCode: string, signal: AbortSignal) => Promise<string>;
  readonly replayObjectStore?: ReplayObjectStore;
  readonly replayFfmpegProbe?: () => boolean | Promise<boolean>;
  readonly admobKeyProvider?: () => Promise<ReadonlyMap<string, KeyObject>>;
  readonly resolveGachaRegion?: (ip: string) => Promise<string | null>;
  readonly verifyDailyStormDevice?: (accountId: string, attestation: string) => Promise<string | null>;
  readonly oauthVerifier?: OAuthVerifier;
  readonly posthog?: PostHogClient;
}
