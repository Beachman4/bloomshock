import { createHash } from 'node:crypto';
import type { Clock, IdSource } from './runtime.js';
import type { EventOutboxRow, JobOutboxRow, Json, Transaction } from './store/index.js';

export function appendEvent(tx: Transaction, clock: Clock, event: {
  accountId?: string;
  topic: string;
  payload: Json;
}): Promise<EventOutboxRow> {
  return tx.insert('event_outbox', {
    account_id: event.accountId ?? null, topic: event.topic, payload: event.payload, created_at: clock.now(),
  });
}

export function appendJob(tx: Transaction, deps: { clock: Clock; ids: IdSource }, job: {
  topic: string;
  payload: Json;
  availableAt?: number;
  dedupeKey?: string;
}): Promise<JobOutboxRow | undefined> {
  const now = deps.clock.now();
  return tx.insertIfAbsent('job_outbox', {
    id: deps.ids.next(), topic: job.topic, payload: job.payload,
    created_at: now, available_at: job.availableAt ?? now, dedupe_key: job.dedupeKey ?? null,
  });
}

export function weatherEpochSeed(serverSecret: string, epochId: number): string {
  return createHash('sha256').update(serverSecret).update(String(epochId)).digest('hex');
}
