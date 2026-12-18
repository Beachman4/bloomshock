import type { Config } from '../config.js';
import type { Clock } from '../runtime.js';
import type { Store, Transaction } from '../store/index.js';

export interface PostHogEvent {
  readonly distinct_id: string;
  readonly event: string;
  readonly timestamp?: string;
  readonly properties?: Record<string, unknown>;
}

export interface PostHogClient {
  capture(event: PostHogEvent): void;
  flush(): Promise<void>;
  close(): Promise<void>;
}

export interface PostHogClientOptions {
  readonly flushIntervalMs?: number;
  readonly retryBaseDelayMs?: number;
  readonly requestTimeoutMs?: number;
  readonly maxBufferSize?: number;
  readonly batchSize?: number;
  readonly flushAt?: number;
  readonly maxRetries?: number;
}

const DEFAULT_MAX_BUFFER_SIZE = 5_000;
const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_FLUSH_AT = 50;
const DEFAULT_FLUSH_INTERVAL_MS = 5_000;
const DEFAULT_RETRY_BASE_DELAY_MS = 250;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 3;

const noopClient: PostHogClient = {
  capture() {},
  async flush() {},
  async close() {},
};

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref();
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function createPostHogClient(
  config: Pick<Config, 'posthogApiKey' | 'posthogHost'>,
  clock: Clock,
  fetchImpl: typeof fetch = fetch,
  options: PostHogClientOptions = {},
): PostHogClient {
  const apiKey = config.posthogApiKey?.trim();
  if (!apiKey) return noopClient;

  const endpoint = config.posthogHost.replace(/\/+$/, '') + '/batch/';
  const maxBufferSize = Math.max(1, options.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE);
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
  const flushAt = Math.max(1, options.flushAt ?? DEFAULT_FLUSH_AT);
  const flushIntervalMs = Math.max(1, options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS);
  const retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
  const requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);

  const buffer: PostHogEvent[] = [];
  let inFlight: Promise<void> | undefined;
  let closed = false;

  const timer = setInterval(() => {
    if (buffer.length > 0) void flush();
  }, flushIntervalMs);
  timer.unref();

  function enqueue(items: readonly PostHogEvent[], front = false): void {
    if (!items.length) return;
    if (front) {
      buffer.unshift(...items);
    } else {
      buffer.push(...items);
    }
    if (buffer.length > maxBufferSize) {
      buffer.splice(0, buffer.length - maxBufferSize);
    }
  }

  async function sendBatch(batch: readonly PostHogEvent[]): Promise<'sent' | 'drop' | 'retry'> {
    const body = JSON.stringify({ api_key: apiKey, batch });
    const attempts = closed ? Math.min(2, maxRetries + 1) : maxRetries + 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), requestTimeoutMs);
      timeout.unref();
      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          signal: controller.signal,
        });
        if (response.ok) return 'sent';
        if (!isRetryableStatus(response.status)) return 'drop';
      } catch {
        // Network error or timeout — retry with bounded backoff.
      } finally {
        clearTimeout(timeout);
      }
      if (attempt + 1 < attempts && retryBaseDelayMs > 0) {
        await sleep(Math.min(2_000, retryBaseDelayMs * 2 ** attempt));
      }
    }
    return 'retry';
  }

  async function drain(): Promise<void> {
    while (buffer.length > 0) {
      const batch = buffer.splice(0, batchSize);
      const outcome = await sendBatch(batch);
      if (outcome === 'retry') {
        enqueue(batch, true);
        return;
      }
    }
  }

  function flush(): Promise<void> {
    if (inFlight) return inFlight;
    if (buffer.length === 0) return Promise.resolve();
    inFlight = drain().finally(() => { inFlight = undefined; });
    return inFlight;
  }

  return {
    capture(event) {
      if (!event.distinct_id || !event.event) return;
      const normalized: PostHogEvent = {
        distinct_id: event.distinct_id,
        event: event.event,
        timestamp: event.timestamp ?? new Date(clock.now()).toISOString(),
        properties: {
          $lib: 'bloomshock-server',
          ...(event.properties ?? {}),
        },
      };
      enqueue([normalized]);
      if (!closed && buffer.length >= flushAt) void flush();
    },
    flush,
    async close() {
      closed = true;
      clearInterval(timer);
      if (inFlight) await inFlight;
      if (buffer.length > 0) await flush();
    },
  };
}

const pending = new WeakMap<Transaction, PostHogEvent[]>();
const storeClients = new WeakMap<Store, PostHogClient>();

export function bindPostHog(store: Store, client: PostHogClient | undefined): void {
  if (client) storeClients.set(store, client);
  else storeClients.delete(store);
}

export function posthogForStore(store: Store): PostHogClient | undefined {
  return storeClients.get(store);
}

export function deferPostHog(tx: Transaction, event: PostHogEvent): void {
  const events = pending.get(tx) ?? [];
  events.push(event);
  pending.set(tx, events);
}

export function flushPostHog(tx: Transaction, client?: PostHogClient): void {
  const events = pending.get(tx);
  pending.delete(tx);
  if (!events?.length || !client) return;
  for (const event of events) client.capture(event);
}

export function discardPostHog(tx: Transaction): void {
  pending.delete(tx);
}
