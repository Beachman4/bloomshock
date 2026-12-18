export interface OtaSnapshot {
  readonly supported: boolean;
  readonly checking: boolean;
  readonly ready: boolean;
  readonly applying: boolean;
  readonly dismissed: boolean;
}

export interface OtaAdapter {
  readonly isEnabled: boolean;
  checkForUpdateAsync(): Promise<{ readonly isAvailable: boolean }>;
  fetchUpdateAsync(): Promise<{ readonly isNew?: boolean }>;
  reloadAsync(): Promise<void>;
}

export interface OtaController {
  snapshot(): OtaSnapshot;
  subscribe(listener: () => void): () => void;
  check(force?: boolean): Promise<'disabled' | 'throttled' | 'up_to_date' | 'ready' | 'error'>;
  apply(): Promise<void>;
  dismiss(): void;
}

const DEFAULT_MIN_CHECK_INTERVAL_MS = 5 * 60_000;

/**
 * Hide the floating OTA pill during timed or linear critical gameplay so it
 * never distracts or steals taps during a raid clock, Daily Storm run, or FTUE.
 */
export function isOtaBannerRouteAllowed(pathname: string | null | undefined): boolean {
  if (!pathname) return true;
  const normalized = pathname.trim().toLowerCase();
  if (normalized === '/ftue' || normalized.startsWith('/ftue/')) return false;
  if (normalized === '/raid' || normalized.startsWith('/raid/')) return false;
  if (normalized === '/daily' || normalized.startsWith('/daily/')) return false;
  if (normalized.endsWith('/daily')) return false;
  return true;
}

export function createOtaController(options: {
  readonly loadAdapter: () => Promise<OtaAdapter | null>;
  readonly now?: () => number;
  readonly minCheckIntervalMs?: number;
}): OtaController {
  const now = options.now ?? (() => Date.now());
  const minInterval = options.minCheckIntervalMs ?? DEFAULT_MIN_CHECK_INTERVAL_MS;
  const listeners = new Set<() => void>();
  let adapterPromise: Promise<OtaAdapter | null> | null = null;
  let inFlight: Promise<'disabled' | 'throttled' | 'up_to_date' | 'ready' | 'error'> | null = null;
  let lastCheckedAt = -Infinity;
  let state: OtaSnapshot = {
    supported: false,
    checking: false,
    ready: false,
    applying: false,
    dismissed: false,
  };

  function emit(patch: Partial<OtaSnapshot>) {
    const next: OtaSnapshot = { ...state, ...patch };
    if (next.supported === state.supported && next.checking === state.checking &&
        next.ready === state.ready && next.applying === state.applying && next.dismissed === state.dismissed) {
      return;
    }
    state = next;
    for (const listener of listeners) listener();
  }

  function resolveAdapter(): Promise<OtaAdapter | null> {
    if (!adapterPromise) {
      adapterPromise = options.loadAdapter().catch(() => null);
    }
    return adapterPromise;
  }

  return {
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async check(force = false) {
      if (state.ready) return 'ready';
      if (inFlight) return inFlight;
      const run = (async (): Promise<'disabled' | 'throttled' | 'up_to_date' | 'ready' | 'error'> => {
        const adapter = await resolveAdapter();
        if (!adapter || !adapter.isEnabled) {
          emit({ supported: false, checking: false });
          return 'disabled';
        }
        emit({ supported: true });
        const ts = now();
        if (!force && ts - lastCheckedAt < minInterval) return 'throttled';
        lastCheckedAt = ts;
        emit({ checking: true });
        try {
          const checked = await adapter.checkForUpdateAsync();
          if (!checked.isAvailable) {
            emit({ checking: false });
            return 'up_to_date';
          }
          const fetched = await adapter.fetchUpdateAsync();
          if (fetched.isNew === false) {
            emit({ checking: false });
            return 'up_to_date';
          }
          emit({ checking: false, ready: true, dismissed: false });
          return 'ready';
        } catch {
          emit({ checking: false });
          return 'error';
        }
      })();
      inFlight = run;
      try {
        return await run;
      } finally {
        if (inFlight === run) inFlight = null;
      }
    },
    async apply() {
      if (!state.ready || state.applying) return;
      const adapter = await resolveAdapter();
      if (!adapter || !adapter.isEnabled) return;
      emit({ applying: true });
      try {
        await adapter.reloadAsync();
      } catch {
        emit({ applying: false });
      }
    },
    dismiss() {
      if (!state.ready) return;
      emit({ dismissed: true });
    },
  };
}

export const otaUpdates = createOtaController({
  async loadAdapter() {
    if (typeof __DEV__ !== 'undefined' && __DEV__) return null;
    try {
      const mod = await import('expo-updates');
      if (!mod || !mod.isEnabled) return null;
      return {
        isEnabled: mod.isEnabled,
        checkForUpdateAsync: () => mod.checkForUpdateAsync(),
        fetchUpdateAsync: () => mod.fetchUpdateAsync(),
        reloadAsync: () => mod.reloadAsync(),
      };
    } catch {
      return null;
    }
  },
});
