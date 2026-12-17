import { createHash } from 'node:crypto';
import { assertAccountActive } from './auth.js';
import { canonical } from './idempotency.js';
import type { AppDeps } from './runtime.js';
import { StoreError } from './store/index.js';
import { validateAnonymousWebEvent, validateInAppEvent } from '@bloomshock/telemetry';
import type { AnonymousWebEvent, InAppEvent } from '@bloomshock/telemetry';
import type { IdSource } from './runtime.js';
import type { Json, Transaction } from './store/index.js';

export async function writeTelemetry(tx: Transaction, ids: IdSource, family: 'app', event: InAppEvent): Promise<void>;
export async function writeTelemetry(tx: Transaction, ids: IdSource, family: 'web', event: AnonymousWebEvent): Promise<void>;
export async function writeTelemetry(tx: Transaction, ids: IdSource, family: 'app' | 'web', event: unknown): Promise<void> {
  const result = family === 'app' ? validateInAppEvent(event) : validateAnonymousWebEvent(event);
  if (!result.ok) throw new Error('Invalid telemetry event at ' + result.errors.map(error => error.path).join(', '));
  const { value } = result;
  // Validation restricts the payload to JSON-serializable telemetry fields.
  const payload: Json = JSON.parse(JSON.stringify(value));
  await tx.insert('telemetry_events', {
    id: ids.next(), family, account_id: 'account_id' in value ? value.account_id : null,
    event: value.event, payload, ts_ms: value.ts_ms,
  });
}

const clientEvents: ReadonlySet<InAppEvent['event']> = new Set([
  'install_attributed', 'tutorial_step', 'share_artifact_exported', 'replay_render_failed',
  'offer_impression', 'offer_dismissed', 'purchase_started',
]);

function hasInvalidJsonbString(value: unknown): boolean {
  // Unicode mode matches lone surrogate code units without matching valid surrogate pairs.
  if (typeof value === 'string') return /[\u0000\uD800-\uDFFF]/u.test(value);
  return value !== null && typeof value === 'object' && Object.entries(value).some(([key, child]) =>
    hasInvalidJsonbString(key) || hasInvalidJsonbString(child));
}

export function ingestTelemetry(deps: AppDeps, accountId: string, events: readonly unknown[]) {
  return deps.store.transaction(async tx => {
    const account = await tx.get('accounts', accountId, { forUpdate: true });
    if (!account) throw new StoreError('missing');
    assertAccountActive(account);
    let accepted = 0;
    for (const event of events) {
      const result = validateInAppEvent(event);
      if (!result.ok || result.value.account_id !== accountId || !clientEvents.has(result.value.event) ||
          result.value.balance_delta.length !== 0 || hasInvalidJsonbString(result.value)) continue;
      const value = { ...result.value, cohort_id: account.cohort_id };
      const payload: Json = JSON.parse(JSON.stringify(value));
      const id = 'client:' + createHash('sha256').update(canonical([accountId, payload])).digest('hex');
      await tx.insertIfAbsent('telemetry_events', {
        id, family: 'app', account_id: accountId, event: value.event, payload, ts_ms: value.ts_ms,
      });
      accepted++;
    }
    return { accepted, rejected: events.length - accepted };
  });
}
