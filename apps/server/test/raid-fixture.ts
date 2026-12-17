import type { AppDeps } from '../src/runtime.js';
import type { PlantsRow, Store } from '../src/store/index.js';
import { TestClock } from './support.js';
import type { Guest } from './support.js';
import { weatherEpochId, weatherEpochMs } from '../src/services/weather.js';

export const testDay = 86_400_000;
export const testHour = 3_600_000;
export const testNow = 21_000 * testDay + 12 * testHour;
export const raidClock = () => new TestClock(testNow);
export const idKey = (key: string) => ({ 'idempotency-key': key });

export async function enableRaidAccount(store: Store, who: Guest, now: number) {
  await store.transaction(async tx => {
    const epoch = weatherEpochId(now);
    await tx.insertIfAbsent('weather_epochs', {
      id: epoch, starts_at: epoch * weatherEpochMs, epoch_seed: 'f'.repeat(64), weather: 'clear', wind: 'N',
    });
    await tx.update('accounts', who.accountId, {
      handle: 'Player_' + who.accountId.replace(/[^a-z0-9]/gi, '').slice(-8),
      created_at: now - 8 * testDay, first_voluntary_hold_at: now, quiet_duration_minutes: 0,
      active_days: 5, harvests: 50, contracts: 10,
    });
    await tx.insertIfAbsent('sync_cursors', {
      account_id: who.accountId, last_epoch_id: epoch, last_epoch_at: epoch * weatherEpochMs,
    });
  });
}

export async function addFruit(deps: AppDeps, who: Guest, patch: Partial<PlantsRow> = {}) {
  const now = deps.clock.now();
  const id = deps.ids.next();
  return deps.store.transaction(async tx => {
    const beds = await tx.find('beds', { account_id: who.accountId });
    let bed: string | undefined;
    for (const row of beds) {
      if (row.unlocked_at !== null && !(await tx.find('plant_cells', { bed_id: row.id, released_at: null }, { limit: 1 })).length) {
        bed = row.id;
        await tx.update('beds', bed, { raid_trap_slot: 5 });
        break;
      }
    }
    if (bed === undefined) {
      bed = deps.ids.next();
      const number = Math.max(...beds.map(bed => bed.number)) + 1;
      await tx.insert('beds', { id: bed, account_id: who.accountId, number, unlocked_at: now, raid_trap_slot: 5 });
    }
    const fruit = await tx.insert('plants', {
      id, account_id: who.accountId, bed_id: bed, species_id: 'sp_epic_01', rarity: 'epic', kind: 'flora',
      base_value: 300, weight_grams: 1_000, strikes: ['rain', 'lightning', 'blood_moon'], checks_used: 3,
      planted_at: now, ready_at: now, ...patch,
    });
    await tx.insert('plant_cells', { plant_id: id, bed_id: bed });
    return fruit;
  });
}

export async function seedSeason(deps: Pick<AppDeps, 'store' | 'clock'>, balance = 1_000, supply = 100_000, id = 'season-test') {
  const now = deps.clock.now();
  await deps.store.transaction(async tx => {
    await tx.insert('seasons', { id, starts_at: now - testDay, resets_at: now + 29 * testDay, rules: 'S1' });
    await tx.insert('auction_treasury', { season_id: id, balance, seasonal_supply: supply, updated_at: now });
    if (balance) {
      await tx.insert('audit_ledger', {
        id: 'test-treasury-debit-' + id, tx_id: 'treasury-' + id, posting_index: 0, account: 'issuance:test',
        currency: 'suncoins', delta: -balance, created_at: now, reason: 'test treasury',
      });
      await tx.insert('audit_ledger', {
        id: 'test-treasury-credit-' + id, tx_id: 'treasury-' + id, posting_index: 1, account: 'auction:treasury',
        currency: 'suncoins', delta: balance, created_at: now, reason: 'test treasury',
      });
    }
  });
  return id;
}

