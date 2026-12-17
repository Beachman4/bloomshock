import { validateInAppEvent } from '@bloomshock/telemetry';
import type { FtueStep } from '../game/model';
import type { StringStorage } from '../platform/storage';

const steps: readonly FtueStep[] = [
  'plant', 'first_storm', 'lightning', 'blood_moon', 'siren', 'aurora', 'what_if', 'harvest', 'north_wing',
  'raid_ready', 'raid', 'consignment', 'welcome_plant', 'push', 'complete',
];

export function recordTutorialStep(storage: StringStorage, account: string, step: FtueStep, now: number, createdAt: number) {
  const key = 'ftue.tutorial_step.' + account + '.' + step;
  if (storage.getString(key) !== undefined) return;
  const validation = validateInAppEvent({
    event: 'tutorial_step', properties: { step: steps.indexOf(step) },
    account_id: account, cohort_id: 'local-tutorial', config_version: '4.3', ts_ms: now,
    tx_id: account + ':' + step, balance_delta: [],
  });
  if (validation.ok) storage.set(key, JSON.stringify({ event: validation.value, elapsed_ms: Math.max(0, now - createdAt) }));
}
