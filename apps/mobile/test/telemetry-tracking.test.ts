import { expect, it, vi } from 'vitest';
import { bindTutorialTelemetry, noteTutorialClaim, recordTutorialStep, transferTutorialTelemetry } from '../src/ftue/telemetry';
import { createTelemetryQueue } from '../src/net/telemetry';
import { createTracker } from '../src/net/tracker';
import { memoryStorage } from '../src/platform/storage';

it('envelopes authenticated events and persists once keys per account after delivery', async () => {
  const storage = memoryStorage();
  let queue = createTelemetryQueue(storage);
  let accountId: string | undefined;
  const nextId = vi.fn(() => 'generated');
  const track = createTracker({
    account: () => accountId ? { account_id: accountId, cohort_id: 'cohort', config_version: 'config' } : undefined,
    now: () => 123, nextId,
    enqueue: (event, once) => queue.enqueue(event, 'server', once),
  });
  expect(track('purchase_started', { sku_id: 'sku' })).toBe(false);
  expect(nextId).not.toHaveBeenCalled();
  accountId = 'a';
  expect(track('purchase_started', { sku_id: 'sku' }, { txId: 'purchase-id', once: 'start' })).toBe(true);
  expect(queue.snapshot()).toEqual([{
    event: 'purchase_started', properties: { sku_id: 'sku' },
    account_id: 'a', cohort_id: 'cohort', config_version: 'config', ts_ms: 123,
    tx_id: 'purchase-id', balance_delta: [],
  }]);
  await queue.flush(async () => undefined);
  queue = createTelemetryQueue(storage);
  expect(track('purchase_started', { sku_id: 'sku' }, { once: 'start' })).toBe(true);
  expect(queue.snapshot()).toEqual([]);
  accountId = 'b';
  expect(track('purchase_started', { sku_id: 'sku' }, { once: 'start' })).toBe(true);
  expect(queue.snapshot()).toMatchObject([{ account_id: 'b', tx_id: 'generated' }]);
  nextId.mockImplementationOnce(() => { throw new Error('UUID failure'); });
  expect(track('purchase_started', { sku_id: 'sku' })).toBe(false);
  expect(queue.snapshot()).toHaveLength(1);
});

it('transfers saved checkpoints and duration after the matching claim, across restarts and retries', () => {
  const storage = memoryStorage();
  const localId = 'local';
  const stepKey = 'ftue.tutorial_step.local.plant';
  const completeKey = 'ftue.tutorial_step.local.complete';
  let queue = createTelemetryQueue(storage);
  let account = 'owner';
  let id = 0;
  let failComplete = true;
  const track = createTracker({
    account: () => ({ account_id: account, cohort_id: 'organic', config_version: 'config' }),
    now: () => 999, nextId: () => String(++id),
    enqueue: (event, once) => failComplete && event.event === 'tutorial_completed' ? false : queue.enqueue(event, 'server', once),
  });
  recordTutorialStep(storage, localId, 'plant', 100, 100);
  bindTutorialTelemetry(storage, localId, 'owner');
  recordTutorialStep(storage, localId, 'complete', 800, 100);
  transferTutorialTelemetry(storage, localId, account, track, 20);
  expect(queue.snapshot()).toEqual([]);
  noteTutorialClaim(storage, localId, 'owner');
  account = 'later-account';
  bindTutorialTelemetry(storage, localId, account);
  noteTutorialClaim(storage, localId, account);
  transferTutorialTelemetry(storage, localId, account, track, 20);
  expect(storage.getString(stepKey)).toBeDefined();
  expect(queue.snapshot()).toEqual([]);
  account = 'owner';
  transferTutorialTelemetry(storage, localId, account, track, 20);
  expect(storage.getString(stepKey)).toBeUndefined();
  expect(storage.getString(completeKey)).toBeDefined();
  queue = createTelemetryQueue(storage);
  failComplete = false;
  transferTutorialTelemetry(storage, localId, account, track, 20);
  expect(queue.snapshot()).toMatchObject([
    { account_id: 'owner', event: 'tutorial_step', properties: { step: 0 }, ts_ms: 120 },
    { account_id: 'owner', event: 'tutorial_step', properties: { step: 14 }, ts_ms: 820 },
    { account_id: 'owner', event: 'tutorial_completed', properties: { duration_ms: 700 }, ts_ms: 820 },
  ]);
  recordTutorialStep(storage, localId, 'complete', 950, 100);
  expect(storage.getString(completeKey)).toBeUndefined();
});
