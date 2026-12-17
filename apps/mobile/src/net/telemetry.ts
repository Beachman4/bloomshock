import { validateInAppEvent, type InAppEvent } from '@bloomshock/telemetry';
import type { StringStorage } from '../platform/storage';
import { ApiError, ApiProtocolError, type ApiClient } from './api';
import { integer, object } from './decode-fields';

const KEY = 'telemetry.v1';

export function createTelemetryQueue(storage: StringStorage, capacity = 200) {
  let events: InAppEvent[] = [];
  try {
    const saved: unknown = JSON.parse(storage.getString(KEY) ?? '[]');
    if (Array.isArray(saved)) events = saved.flatMap(value => {
      const result = validateInAppEvent(value);
      return result.ok ? [result.value] : [];
    }).slice(-capacity);
  } catch { /* Corrupt persisted data is discarded. */ }
  let flushing: Promise<void> | undefined;
  const save = () => storage.set(KEY, JSON.stringify(events));
  return {
    enqueue(value: unknown, mode: 'demo' | 'server'): boolean {
      if (mode === 'demo') return false;
      const result = validateInAppEvent(value);
      if (!result.ok) return false;
      events = [...events, result.value].slice(-capacity);
      save();
      return true;
    },
    snapshot: (): readonly InAppEvent[] => [...events],
    flush(send: (batch: readonly InAppEvent[]) => Promise<void>, limit = capacity): Promise<void> {
      if (flushing) return flushing;
      const batch = events.slice(0, limit);
      if (!batch.length) return Promise.resolve();
      flushing = Promise.resolve().then(() => send(batch)).then(() => {
        const sent = new Set(batch);
        events = events.filter(event => !sent.has(event));
        save();
      }).finally(() => { flushing = undefined; });
      return flushing;
    },
  };
}

const batchLimit = 100;
const flushSize = 20;
const flushIntervalMs = 15_000;

export function createTelemetryDelivery(queue: ReturnType<typeof createTelemetryQueue>, api: ApiClient,
  activeAccount: () => string | undefined, now: () => number) {
  let dueAt: number | undefined;
  let backoffUntil = 0;
  let failures = 0;
  let flight: Promise<void> | undefined;

  async function send(events: readonly InAppEvent[], account: string): Promise<void> {
    if (!events.length) return;
    if (activeAccount() !== account) throw new Error('The telemetry session changed.');
    try {
      await api.request('/v1/telemetry', value => {
        const response = object(value);
        if (integer(response.accepted) + integer(response.rejected) !== events.length) throw new ApiProtocolError();
      }, { method: 'POST', body: { events } });
    } catch (error) {
      if (!(error instanceof ApiError) || ![400, 413, 422].includes(error.status)) throw error;
      if (events.length === 1) return;
      const middle = Math.floor(events.length / 2);
      await send(events.slice(0, middle), account);
      await send(events.slice(middle), account);
    }
  }

  return {
    flush(force = false) {
      if (flight) return flight;
      const account = activeAccount();
      const size = queue.snapshot().length;
      if (!size) dueAt = undefined;
      if (!account || !size || now() < backoffUntil) return Promise.resolve();
      dueAt ??= now() + flushIntervalMs;
      if (!force && size < flushSize && now() < dueAt) return Promise.resolve();
      flight = (async () => {
        try {
          for (let left = size; left > 0 && activeAccount() === account; left -= batchLimit) {
            await queue.flush(events => send(events.filter(event => event.account_id === account), account), batchLimit);
          }
          failures = 0;
          dueAt = undefined;
        } catch {
          backoffUntil = now() + Math.min(60_000, 1_000 * 2 ** failures);
          failures = Math.min(6, failures + 1);
        }
      })().finally(() => { flight = undefined; });
      return flight;
    },
  };
}
