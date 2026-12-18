import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from '../errors.js';
import { appendJob } from '../events.js';
import type { AppDeps } from '../runtime.js';
import type { AccountDeletionRequestsRow, AccountsRow, Key, Row, TableName, Transaction } from '../store/index.js';
import { definition } from '../store/tables/index.js';
import { accountDeletionRetentionDays, markAccountDeleted } from './accounts.js';
import { lockReplayStorage } from './replay-exports.js';
import { replayFilePattern, replayMediaPath } from './replay-renderer.js';

const retentionMs = accountDeletionRetentionDays * 86_400_000;
const batchSize = 50;
export const rejectedResolutions = ['ownership_unverified', 'account_not_found', 'withdrawn'] as const;
type Resolution = NonNullable<AccountDeletionRequestsRow['resolution']>;
export type DeletionRequestStatus = AccountDeletionRequestsRow['status'];
export type DeletionDecision = { accountId: string } | { resolution: typeof rejectedResolutions[number] };

function scrubRequest(resolution: Resolution, now: number) {
  return { email: null, account_id: null, handle: null, reason: null, resolution, resolved_at: now,
    status: resolution === 'purged' ? 'completed' as const : 'rejected' as const };
}

export function listAccountDeletionRequests(deps: AppDeps, status: DeletionRequestStatus, offset: number) {
  return deps.store.read(async tx => ({ requests: await tx.find('account_deletion_requests', { status }, {
    orderBy: [['received_at', 'asc']], limit: batchSize, offset,
  }) }));
}

/** Operator verifies ownership before submitting the resolved account ID. Web input never authorizes deletion. */
export function resolveAccountDeletionRequest(deps: AppDeps, requestId: string, decision: DeletionDecision) {
  return deps.store.transaction(async tx => {
    const account = 'accountId' in decision ? await tx.get('accounts', decision.accountId, { forUpdate: true }) : undefined;
    const request = await tx.get('account_deletion_requests', requestId, { forUpdate: true });
    if (!request) throw new HttpError(404, 'REQUEST_NOT_FOUND', 'This deletion request is unavailable.');
    if (request.status !== 'received') throw new HttpError(409, 'REQUEST_ALREADY_PROCESSED', 'This deletion request was already processed.');
    const now = deps.clock.now();
    if ('resolution' in decision) {
      await tx.update('account_deletion_requests', requestId, scrubRequest(decision.resolution, now));
      return { status: 'rejected' as const };
    }
    if (!account) throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'This account is unavailable.');
    if (account.purged_at !== null) {
      await tx.update('account_deletion_requests', requestId, { ...scrubRequest('purged', now), verified_at: now });
      return { status: 'completed' as const };
    }
    if (account.deleted_at === null) await markAccountDeleted(tx, deps, account.id);
    await tx.update('account_deletion_requests', requestId, { status: 'verified', verified_at: now, account_id: account.id,
      email: null, handle: null, reason: null });
    return { status: 'verified' as const };
  });
}

async function eraseRows<K extends TableName>(tx: Transaction, table: K, where: Partial<Row<K>>) {
  const columns = definition(table).key;
  for (const row of await tx.find(table, where)) {
    const fields = Object.entries(row as object).filter(([column]) => columns.includes(column));
    await tx.delete(table, Object.fromEntries(fields) as Key<K>);
  }
}

async function purgeAccount(tx: Transaction, deps: AppDeps, account: AccountsRow, now: number) {
  const { id: account_id } = account;
  // Keep a non-login tombstone for transaction, abuse and shared-game audit records.
  // Retire recipe serials without owner or specimen IDs. Redact specimens still needed by shared audit records.
  await tx.update('accounts', account_id, {
    purged_at: now, created_at: 0, handle: null, device_key_hash: null, link_group_id: null, privacy_enabled: true,
    cohort_id: 'deleted', active_wing: null, perched_pet_id: null, active_days: 0, last_active_day: null, harvests: 0, contracts: 0,
    last_foreground_at: null, quiet_start_minute: 1380, quiet_duration_minutes: 510, quiet_offset_minutes: 0,
    quiet_edited_at: null, quiet_anchor_set: false, utc_offset_minutes: 0, first_voluntary_hold_at: null,
    last_shield_earned_at: null, last_shield_activated_at: null, shield_charges: 0, raid_charges: 0, raid_charge_day: null,
    immunity_until: null, onboarding_immunity_until: null, lantern_bed_id: null, greenhouse_pass_until: null, season_pass_id: null,
  });
  await tx.redactDeletedAccountHistory(account_id);
  await eraseRows(tx, 'daily_storm_attempts', { account_id });
  for (const share of await tx.find('share_replays', { account_id })) {
    const file = share.code + '.mp4';
    if (replayFilePattern.test(file)) {
      if (share.media_url === replayMediaPath + file) {
        await rm(join(deps.config.replayStorageDir, file), { force: true });
      } else if (deps.replayObjectStore && share.media_url === deps.replayObjectStore.publicUrl(file)) {
        await deps.replayObjectStore.delete(file).catch(() => {});
      }
    }
    await tx.delete('share_replays', share.code);
  }
  await eraseRows(tx, 'push_dispatch_log', { account_id });
  await eraseRows(tx, 'push_devices', { account_id });

  const privateTables = [
    'push_prefs', 'push_fatigue', 'account_network_observations', 'presence_intervals', 'quiet_hours_history',
    'idempotency_keys', 'telemetry_events', 'event_outbox', 'garden_replays', 'replay_exports', 'replay_export_usage',
    'offline_queue', 'first_front', 'storm_racks', 'sync_cursors', 'bottle_state', 'fracture_daily', 'daily_contracts',
    'founding_discoveries', 'account_activity_days', 'daily_storm_ledger', 'championship_attempts', 'championship_seasons',
    'guild_cup_attempts', 'guild_cup_members', 'hatch_receipts', 'pets', 'pity', 'item_inventory',
    'shop_purchases', 'seed_inventory', 'mailbox', 'row_members', 'sister_row_invites', 'guild_members', 'blocks', 'account_claims',
    'herbarium_entries', 'daily_gene_rolls', 'oauth_identities',
  ] as const satisfies readonly TableName[];
  for (const table of privateTables) await eraseRows(tx, table, { account_id });
  await eraseRows(tx, 'blocks', { blocked_id: account_id });
  await eraseRows(tx, 'npc_raid_sessions', { account_id });
  await eraseRows(tx, 'ad_reward_attempts', { user_id: account_id });

  for (const trophy of await tx.find('trophies', { account_id })) {
    if ((await tx.find('auctions', { trophy_id: trophy.id }, { limit: 1 })).length) {
      await tx.update('trophies', trophy.id, { plant_id: null, frame: null, ladder_eligible: false, cultivated_by: null });
    } else await tx.delete('trophies', trophy.id);
  }
  // Provenance cards on specimens now owned by others must not keep the deleted grower's handle.
  if (account.handle) {
    for (const trophy of await tx.find('trophies', { cultivated_by: account.handle })) {
      await tx.update('trophies', trophy.id, { cultivated_by: null });
    }
  }
  const retainedBeds = new Set<string>();
  for (const plant of await tx.find('plants', { account_id })) {
    await eraseRows(tx, 'plant_cells', { plant_id: plant.id });
    const refs = await Promise.all([
      tx.find('raids', { plant_id: plant.id }, { limit: 1 }),
      tx.find('revenge_receipts', { next_beacon_plant_id: plant.id }, { limit: 1 }), tx.find('trophies', { plant_id: plant.id }, { limit: 1 }),
    ]);
    if (refs.every(rows => rows.length === 0)) {
      await tx.delete('plants', plant.id);
      continue;
    }
    retainedBeds.add(plant.bed_id);
    await tx.update('plants', plant.id, { species_id: 'deleted_specimen', state: 'HARVEST', weight_grams: 1, base_value: 1,
      planted_at: 0, ready_at: 0, terminal_at: now, last_strike_at: null, strikes: [], checks_used: 0, good_reactions: 0,
      cloak_until: null, overnight_risk_hold: false, glass_shell: false, overload_used: false,
      fracture_pending: false, eclipse_frame: false, lantern_frame: false, weather_frozen: false,
      gene: null, gene_pattern: null, gene_source: null, peak_shatter_pp: 0 });
  }
  for (const bed of await tx.find('beds', { account_id })) {
    if (retainedBeds.has(bed.id)) await tx.update('beds', bed.id, { unlocked_at: null, overnight_risk_hold: false });
    else await tx.delete('beds', bed.id);
  }

  for (const request of await tx.find('account_deletion_requests', { account_id }, { forUpdate: true })) {
    await tx.update('account_deletion_requests', request.id, scrubRequest('purged', now));
  }
}

export async function purgeDeletedAccounts(deps: AppDeps): Promise<void> {
  const now = deps.clock.now();
  const cutoff = now - retentionMs;
  if (cutoff < 0) return;
  // Commit alerts separately so a failed erasure cannot roll back the overdue signal.
  const due = await deps.store.transaction(async tx => {
    const accounts = await tx.find('accounts', { purged_at: null }, {
      lte: { deleted_at: cutoff }, orderBy: [['deleted_at', 'asc']], limit: batchSize, forUpdate: true,
    });
    for (const account of accounts) {
      const deadline = account.deleted_at! + retentionMs;
      if (deadline >= now || account.purge_overdue_alerted_at !== null) continue;
      await appendJob(tx, deps, { topic: 'account-deletion.purge-overdue', payload: { dueAtMs: deadline } });
      await tx.update('accounts', account.id, { purge_overdue_alerted_at: now });
    }
    const requests = cutoff === 0 ? [] : await tx.find('account_deletion_requests', { status: 'received', overdue_alerted_at: null }, {
      lte: { received_at: cutoff - 1 }, orderBy: [['received_at', 'asc']], limit: batchSize, forUpdate: true,
    });
    for (const request of requests) {
      await appendJob(tx, deps, { topic: 'account-deletion.verification-overdue',
        payload: { requestId: request.id, dueAtMs: request.received_at + retentionMs } });
      await tx.update('account_deletion_requests', request.id, { overdue_alerted_at: now });
    }
    return accounts.map(({ id }) => id);
  });
  let failure: unknown;
  for (const id of due) {
    try {
      await deps.store.transaction(async tx => {
        await lockReplayStorage(tx);
        const account = await tx.get('accounts', id, { forUpdate: true });
        if (account && account.purged_at === null && account.deleted_at !== null && account.deleted_at <= cutoff) {
          await purgeAccount(tx, deps, account, now);
        }
      });
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
