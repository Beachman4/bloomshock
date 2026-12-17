import { validateInAppEvent, type InAppEvent } from '@bloomshock/telemetry';
import type { StringStorage } from '../platform/storage';
import { ApiError, ApiProtocolError, record, type ApiClient } from './api';
import { integer, object } from './decode-fields';

const KEY = 'telemetry.v1';
const onceKeyLimit = 1000;

export function createTelemetryQueue(storage: StringStorage, capacity = 200) {
  capacity = Math.max(0, Math.floor(capacity));
  let events: InAppEvent[] = [];
  let onceKeys = new Set<string>();
  try {
    const saved: unknown = JSON.parse(storage.getString(KEY) ?? '[]');
    const savedEvents = Array.isArray(saved) ? saved : record(saved)?.events;
    if (capacity && Array.isArray(savedEvents)) events = savedEvents.flatMap(value => {
      const result = validateInAppEvent(value);
      return result.ok ? [result.value] : [];
    }).slice(-capacity);
    const savedKeys = record(saved)?.onceKeys;
    if (Array.isArray(savedKeys)) onceKeys = new Set(savedKeys.filter(key => typeof key === 'string').slice(-onceKeyLimit));
  } catch { /* Corrupt persisted data is discarded. */ }
  let flushing: Promise<void> | undefined;
  let inFlight = new Set<InAppEvent>();
  const save = (next: InAppEvent[], keys = onceKeys) => {
    storage.set(KEY, JSON.stringify({ events: next, onceKeys: [...keys] }));
    events = next;
    onceKeys = keys;
  };
  return {
    enqueue(value: unknown, mode: 'demo' | 'server', once?: string): boolean {
      if (mode === 'demo') return false;
      const result = validateInAppEvent(value);
      if (!result.ok) return false;
      const event = result.value;
      const key = once === undefined ? undefined : JSON.stringify([event.account_id, once]);
      if (key !== undefined && onceKeys.has(key)) return true;
      const next = [...events];
      if (next.length >= capacity) {
        const counts = new Map<string, number>();
        for (const entry of events) counts.set(entry.account_id, (counts.get(entry.account_id) ?? 0) + 1);
        const ownCount = counts.get(event.account_id) ?? 0;
        let evict = next.findIndex(entry => entry.account_id === event.account_id && !inFlight.has(entry));
        let largest = ownCount ? ownCount + 1 : 0;
        // Reclaim borrowed slots from the largest inactive queue until the producer has a fair share.
        for (const [index, entry] of next.entries()) {
          const count = counts.get(entry.account_id)!;
          if (entry.account_id === event.account_id || count <= largest || inFlight.has(entry)) continue;
          largest = count;
          evict = index;
        }
        if (evict < 0) return false;
        next.splice(evict, 1);
      }
      const keys = key === undefined ? onceKeys : new Set([...onceKeys, key].slice(-onceKeyLimit));
      save([...next, event], keys);
      return true;
    },
    snapshot: (account?: string): readonly InAppEvent[] =>
      account === undefined ? [...events] : events.filter(event => event.account_id === account),
    flush(send: (batch: readonly InAppEvent[], acknowledge: (handled: readonly InAppEvent[]) => void) => Promise<void>,
      limit = capacity, account?: string): Promise<void> {
      if (flushing) return flushing;
      const batch = (account === undefined ? events : events.filter(event => event.account_id === account)).slice(0, limit);
      if (!batch.length) return Promise.resolve();
      inFlight = new Set(batch);
      const acknowledge = (handled: readonly InAppEvent[]) => {
        const resolved = new Set(handled.filter(event => inFlight.has(event)));
        if (resolved.size) save(events.filter(event => !resolved.has(event)));
        for (const event of resolved) inFlight.delete(event);
      };
      flushing = Promise.resolve().then(() => send(batch, acknowledge)).then(() => acknowledge(batch))
        .finally(() => { inFlight.clear(); flushing = undefined; });
      return flushing;
    },
  };
}

const batchLimit = 100;
const flushSize = 20;
const flushIntervalMs = 15_000;

export function createTelemetryDelivery(queue: ReturnType<typeof createTelemetryQueue>, api: ApiClient,
  activeAccount: () => string | undefined, now: () => number) {
  let schedule: { account: string; dueAt?: number; backoffUntil: number; failures: number } | undefined;
  let flight: Promise<void> | undefined;
  let flightAccount: string | undefined;

  async function send(events: readonly InAppEvent[], account: string,
    acknowledge: (handled: readonly InAppEvent[]) => void): Promise<void> {
    if (activeAccount() !== account) throw new SessionChanged();
    try {
      await api.request('/v1/telemetry', value => {
        const response = object(value);
        if (integer(response.accepted) + integer(response.rejected) !== events.length) throw new ApiProtocolError();
      }, { method: 'POST', body: { events } });
    } catch (error) {
      if (!(error instanceof ApiError) || ![400, 413, 422].includes(error.status)) throw error;
      if (events.length > 1) {
        const middle = Math.floor(events.length / 2);
        await send(events.slice(0, middle), account, acknowledge);
        await send(events.slice(middle), account, acknowledge);
        return;
      }
    }
    acknowledge(events);
  }

  function flush(force = false): Promise<void> {
    const account = activeAccount();
    if (!account) return Promise.resolve();
    if (flight) return account === flightAccount ? flight : flight.then(() => flush(force));
    if (schedule?.account !== account) schedule = { account, backoffUntil: 0, failures: 0 };
    const retry = schedule;
    const size = queue.snapshot(account).length;
    if (!size) {
      delete retry.dueAt;
      return Promise.resolve();
    }
    if (now() < retry.backoffUntil) return Promise.resolve();
    retry.dueAt ??= now() + flushIntervalMs;
    if (!force && size < flushSize && now() < retry.dueAt) return Promise.resolve();
    flightAccount = account;
    flight = (async () => {
      try {
        for (let left = size; left > 0 && activeAccount() === account; left -= batchLimit) {
          await queue.flush((events, acknowledge) => send(events, account, acknowledge), batchLimit, account);
        }
        retry.failures = 0;
        delete retry.dueAt;
      } catch (error) {
        if (error instanceof SessionChanged || activeAccount() !== account) return;
        retry.backoffUntil = now() + Math.min(60_000, 1_000 * 2 ** retry.failures);
        retry.failures = Math.min(6, retry.failures + 1);
      }
    })().finally(() => { flight = undefined; });
    return flight;
  }
  return { flush };
}

class SessionChanged extends Error {}
