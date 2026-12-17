import { createHmac } from 'node:crypto';
import { defaultQuietHours, ECONOMY, rollWeight, SKU_REGISTRY, utcDay } from '@bloomshock/engine';
import { assertAccountActive, issueSession } from '../auth.js';
import { HttpError } from '../errors.js';
import { provisional } from '../game-config.js';
import { checkHandle } from '../moderation/filter.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { AccountsRow, Transaction } from '../store/index.js';
import { dailyContractProgress } from './progress.js';
import { reportUtcOffset } from './quiet-hours.js';
import { currentSeason } from './seasons.js';

export async function addBed(tx: Transaction, accountId: string, number: number, nowMs: number): Promise<string> {
  const id = accountId + ':bed:' + String(number).padStart(2, '0');
  await tx.insert('beds', { id, account_id: accountId, number, unlocked_at: nowMs });
  return id;
}

const starterSpecies = 'sp_common_01';

export async function guestAccount(deps: AppDeps, deviceKey?: string, utcOffsetMinutes?: number): Promise<{ accountId: string; token: string }> {
  const now = deps.clock.now();
  const hash = deviceKey === undefined ? null
    : createHmac('sha256', deps.config.serverSecret).update('guest-device\0').update(deviceKey).digest('hex');
  const account = await deps.store.transaction(async tx => {
    async function restore() {
      if (!hash) return undefined;
      const [existing] = await tx.find('accounts', { device_key_hash: hash }, { limit: 1, forUpdate: utcOffsetMinutes !== undefined });
      if (!existing) return undefined;
      assertAccountActive(existing);
      if (utcOffsetMinutes !== undefined) await reportUtcOffset(tx, existing, utcOffsetMinutes, deps.clock.now());
      return existing;
    }
    if (hash) {
      const existing = await restore();
      if (existing) return existing;
    }
    const id = deps.ids.next();
    const row = await tx.insertIfAbsent('accounts', {
      id,
      created_at: now,
      device_key_hash: hash,
      invite_code: deps.ids.next(),
      quiet_start_minute: defaultQuietHours.startMinute,
      quiet_duration_minutes: defaultQuietHours.durationMinutes,
      quiet_offset_minutes: utcOffsetMinutes ?? 0,
      quiet_anchor_set: utcOffsetMinutes !== undefined,
      utc_offset_minutes: utcOffsetMinutes ?? 0,
      raid_charges: provisional.dailyRaidCharges,
      raid_charge_day: utcDay(now),
    });
    if (!row) {
      const restored = await restore();
      if (restored) return restored;
      throw new StoreError('unique');
    }
    await tx.insert('wallets', { account_id: row.id });
    await addBed(tx, row.id, 1, now);
    const bedId = await addBed(tx, row.id, 2, now);
    const plantId = deps.ids.next();
    await tx.insert('plants', {
      id: plantId, account_id: row.id, bed_id: bedId, kind: 'flora', rarity: 'common', species_id: starterSpecies,
      planted_at: now, ready_at: now, base_value: ECONOMY.seedClasses.common.baseValue,
      weight_grams: rollWeight(deps.random), strikes: ['rain'], checks_used: 1,
    });
    await tx.insert('plant_cells', { plant_id: plantId, bed_id: bedId });
    return row;
  });
  assertAccountActive(account);
  return { accountId: account.id, token: issueSession(deps.config.jwtSecret, account.id, now, deps.config.sessionTtlMs) };
}

export async function getMe(deps: AppDeps, accountId: string) {
  return deps.store.read(async reader => {
    const account = await reader.get('accounts', accountId);
    if (!account) throw new HttpError(401, 'INVALID_SESSION', 'A valid bearer token is required.');
    assertAccountActive(account);
    const wallet = await reader.get('wallets', accountId);
    if (!wallet) throw new StoreError('missing');
    const beds = await reader.find('beds', { account_id: accountId }, { orderBy: [['number', 'asc']] });
    const tutorial = await reader.get('ftue_entitlements', accountId);
    const referral = await reader.get('referrals', accountId);
    const now = deps.clock.now();
    const season = await currentSeason(reader, now);
    const pass = SKU_REGISTRY.bs_season_1499;
    const freeTrackTier = season ? (await reader.find('daily_contracts', { account_id: accountId }, {
      gt: { completed_at: season.starts_at - 1 }, lte: { completed_at: now }, limit: pass.entitlements.trackTiers,
    })).length : 0;
    return {
      id: accountId, handle: account.handle, createdAtMs: account.created_at, inviteCode: account.invite_code,
      rowId: account.row_id, guildId: account.guild_id, privacyEnabled: account.privacy_enabled,
      utcOffsetMinutes: account.utc_offset_minutes,
      quietHours: { startMinute: account.quiet_start_minute, durationMinutes: account.quiet_duration_minutes,
        editedAtMs: account.quiet_edited_at, utcOffsetMinutes: account.quiet_offset_minutes },
      balances: {
        suncoins: wallet.suncoins, purchasedDewdrops: wallet.dewdrops_purchased, promoDewdrops: wallet.dewdrops_promo,
        legacy: wallet.legacy, essence: wallet.essence, dust: wallet.dust, hatchTickets: wallet.hatch_tickets,
        purchasedDebt: wallet.purchased_debt,
      },
      activity: { activeDays: account.active_days, harvests: account.harvests, contracts: account.contracts },
      dailyContracts: await dailyContractProgress(reader, accountId, deps.clock.now()),
      raid: { charges: account.raid_charges, shields: account.shield_charges, immunityUntilMs: account.immunity_until,
        hasVoluntaryHold: account.first_voluntary_hold_at !== null, lanternBedId: account.lantern_bed_id },
      seasonEndMs: season?.resets_at ?? null, freeTrackTier,
      offerEligibility: { seasonPass: !!season && freeTrackTier >= pass.trigger.freeTier && account.season_pass_id !== season.id },
      greenhousePassUntilMs: account.greenhouse_pass_until, seasonPassId: account.season_pass_id,
      unlockedBeds: beds.filter(bed => bed.unlocked_at !== null).map(bed => bed.number),
      ftueClaimed: tutorial !== undefined, referralUnlocksDailyStorm: tutorial !== undefined && referral !== undefined,
    };
  });
}

export async function setHandle(deps: AppDeps, accountId: string, handle: string): Promise<{ handle: string }> {
  checkHandle(handle);
  try {
    return await deps.store.transaction(async tx => {
      const account = await tx.get('accounts', accountId, { forUpdate: true });
      if (!account) throw new StoreError('missing');
      assertAccountActive(account);
      await tx.update('accounts', accountId, { handle });
      return { handle };
    });
  } catch (error) {
    if (error instanceof StoreError && error.code === 'unique') {
      throw new HttpError(409, 'HANDLE_TAKEN', 'That handle is already in use.');
    }
    throw error;
  }
}

export function linkedAccounts(a: AccountsRow, b: AccountsRow): boolean {
  return a.id === b.id || (a.device_key_hash !== null && a.device_key_hash === b.device_key_hash) ||
    (a.link_group_id !== null && a.link_group_id === b.link_group_id);
}
