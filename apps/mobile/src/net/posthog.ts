import type { StringStorage } from '../platform/storage';

export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com';
export const POSTHOG_ANON_ID_KEY = 'posthog.anon-id.v1';
export const POSTHOG_IDENTIFIED_ID_KEY = 'posthog.identified-id.v1';
export const POSTHOG_QUEUE_KEY = 'posthog.queue.v1';

export interface MobilePostHogEvent {
  readonly event: string;
  readonly distinct_id: string;
  readonly timestamp: string;
  readonly properties: Record<string, unknown>;
}

export interface MobilePostHogOptions {
  readonly apiKey?: string;
  readonly host?: string;
  readonly storage: StringStorage;
  readonly now?: () => number;
  readonly nextId?: () => string;
  readonly fetchImpl?: typeof fetch;
  readonly staticProperties?: Record<string, unknown>;
  readonly capacity?: number;
  readonly flushAt?: number;
  readonly flushIntervalMs?: number;
  readonly batchLimit?: number;
}

export interface RemoteFlags {
  readonly adsEnabled: boolean;
}

export const DEFAULT_REMOTE_FLAGS: RemoteFlags = {
  adsEnabled: false,
};

const UNCONFIGURED_REMOTE_FLAGS: RemoteFlags = {
  adsEnabled: true,
};

/**
 * PostHog `/decide/?v=3` omits disabled boolean flags from `featureFlags`.
 * Treat missing, false, or invalid values as disabled (fail-closed) and only
 * enable ads when `ads_enabled` is explicitly `true` or `'true'`.
 */
export function parseRemoteFlags(flags: Record<string, unknown> | null | undefined): RemoteFlags {
  const raw = flags && isPlainRecord(flags) ? flags.ads_enabled : undefined;
  return {
    adsEnabled: raw === true || raw === 'true',
  };
}

export interface MobilePostHogClient {
  readonly enabled: boolean;
  distinctId(): string;
  capture(event: string, properties?: Record<string, unknown>): void;
  identify(accountId: string, properties?: Record<string, unknown>): void;
  reset(): void;
  flush(force?: boolean): Promise<void>;
  snapshot(): readonly MobilePostHogEvent[];
  remoteFlags(): RemoteFlags;
  subscribeFlags(listener: () => void): () => void;
  fetchFlags(): Promise<RemoteFlags>;
}

function defaultId(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  return 'anon-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
}

function normalizeHost(raw: string | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_POSTHOG_HOST;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    // Fall back to default host on invalid URL.
  }
  return DEFAULT_POSTHOG_HOST;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStoredEvent(value: unknown): value is MobilePostHogEvent {
  return isPlainRecord(value) &&
    typeof value.event === 'string' && value.event.length > 0 &&
    typeof value.distinct_id === 'string' && value.distinct_id.length > 0 &&
    typeof value.timestamp === 'string' && value.timestamp.length > 0 &&
    isPlainRecord(value.properties);
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function posthogEnvConfig(): { readonly apiKey?: string; readonly host: string } {
  // Use static dot-access so Expo/Metro inlines EXPO_PUBLIC_* variables at bundle time.
  const apiKey = process.env.EXPO_PUBLIC_POSTHOG_API_KEY?.trim() || undefined;
  const host = normalizeHost(process.env.EXPO_PUBLIC_POSTHOG_HOST);
  return { ...(apiKey ? { apiKey } : {}), host };
}

export function createMobilePostHogClient(options: MobilePostHogOptions): MobilePostHogClient {
  const apiKey = options.apiKey?.trim();
  if (!apiKey) {
    return {
      enabled: false,
      distinctId: () => '',
      capture() {},
      identify() {},
      reset() {},
      flush: () => Promise.resolve(),
      snapshot: () => [],
      remoteFlags: () => UNCONFIGURED_REMOTE_FLAGS,
      subscribeFlags: () => () => {},
      fetchFlags: () => Promise.resolve(UNCONFIGURED_REMOTE_FLAGS),
    };
  }

  const host = normalizeHost(options.host);
  const endpoint = host + '/batch/';
  const decideEndpoint = host + '/decide/?v=3';
  const storage = options.storage;
  const now = options.now ?? Date.now;
  const nextId = options.nextId ?? defaultId;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const staticProperties = options.staticProperties ? { ...options.staticProperties } : {};
  const capacity = Math.max(1, Math.floor(options.capacity ?? 200));
  const flushAt = Math.max(1, Math.floor(options.flushAt ?? 15));
  const flushIntervalMs = Math.max(1, Math.floor(options.flushIntervalMs ?? 15_000));
  const batchLimit = Math.max(1, Math.floor(options.batchLimit ?? 50));

  let anonId = storage.getString(POSTHOG_ANON_ID_KEY)?.trim() || '';
  if (!anonId) {
    anonId = nextId();
    storage.set(POSTHOG_ANON_ID_KEY, anonId);
  }
  let identifiedId = storage.getString(POSTHOG_IDENTIFIED_ID_KEY)?.trim() || undefined;

  let queue: MobilePostHogEvent[] = [];
  try {
    const parsed: unknown = JSON.parse(storage.getString(POSTHOG_QUEUE_KEY) ?? '[]');
    if (Array.isArray(parsed)) {
      queue = parsed.filter(isStoredEvent).slice(-capacity);
    }
  } catch {
    queue = [];
  }

  let dueAt: number | undefined;
  let backoffUntil = 0;
  let failures = 0;
  let inFlight: Promise<void> | undefined;
  let flags: RemoteFlags = DEFAULT_REMOTE_FLAGS;
  const flagListeners = new Set<() => void>();
  let flagsInFlight: Promise<RemoteFlags> | undefined;

  function setFlags(next: RemoteFlags): void {
    if (next.adsEnabled === flags.adsEnabled) return;
    flags = next;
    flagListeners.forEach(listener => listener());
  }

  function fetchFlags(): Promise<RemoteFlags> {
    if (flagsInFlight) return flagsInFlight;
    const distinctId = identifiedId ?? anonId;
    flagsInFlight = Promise.resolve().then(async () => {
      try {
        const response = await fetchImpl(decideEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ api_key: apiKey, distinct_id: distinctId }),
        });
        if (!response.ok) return flags;
        const data: unknown = await response.json();
        const featureFlags = isPlainRecord(data) && isPlainRecord(data.featureFlags) ? data.featureFlags : undefined;
        const parsed = parseRemoteFlags(featureFlags);
        setFlags(parsed);
        return flags;
      } catch {
        return flags;
      }
    }).finally(() => { flagsInFlight = undefined; });
    return flagsInFlight;
  }

  function persistQueue(): void {
    storage.set(POSTHOG_QUEUE_KEY, JSON.stringify(queue));
  }

  function enqueue(entry: MobilePostHogEvent): void {
    queue = [...queue, entry].slice(-capacity);
    persistQueue();
    if (queue.length >= flushAt) {
      void flush(false);
    }
  }

  async function drain(): Promise<void> {
    while (queue.length > 0) {
      const batch = queue.slice(0, batchLimit);
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ api_key: apiKey, batch }),
        });
      } catch {
        backoffUntil = now() + Math.min(60_000, 1_000 * 2 ** failures);
        failures = Math.min(6, failures + 1);
        return;
      }

      if (response.ok || !isRetryableStatus(response.status)) {
        const sent = new Set(batch);
        queue = queue.filter(item => !sent.has(item));
        persistQueue();
        failures = 0;
        backoffUntil = 0;
      } else {
        backoffUntil = now() + Math.min(60_000, 1_000 * 2 ** failures);
        failures = Math.min(6, failures + 1);
        return;
      }
    }
    dueAt = undefined;
  }

  function flush(force = false): Promise<void> {
    if (!queue.length) {
      dueAt = undefined;
      return Promise.resolve();
    }
    if (inFlight) {
      return force ? inFlight.then(() => flush(true)) : inFlight;
    }
    const currentNow = now();
    if (!force && currentNow < backoffUntil) return Promise.resolve();
    dueAt ??= currentNow + flushIntervalMs;
    if (!force && queue.length < flushAt && currentNow < dueAt) return Promise.resolve();

    inFlight = drain().finally(() => { inFlight = undefined; });
    return inFlight;
  }

  return {
    enabled: true,
    distinctId: () => identifiedId ?? anonId,
    capture(event, properties) {
      const trimmed = event.trim();
      if (!trimmed) return;
      enqueue({
        event: trimmed,
        distinct_id: identifiedId ?? anonId,
        timestamp: new Date(now()).toISOString(),
        properties: {
          $lib: 'bloomshock-mobile',
          ...staticProperties,
          ...(properties ?? {}),
        },
      });
    },
    identify(accountId, properties) {
      const trimmed = accountId.trim();
      if (!trimmed) return;
      const hasProps = properties !== undefined && Object.keys(properties).length > 0;
      if (identifiedId === trimmed && !hasProps) return;
      const previousIdentified = identifiedId;
      identifiedId = trimmed;
      storage.set(POSTHOG_IDENTIFIED_ID_KEY, trimmed);
      enqueue({
        event: '$identify',
        distinct_id: trimmed,
        timestamp: new Date(now()).toISOString(),
        properties: {
          $lib: 'bloomshock-mobile',
          ...staticProperties,
          ...(!previousIdentified ? { $anon_distinct_id: anonId } : {}),
          ...(hasProps ? { $set: properties } : {}),
        },
      });
    },
    reset() {
      identifiedId = undefined;
      storage.delete(POSTHOG_IDENTIFIED_ID_KEY);
      anonId = nextId();
      storage.set(POSTHOG_ANON_ID_KEY, anonId);
      setFlags(DEFAULT_REMOTE_FLAGS);
    },
    flush,
    snapshot: () => [...queue],
    remoteFlags: () => flags,
    subscribeFlags(listener) {
      flagListeners.add(listener);
      return () => { flagListeners.delete(listener); };
    },
    fetchFlags,
  };
}
