import { raidBeacon } from '@bloomshock/engine';
import type { AccountsRow, Reader, RowPatch, Transaction } from '../store/index.js';
import { beaconClock, raidFruit } from './raid-state.js';

async function canSetAnchor(tx: Reader, account: AccountsRow, offset: number, now: number): Promise<boolean> {
  for (const state of ['LOCKED', 'COMMITTED'] as const) {
    if ((await tx.find('raids', { defender_id: account.id, state }, { limit: 1 })).length) return false;
  }
  if (account.first_voluntary_hold_at === null) return true;

  const defender = {
    balance: 0, charges: 0, shields: 0, voluntaryHold: true,
    ...(account.immunity_until === null ? {} : { immunityUntil: account.immunity_until }),
    ...(account.onboarding_immunity_until === null ? {} : { onboardingImmunityUntil: account.onboarding_immunity_until }),
    ...(account.lantern_bed_id === null ? {} : { lanternBedId: account.lantern_bed_id }),
  };
  const previous = beaconClock(account);
  const next = { ...previous, offsetMinutes: offset };
  const plants = await tx.find('plants', { account_id: account.id, state: 'GROWING' }, { lte: { ready_at: now } });
  for (const plant of plants) {
    if (plant.kind !== 'flora' && plant.kind !== 'titan') continue;
    const fruit = raidFruit(plant);
    if (!raidBeacon(defender, fruit, previous, now).exposed || raidBeacon(defender, fruit, next, now).exposed) continue;
    if (!(await tx.get('beds', plant.bed_id))?.overnight_risk_hold) return false;
  }
  return true;
}

/** The caller holds the account lock, which also serializes plant and raid mutations. */
export async function reportUtcOffset(tx: Transaction, account: AccountsRow, offset: number, now: number): Promise<void> {
  const patch: RowPatch<'accounts'> = { utc_offset_minutes: offset };
  if (!account.quiet_anchor_set) {
    // If the first report cannot safely move the schedule, keep the existing anchor.
    patch.quiet_anchor_set = true;
    if (offset !== account.quiet_offset_minutes && await canSetAnchor(tx, account, offset, now)) {
      if (account.created_at < now) {
        await tx.insert('quiet_hours_history', {
          account_id: account.id, replaced_at: now, quiet_start_minute: account.quiet_start_minute,
          quiet_duration_minutes: account.quiet_duration_minutes, quiet_offset_minutes: account.quiet_offset_minutes,
        });
      }
      patch.quiet_offset_minutes = offset;
    }
  }
  await tx.update('accounts', account.id, patch);
}
