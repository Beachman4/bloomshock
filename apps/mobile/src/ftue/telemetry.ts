import { validateInAppEvent } from '@bloomshock/telemetry';
import type { FtueStep } from '../game/model';
import { record } from '../net/api';
import type { createTracker } from '../net/tracker';
import type { StringStorage } from '../platform/storage';

const steps: readonly FtueStep[] = [
  'plant', 'first_storm', 'lightning', 'blood_moon', 'siren', 'aurora', 'what_if', 'harvest', 'north_wing',
  'raid_ready', 'raid', 'consignment', 'welcome_plant', 'push', 'complete',
];

const stepKey = (localId: string, step: FtueStep) => 'ftue.tutorial_step.' + localId + '.' + step;
const ownerKey = (localId: string) => 'ftue.telemetry.owner:' + localId;
const claimKey = (localId: string) => 'ftue.telemetry.claim:' + localId;
const doneKey = (localId: string) => 'ftue.telemetry.done:' + localId;

export function recordTutorialStep(storage: StringStorage, account: string, step: FtueStep, now: number, createdAt: number) {
  try {
    const key = stepKey(account, step);
    if (storage.getString(doneKey(account)) || storage.getString(key) !== undefined) return;
    const validation = validateInAppEvent({
      event: 'tutorial_step', properties: { step: steps.indexOf(step) },
      account_id: account, cohort_id: 'local-tutorial', config_version: '4.3', ts_ms: now,
      tx_id: account + ':' + step, balance_delta: [],
    });
    if (validation.ok) storage.set(key, JSON.stringify({ event: validation.value, elapsed_ms: Math.max(0, now - createdAt) }));
  } catch { /* The tutorial can continue when telemetry storage fails. */ }
}

export function bindTutorialTelemetry(storage: StringStorage, localId: string, account: string) {
  try {
    if (storage.getString(ownerKey(localId)) === undefined) storage.set(ownerKey(localId), account);
  } catch { /* Retry on the next sync. */ }
}

export function noteTutorialClaim(storage: StringStorage, localId: string, account: string) {
  try {
    if (storage.getString(ownerKey(localId)) === account) storage.set(claimKey(localId), account);
  } catch { /* The server claim continues independently. */ }
}

function parseStep(raw: string, localId: string, index: number) {
  try {
    const saved = record(JSON.parse(raw));
    const parsed = validateInAppEvent(saved?.event);
    const elapsed = saved?.elapsed_ms;
    if (parsed.ok && parsed.value.event === 'tutorial_step' && parsed.value.account_id === localId &&
        parsed.value.properties?.step === index && typeof elapsed === 'number' && Number.isSafeInteger(elapsed) && elapsed >= 0) {
      return { timestamp: parsed.value.ts_ms, elapsed };
    }
  } catch { /* Corrupt checkpoints are discarded. */ }
}

export function transferTutorialTelemetry(storage: StringStorage, localId: string, account: string,
  track: ReturnType<typeof createTracker>, offsetMs: number) {
  try {
    if (storage.getString(ownerKey(localId)) !== account || storage.getString(claimKey(localId)) !== account ||
        storage.getString(doneKey(localId))) return;
    for (const [index, step] of steps.entries()) {
      const key = stepKey(localId, step);
      const raw = storage.getString(key);
      if (raw === undefined) continue;
      const saved = parseStep(raw, localId, index);
      if (saved) {
        const timestamp = Math.max(0, Math.round(saved.timestamp + offsetMs));
        if (!track('tutorial_step', { step: index }, { once: key }, timestamp)) return;
        if (step === 'complete' &&
            !track('tutorial_completed', { duration_ms: saved.elapsed }, { once: 'tutorial_completed' }, timestamp)) return;
      }
      storage.delete(key);
    }
    storage.set(doneKey(localId), account);
  } catch { /* Pending checkpoints can be retried. */ }
}
