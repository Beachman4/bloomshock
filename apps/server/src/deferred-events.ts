import { flushDiscoveries } from './services/discoveries.js';
import { appendEvent } from './events.js';
import type { Clock } from './runtime.js';
import type { Transaction } from './store/index.js';

type Event = Parameters<typeof appendEvent>[2];
const pending = new WeakMap<Transaction, { at: number; event: Event }[]>();

// The sequence row is shared by every event source. Acquire it after domain locks.
export function deferEvent(tx: Transaction, clock: Clock, event: Event): void {
  const events = pending.get(tx) ?? [];
  events.push({ at: clock.now(), event });
  pending.set(tx, events);
}

export async function flushEvents(tx: Transaction): Promise<void> {
  const discoveries = await flushDiscoveries(tx);
  const events = [...pending.get(tx) ?? [], ...discoveries];
  pending.delete(tx);
  for (const { at, event } of events) await appendEvent(tx, { now: () => at }, event);
}
