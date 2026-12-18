import { createHmac } from 'node:crypto';
import { defaultQuietHours, ECONOMY, rollWeight, SKU_REGISTRY, utcDay } from '@bloomshock/engine';
import { assertAccountActive, issueSession } from '../auth.js';
import { HttpError } from '../errors.js';
import { provisional } from '../game-config.js';
import { checkHandle } from '../moderation/filter.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { AccountsRow, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { leaveGuildMembership } from './guild.js';
import { matchesSecret } from './moderation.js';
import { dailyContractProgress } from './progress.js';
import { deferPostHog } from './posthog.js';
import { reportUtcOffset } from './quiet-hours.js';
import { currentSeason } from './seasons.js';

export async function addBed(tx: Transaction, accountId: string, number: number, nowMs: number): Promise<string> {
  const id = accountId + ':bed:' + String(number).padStart(2, '0');
  await tx.insert('beds', { id, account_id: accountId, number, unlocked_at: nowMs });
  return id;
}

const starterSpecies = 'sp_common_01';
export const accountDeletionRetentionDays = 30;

export function deleteAccount(deps: AppDeps, accountId: string, confirm: unknown) {
  if (confirm !== true) throw new HttpError(400, 'DELETION_NOT_CONFIRMED', 'Confirm account deletion to continue.');
  return deps.store.transaction(tx => markAccountDeleted(tx, deps, accountId));
}

export async function markAccountDeleted(tx: Transaction, deps: AppDeps, accountId: string) {
  const account = await tx.get('accounts', accountId, { forUpdate: true });
  if (!account || account.deleted_at !== null) {
    throw new HttpError(401, 'INVALID_SESSION', 'Your session expired. Restart the app to sign back in.');
  }
  const deletedAtMs = deps.clock.now();
  if (account.handle) {
    for (const trophy of await tx.find('trophies', { cultivated_by: account.handle })) {
      await tx.update('trophies', trophy.id, { cultivated_by: null });
    }
  }
  await tx.update('accounts', accountId, {
    deleted_at: deletedAtMs, device_key_hash: null, handle: null, privacy_enabled: true,
    invite_code: deps.ids.next(), link_group_id: null, row_id: null, guild_id: null,
    active_wing: null, perched_pet_id: null,
  });
  for (const device of await tx.find('push_devices', { account_id: accountId })) {
    const token = 'deleted:' + createHmac('sha256', deps.config.serverSecret).update(device.id).digest('hex');
    await tx.update('push_devices', device.id, { token, revoked_at: device.revoked_at ?? deletedAtMs });
  }
  for (const share of await tx.find('share_replays', { account_id: accountId })) {
    await tx.update('share_replays', share.code, { expires_at: Math.min(share.expires_at ?? deletedAtMs, deletedAtMs) });
  }
  for (const membership of await tx.find('guild_members', { account_id: accountId, left_at: null })) {
    await leaveGuildMembership(tx, membership.guild_id, accountId, deletedAtMs);
  }
  for (const membership of await tx.find('row_members', { account_id: accountId, left_at: null })) {
    await tx.update('row_members', { row_id: membership.row_id, account_id: accountId, joined_at: membership.joined_at },
      { left_at: deletedAtMs });
  }
  for (const engraving of await tx.find('guild_monument_honor_roll', { sponsor_id: accountId })) {
    await tx.update('guild_monument_honor_roll', engraving.id, { sponsor_handle: 'Deleted account' });
  }
  for (const identity of await tx.find('oauth_identities', { account_id: accountId })) {
    await tx.delete('oauth_identities', { provider: identity.provider, provider_sub: identity.provider_sub });
  }
  deferPostHog(tx, {
    distinct_id: accountId,
    event: 'account_deleted',
    timestamp: new Date(deletedAtMs).toISOString(),
    properties: {},
  });
  return { deleted: true, accountId, deletedAtMs, purgeByMs: deletedAtMs + accountDeletionRetentionDays * 86_400_000 };
}

export function deviceKeyHash(serverSecret: string, deviceKey: string, internalTest: boolean): string {
  return createHmac('sha256', serverSecret).update(internalTest ? 'tester-device\0' : 'guest-device\0').update(deviceKey).digest('hex');
}

export async function guestAccount(deps: AppDeps, deviceKey?: string, utcOffsetMinutes?: number, testerProof?: string) {
  const internalTest = matchesSecret(testerProof, deps.config.testerBuildToken ?? '');
  if ((testerProof !== undefined || deps.config.testerOnlyGuests) && !internalTest) {
    throw new HttpError(403, 'TESTER_BUILD_UNVERIFIED', 'This test build could not be verified.');
  }
  const now = deps.clock.now();
  const hash = deviceKey === undefined ? null : deviceKeyHash(deps.config.serverSecret, deviceKey, internalTest);
  const account = await deps.store.transaction(async tx => {
    async function restore() {
      if (!hash) return undefined;
      const [existing] = await tx.find('accounts', { device_key_hash: hash }, { limit: 1, forUpdate: true });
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
      internal_test: internalTest,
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
    deferPostHog(tx, {
      distinct_id: row.id,
      event: 'account_created',
      timestamp: new Date(now).toISOString(),
      properties: {
        internal_test: internalTest,
        $set: { cohort_id: 'organic', internal_test: internalTest },
      },
    });
    return row;
  });
  assertAccountActive(account);
  return { accountId: account.id, token: issueSession(deps.config.jwtSecret, account.id, now, deps.config.sessionTtlMs),
    internalTest: account.internal_test };
}

export const wingIds = ['brass_skylight', 'gilded_filigree', 'astral_vault'] as const;
export type ProfileCosmetics = { activeWing?: typeof wingIds[number] | null; perchedPetId?: string | null };

export function profileCosmetics(account: AccountsRow) {
  return { activeWing: account.active_wing, perchedPetId: account.perched_pet_id };
}

export function setProfileCosmetics(deps: AppDeps, accountId: string, { activeWing, perchedPetId }: ProfileCosmetics) {
  return deps.store.transaction(async tx => {
    const account = await tx.get('accounts', accountId, { forUpdate: true });
    if (!account) throw new StoreError('missing');
    assertAccountActive(account);
    if (perchedPetId && !await tx.get('pets', { account_id: accountId, pet_id: perchedPetId })) {
      throw new HttpError(422, 'PET_NOT_OWNED', 'Choose a pet from your Hatchery.');
    }
    return profileCosmetics(await tx.update('accounts', accountId, {
      active_wing: activeWing === undefined ? account.active_wing : activeWing,
      perched_pet_id: perchedPetId === undefined ? account.perched_pet_id : perchedPetId,
    }));
  });
}

export function attributeInstall(deps: AppDeps, accountId: string, cohortId: string, channel = cohortId) {
  if (cohortId.toLowerCase() === 'organic') {
    throw new HttpError(400, 'INVALID_COHORT', 'Supply a campaign identifier.');
  }
  return deps.store.transaction(async tx => {
    const account = await tx.get('accounts', accountId, { forUpdate: true });
    if (!account) throw new StoreError('missing');
    assertAccountActive(account);
    if (account.cohort_id !== 'organic') return { cohortId: account.cohort_id, attributed: false };
    await tx.update('accounts', accountId, { cohort_id: cohortId });
    await writeTelemetry(tx, deps.ids, 'app', {
      account_id: accountId, cohort_id: cohortId, ts_ms: deps.clock.now(), config_version: deps.config.configVersion,
      tx_id: deps.ids.next(), balance_delta: [], event: 'install_attributed', properties: { channel },
    });
    return { cohortId, attributed: true };
  });
}

export async function getMe(deps: AppDeps, accountId: string) {
  return deps.store.read(async reader => {
    const account = await reader.get('accounts', accountId);
    if (!account) throw new HttpError(401, 'INVALID_SESSION', 'Your session expired. Restart the app to sign back in.');
    assertAccountActive(account);
    const wallet = await reader.get('wallets', accountId);
    if (!wallet) throw new StoreError('missing');
    const beds = await reader.find('beds', { account_id: accountId }, { orderBy: [['number', 'asc']] });
    const tutorial = await reader.get('ftue_entitlements', accountId);
    const referral = await reader.get('referrals', accountId);
    const oauthIdentities = await reader.find('oauth_identities', { account_id: accountId }, { orderBy: [['provider', 'asc']] });
    const now = deps.clock.now();
    const season = await currentSeason(reader, now);
    const pass = SKU_REGISTRY.bs_season_1499;
    const freeTrackTier = season ? (await reader.find('daily_contracts', { account_id: accountId }, {
      gt: { completed_at: season.starts_at - 1 }, lte: { completed_at: now }, limit: pass.entitlements.trackTiers,
    })).length : 0;
    return {
      id: accountId, handle: account.handle, createdAtMs: account.created_at, inviteCode: account.invite_code,
      cohortId: account.cohort_id, internalTest: account.internal_test, ...profileCosmetics(account),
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
      raid: { charges: (account.raid_charge_day ?? -1) >= utcDay(now) ? account.raid_charges : provisional.dailyRaidCharges,
        shields: account.shield_charges, immunityUntilMs: account.immunity_until,
        onboardingImmunityUntilMs: account.onboarding_immunity_until,
        hasVoluntaryHold: account.first_voluntary_hold_at !== null, lanternBedId: account.lantern_bed_id },
      seasonEndMs: season?.resets_at ?? null, freeTrackTier,
      offerEligibility: { seasonPass: !!season && freeTrackTier >= pass.trigger.freeTier && account.season_pass_id !== season.id },
      greenhousePassUntilMs: account.greenhouse_pass_until, seasonPassId: account.season_pass_id,
      unlockedBeds: beds.filter(bed => bed.unlocked_at !== null).map(bed => bed.number),
      ftueClaimed: tutorial !== undefined, referralUnlocksDailyStorm: tutorial !== undefined && referral !== undefined,
      linkedProviders: oauthIdentities.map(row => row.provider),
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
      throw new HttpError(409, 'HANDLE_TAKEN', 'That handle is taken.');
    }
    throw error;
  }
}

export function linkedAccounts(a: AccountsRow, b: AccountsRow): boolean {
  return a.id === b.id || (a.device_key_hash !== null && a.device_key_hash === b.device_key_hash) ||
    (a.link_group_id !== null && a.link_group_id === b.link_group_id);
}
