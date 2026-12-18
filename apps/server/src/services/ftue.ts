import { AUCTION } from '@bloomshock/engine';
import { assertAccountActive } from '../auth.js';
import { HttpError } from '../errors.js';
import { deferEvent } from '../deferred-events.js';
import { ftue } from '../game-config.js';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, RowsRow, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { addBed, linkedAccounts } from './accounts.js';
import { grantFirstFront } from './first-front.js';
import { applyPostings, lockEconomyAccounts, suncoinGrant, walletAccount } from './wallet.js';

export interface FtueResult {
  readonly trophyId: string;
  readonly appraisal: number;
  readonly unlockedBeds: readonly [3, 4];
  readonly harvestSuncoins: number;
  readonly raidSuncoins: number;
  readonly welcomeMythicSeeds: number;
  readonly acceleratedSproutSeeds: number;
  readonly acceleratedGrowthMs: number;
  readonly welcomeMythicSeedId: string;
  readonly acceleratedSproutSeedId: string;
  readonly welcomeHatchTickets: number;
}

const receipt = (trophyId: string, welcomeMythicSeedId: string, acceleratedSproutSeedId: string): FtueResult => ({
  trophyId, appraisal: ftue.appraisal, unlockedBeds: [3, 4],
  harvestSuncoins: ftue.harvestSuncoins, raidSuncoins: ftue.raidSuncoins,
  welcomeMythicSeeds: 1, acceleratedSproutSeeds: 1, acceleratedGrowthMs: ftue.acceleratedGrowthMs,
  welcomeMythicSeedId, acceleratedSproutSeedId, welcomeHatchTickets: 1,
});

async function addMember(tx: Transaction, accountId: string, rowId: string, guest: boolean, nowMs: number): Promise<void> {
  await tx.insert('row_members', { account_id: accountId, row_id: rowId, guest, joined_at: nowMs });
  await tx.update('accounts', accountId, { row_id: rowId });
}

async function existingRow(tx: Transaction, initialId: string): Promise<RowsRow> {
  let id = initialId;
  const seen = new Set<string>();
  while (!seen.has(id)) {
    seen.add(id);
    const row = await tx.get('rows', id);
    if (!row) break;
    const next = row.merged_into_id ?? row.sister_row_id;
    if (!next) return row;
    id = next;
  }
  throw new Error('Unable to resolve inviter row');
}

async function referralRow(tx: Transaction, deps: AppDeps, inviter: AccountsRow, inviteeId: string, nowMs: number): Promise<void> {
  if (inviter.row_id === null) {
    const id = deps.ids.next();
    await tx.insert('rows', {
      id, kind: 'starter', capacity: AUCTION.row.starterMaxSeats, utc_offset_bucket: inviter.utc_offset_minutes,
      install_week: Math.floor(inviter.created_at / (7 * 86_400_000)), created_at: nowMs,
    });
    await addMember(tx, inviter.id, id, false, nowMs);
    await addMember(tx, inviteeId, id, true, nowMs);
    return;
  }
  const root = await existingRow(tx, inviter.row_id);
  const locked = await tx.get('rows', root.id, { forUpdate: true });
  if (!locked || locked.merged_into_id !== null) throw new HttpError(409, 'ROW_CHANGED', 'Your friend’s Row just changed. Try again.');
  const sisters = await tx.find('rows', { sister_row_id: locked.id, merged_into_id: null });
  for (const row of [locked, ...sisters]) {
    const size = (await tx.find('row_members', { row_id: row.id, left_at: null })).length;
    const capacity = row.capacity + (row.kind === 'starter' ? 0 : AUCTION.row.guestSeats);
    if (size >= capacity) continue;
    await addMember(tx, inviteeId, row.id, true, nowMs);
    if (row.id !== locked.id) {
      await tx.insertIfAbsent('sister_row_invites', { account_id: inviteeId, row_id: locked.id, linked_at: nowMs });
    }
    return;
  }
  const id = deps.ids.next();
  await tx.insert('rows', {
    id, kind: 'sister', sister_row_id: locked.id, capacity: AUCTION.row.maxPlayers, utc_offset_bucket: locked.utc_offset_bucket,
    install_week: locked.install_week, created_at: nowMs,
  });
  await addMember(tx, inviteeId, id, true, nowMs);
  await tx.insert('sister_row_invites', { account_id: inviteeId, row_id: locked.id, linked_at: nowMs });
}

export async function claimFtue(deps: AppDeps, accountId: string, inviterCode?: string): Promise<FtueResult> {
  const now = deps.clock.now();
  return deps.store.transaction(async tx => {
    const [candidate] = inviterCode === undefined ? [] : await tx.find('accounts', { invite_code: inviterCode }, { limit: 1 });
    const ids = candidate ? [accountId, candidate.id] : [accountId];
    const { accounts } = await lockEconomyAccounts(tx, ids);
    const account = accounts.get(accountId)!;
    assertAccountActive(account);
    const prior = await tx.get('ftue_entitlements', accountId);
    if (prior) {
      if (inviterCode !== undefined) {
        const binding = await tx.get('referrals', accountId);
        if (!binding || binding.inviter_id !== candidate?.id) {
          throw new HttpError(409, 'REFERRAL_ALREADY_CLOSED', 'You can only add an invite code during the tutorial.');
        }
      }
      return receipt(prior.trophy_id, prior.welcome_mythic_seed_id, prior.accelerated_sprout_seed_id);
    }

    const inviter = candidate ? accounts.get(candidate.id) : undefined;
    if (inviterCode !== undefined && (!inviter || inviter.ejected_at !== null || inviter.deleted_at !== null)) {
      throw new HttpError(422, 'INVALID_REFERRAL', 'That invite code doesn’t work.');
    }
    if (inviter && linkedAccounts(account, inviter)) {
      throw new HttpError(422, 'INELIGIBLE_REFERRAL', 'You can’t use your own invite code.');
    }

    await addBed(tx, accountId, 3, now);
    await addBed(tx, accountId, 4, now);
    const trophyId = deps.ids.next();
    const txId = deps.ids.next();
    await tx.insert('trophies', {
      id: trophyId, account_id: accountId, species_id: 'ftue_starfruit', appraisal: ftue.appraisal,
      provenance: 'heirloom', tradeable: false, ladder_eligible: false, created_at: now,
    });
    if (inviter) {
      const binding = await tx.insertIfAbsent('referrals', {
        invitee_id: accountId, inviter_id: inviter.id, invitee_device_hash: account.device_key_hash, bound_at: now,
      });
      if (!binding) throw new HttpError(409, 'INELIGIBLE_REFERRAL', 'This account or device already used an invite.');
      await referralRow(tx, deps, inviter, accountId, now);
    }
    const mythic = await tx.insert('seed_inventory', {
      id: deps.ids.next(), account_id: accountId, species_id: 'sp_mythic_01', rarity: 'mythic',
      kind: 'flora', source: 'ftue_welcome_mythic', acquired_at: now,
    });
    const sprout = await tx.insert('seed_inventory', {
      id: deps.ids.next(), account_id: accountId, species_id: 'sp_common_01', rarity: 'common',
      kind: 'flora', source: 'ftue_accelerated_sprout', growth_override_ms: ftue.acceleratedGrowthMs, acquired_at: now,
    });
    await grantFirstFront(tx, deps, accountId, now);
    await applyPostings(tx, { txId, nowMs: now, reason: 'ftue' }, [
      ...suncoinGrant(accountId, 'issuance:ftue-harvest', ftue.harvestSuncoins),
      ...suncoinGrant(accountId, 'issuance:ftue-raid', ftue.raidSuncoins),
    ]);
    await applyPostings(tx, { txId: deps.ids.next(), nowMs: now, reason: 'ftue.welcome-hatch' }, [
      { account: 'issuance:ftue-welcome-hatch', currency: 'hatch_ticket', delta: -1 },
      { account: walletAccount(accountId), currency: 'hatch_ticket', delta: 1 },
    ]);
    await tx.insert('ftue_entitlements', {
      account_id: accountId, trophy_id: trophyId, claimed_at: now, tx_id: txId,
      welcome_mythic_seed_id: mythic.id, accelerated_sprout_seed_id: sprout.id,
    });
    const envelope = {
      account_id: accountId, cohort_id: account.cohort_id, ts_ms: now, config_version: deps.config.configVersion, tx_id: txId,
    };
    await writeTelemetry(tx, deps.ids, 'app', { ...envelope, event: 'tutorial_completed', balance_delta: [] });
    await writeTelemetry(tx, deps.ids, 'app', {
      ...envelope, event: 'currency_minted',
      balance_delta: [{ currency: 'suncoins', amount: ftue.harvestSuncoins + ftue.raidSuncoins }],
    });
    deferEvent(tx, deps.clock, { accountId, topic: 'ftue.claimed', payload: { trophyId } });
    return receipt(trophyId, mythic.id, sprout.id);
  });
}
