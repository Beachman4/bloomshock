import { AUCTION, SKU_REGISTRY } from '@bloomshock/engine';
import { requireHandle } from '../auth.js';
import { HttpError } from '../errors.js';
import { appendEvent, appendJob } from '../events.js';
import { provisional } from '../game-config.js';
import { withIdempotency } from '../idempotency.js';
import type { PeriodicJob } from '../jobs.js';
import { checkVisibleString, containsProfanity } from '../moderation/filter.js';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, GuildStormSlotReservationsRow, PurchasesRow, RowsRow, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { isBlocked } from './moderation.js';
import { dayMs } from './raid-state.js';
import { applyPostings, lockEconomyAccounts, walletAccount } from './wallet.js';

const totemSkus = ['bs_totem_1999', 'bs_totem_4999', 'bs_totem_9999'] as const;
export type TotemSku = typeof totemSkus[number];
export const isTotemSku = (sku: string): sku is TotemSku => totemSkus.some(value => value === sku);
const rowUnlockMs = 2 * dayMs;
const monumentSku = 'bs_totem_9999';
const maximumTier = SKU_REGISTRY[monumentSku].monument.maxTier;

function unavailable(message: string): never {
  throw new HttpError(409, 'MEMBERSHIP_UNAVAILABLE', message);
}

async function requireRowAccess(tx: Transaction, account: AccountsRow, now: number) {
  const referral = await tx.get('referrals', account.id);
  if (now < account.created_at + rowUnlockMs && !referral) unavailable('Conservatory Rows unlock on Day 2.');
}

async function enrollRow(tx: Transaction, accountId: string, row: RowsRow, now: number) {
  const members = await tx.find('row_members', { row_id: row.id, left_at: null });
  if (members.length >= row.capacity + (row.kind === 'starter' ? 0 : AUCTION.row.guestSeats) ||
      members.filter(member => !member.guest).length >= row.capacity ||
      row.merged_into_id !== null || row.kind === 'starter') return false;
  for (const member of members) if (await isBlocked(tx, accountId, member.account_id)) return false;
  const [prior] = await tx.find('row_members', { row_id: row.id, account_id: accountId }, {
    orderBy: [['joined_at', 'desc']], limit: 1,
  });
  await tx.insert('row_members', { row_id: row.id, account_id: accountId, joined_at: prior ? Math.max(now, prior.joined_at + 1) : now });
  await tx.update('accounts', accountId, { row_id: row.id });
  return true;
}

export async function rowMembership(deps: AppDeps, actor: AccountsRow, action: 'create' | 'join' | 'leave', id?: string) {
  requireHandle(actor);
  return deps.store.transaction(async tx => {
    const { accounts } = await lockEconomyAccounts(tx, [actor.id]);
    const account = accounts.get(actor.id)!;
    const now = deps.clock.now();
    if (action === 'leave') {
      if (!account.row_id) return { rowId: null };
      const [membership] = await tx.find('row_members', { account_id: actor.id, row_id: account.row_id, left_at: null });
      if (membership) {
        await tx.get('rows', membership.row_id, { forUpdate: true });
        await tx.update('row_members', {
          account_id: actor.id, row_id: membership.row_id, joined_at: membership.joined_at,
        }, { left_at: now });
      }
      await tx.update('accounts', actor.id, { row_id: null });
      return { rowId: null };
    }

    if (account.row_id) {
      if (id && id !== account.row_id) unavailable('Leave your current Row before joining another.');
      return { rowId: account.row_id };
    }
    await requireRowAccess(tx, account, now);
    const utc_offset_bucket = account.utc_offset_minutes;
    const install_week = Math.floor(account.created_at / (7 * dayMs));
    const matches = id ? [id] : action === 'join'
      ? (await tx.find('rows', { kind: 'standard', utc_offset_bucket, install_week, merged_into_id: null })).map(row => row.id)
      : [];
    for (const rowId of matches) {
      const row = await tx.get('rows', rowId, { forUpdate: true });
      if (row && await enrollRow(tx, actor.id, row, now)) return { rowId };
    }
    if (id) unavailable('You can’t join this Row. It may be full.');
    const row = await tx.insert('rows', {
      id: deps.ids.next(), kind: 'standard', capacity: AUCTION.row.maxPlayers, utc_offset_bucket, install_week, created_at: now,
    });
    await enrollRow(tx, actor.id, row, now);
    return { rowId: row.id };
  });
}

export async function leaveGuildMembership(tx: Transaction, guildId: string, accountId: string, now: number) {
  await tx.get('guilds', guildId, { forUpdate: true });
  const members = await tx.find('guild_members', { guild_id: guildId, left_at: null }, { orderBy: [['joined_at', 'asc']] });
  const exiting = members.find(member => member.account_id === accountId);
  if (!exiting) return;
  await tx.update('guild_members', { guild_id: guildId, account_id: accountId, joined_at: exiting.joined_at }, { left_at: now });
  const successor = exiting.role === 'owner' && members.find(member => member.account_id !== accountId);
  if (successor) await tx.update('guild_members', {
    guild_id: guildId, account_id: successor.account_id, joined_at: successor.joined_at,
  }, { role: 'owner' });
}

export async function guildMembership(deps: AppDeps, actor: AccountsRow, input:
  { action: 'create'; name: string } | { action: 'join'; guildId: string } | { action: 'leave' },
) {
  requireHandle(actor);
  if (input.action === 'create') checkVisibleString(input.name);
  return deps.store.transaction(async tx => {
    const { accounts } = await lockEconomyAccounts(tx, [actor.id]);
    const account = accounts.get(actor.id)!;
    const now = deps.clock.now();

    if (input.action === 'leave') {
      if (!account.guild_id) return { guildId: null };
      await leaveGuildMembership(tx, account.guild_id, actor.id, now);
      await tx.update('accounts', actor.id, { guild_id: null });
      return { guildId: null };
    }

    if (!account.row_id) unavailable('Join a Conservatory Row first.');
    if (account.guild_id) {
      if (input.action === 'join' && account.guild_id === input.guildId) return { guildId: account.guild_id };
      unavailable('Leave your current guild before joining another.');
    }
    const guild = input.action === 'create'
      ? await tx.insert('guilds', { id: deps.ids.next(), name: input.name, created_at: now })
      : await tx.get('guilds', input.guildId, { forUpdate: true });
    if (!guild) unavailable('This guild is unavailable.');
    const members = await tx.find('guild_members', { guild_id: guild.id, left_at: null });
    if (members.length >= AUCTION.guild.maxPlayers) unavailable('This guild is full.');
    for (const member of members) if (await isBlocked(tx, member.account_id, actor.id)) unavailable('This guild is unavailable.');

    const [prior] = await tx.find('guild_members', { guild_id: guild.id, account_id: actor.id }, { orderBy: [['joined_at', 'desc']], limit: 1 });
    const joinedAt = prior ? Math.max(now, prior.joined_at + 1) : now;
    await tx.insert('guild_members', {
      guild_id: guild.id, account_id: actor.id, joined_at: joinedAt, role: members.length ? 'member' : 'owner',
    });
    await tx.update('accounts', actor.id, { guild_id: guild.id });
    return { guildId: guild.id };
  });
}

function stormView(row: GuildStormSlotReservationsRow) {
  if (!isTotemSku(row.sku_id)) throw new Error('Invalid totem reservation SKU.');
  const sku = SKU_REGISTRY[row.sku_id];
  return {
    reservationId: row.id, sku: row.sku_id, guildId: row.guild_id, status: row.status, expiresAtMs: row.expires_at,
    sponsorshipOnly: row.sponsorship_only, activeUntilMs: row.active_until, weather: sku.entitlements.weather,
    ...(row.sponsorship_only ? { disclosure: 'Your guild monument is already at Tier 10, the highest. This adds a dated Honor Roll engraving.' } : {}),
  };
}

async function releaseDueSlots(tx: Transaction, guildId: string, now: number) {
  for (const row of await tx.find('guild_storm_slot_reservations', { guild_id: guildId, status: 'reserved' }, { lte: { expires_at: now } })) {
    await tx.update('guild_storm_slot_reservations', row.id, { status: 'expired' });
  }
  for (const row of await tx.find('guild_storm_slot_reservations', { guild_id: guildId, status: 'active' }, { lte: { active_until: now } })) {
    await tx.update('guild_storm_slot_reservations', row.id, { status: 'fulfilled' });
  }
}

export async function reserveGuildStorm(deps: AppDeps, actor: AccountsRow, sku: TotemSku, key: string) {
  requireHandle(actor);
  return deps.store.transaction(async tx => {
    const { accounts } = await lockEconomyAccounts(tx, [actor.id]);
    const account = accounts.get(actor.id)!;
    const now = deps.clock.now();
    return withIdempotency(tx, { accountId: actor.id, scope: 'guild.storm.reserve', key, body: { sku }, nowMs: now }, async () => {
      if (!account.guild_id) unavailable('Join a guild to call a storm.');
      const guildId = account.guild_id;
      await tx.get('guilds', guildId, { forUpdate: true });
      await releaseDueSlots(tx, guildId, now);
      const [reservation] = await tx.find('guild_storm_slot_reservations', { guild_id: guildId, status: 'reserved' }, { limit: 1 });
      if (reservation && reservation.sponsor_id === actor.id && reservation.sku_id === sku) {
        return { status: 200, body: stormView(reservation) };
      }
      const [active] = await tx.find('guild_storm_slot_reservations', { guild_id: guildId, status: 'active' }, { limit: 1 });
      if (reservation || active) throw new HttpError(409, 'GUILD_STORM_SLOT_TAKEN', 'Your guild already has a storm on the way.');
      const tier = (await tx.get('guild_monuments', guildId))?.tier ?? 0;
      const row = await tx.insert('guild_storm_slot_reservations', {
        id: deps.ids.next(), guild_id: guildId, sponsor_id: actor.id, sku_id: sku, slot_at: now,
        status: 'reserved', created_at: now, expires_at: now + provisional.guildStormReservationMs,
        sponsorship_only: sku === monumentSku && tier >= maximumTier,
      });
      return { status: 200, body: stormView(row) };
    });
  });
}

export interface GuildStormPurchase {
  readonly accountId: string;
  readonly sku: string;
  readonly transactionId: string;
  readonly reservationId: string;
}

interface WebhookPurchase {
  readonly accountId: string;
  readonly skuId: string;
  readonly purchaseId: string;
  readonly purchasedAtMs: number;
}

async function applyGuildStorm(
  tx: Transaction, deps: AppDeps, purchase: PurchasesRow, sku: TotemSku, reservationId: string | undefined,
  applyFallback: boolean,
) {
  const accountId = purchase.account_id;
  const { accounts, wallets } = await lockEconomyAccounts(tx, [accountId]);
  const account = accounts.get(accountId)!;
  const now = deps.clock.now();
  const [applied] = await tx.find('guild_storm_slot_reservations', { purchase_id: purchase.id }, { limit: 1 });
  if (applied) return { status: 'activated' as const, reservation: stormView(applied) };
  const fallbackAmount = SKU_REGISTRY[sku].fulfillmentFailure.dewdrops.amount;
  if (purchase.purchased_dewdrops > 0) return { status: 'fallback' as const, purchasedDewdrops: purchase.purchased_dewdrops };

  // With a store callback that has no reservation metadata, only the unique eligible reservation can bind the purchase.
  const candidates = reservationId ? [await tx.get('guild_storm_slot_reservations', reservationId)] :
    await tx.find('guild_storm_slot_reservations', { sponsor_id: accountId, sku_id: sku, status: 'reserved' }, {
      lte: { created_at: purchase.purchased_at }, gt: { expires_at: purchase.purchased_at }, limit: 2,
    });
  const candidate = candidates.length === 1 ? candidates[0] : undefined;
  if (candidate && candidate.sponsor_id === accountId && candidate.sku_id === sku && candidate.guild_id === account.guild_id) {
    await tx.get('guilds', candidate.guild_id, { forUpdate: true });
    const live = await tx.get('guild_storm_slot_reservations', candidate.id, { forUpdate: true });
    const monument = await tx.get('guild_monuments', candidate.guild_id);
    const atCap = sku === monumentSku && (monument?.tier ?? 0) >= maximumTier;
    const sponsor = account.handle;
    if (live && live.status === 'reserved' && live.created_at <= purchase.purchased_at && live.expires_at > purchase.purchased_at &&
        live.expires_at > now && live.sponsorship_only === atCap && account.ejected_at === null && sponsor && !containsProfanity(sponsor)) {
      const item = SKU_REGISTRY[sku];
      const activeUntil = now + item.entitlements.durationMinutes * 60_000;
      const row = await tx.update('guild_storm_slot_reservations', live.id, {
        status: 'active', purchase_id: purchase.id, active_until: activeUntil,
      });
      if (sku === monumentSku) {
        const tier = Math.min(maximumTier, (monument?.tier ?? 0) + 1);
        if (!monument) await tx.insert('guild_monuments', { guild_id: live.guild_id, tier, updated_at: now });
        else if (!atCap) await tx.update('guild_monuments', live.guild_id, { tier, updated_at: now });
        await tx.insert('guild_monument_honor_roll', {
          id: deps.ids.next(), guild_id: live.guild_id, sponsor_id: accountId, sponsor_handle: sponsor,
          purchase_id: purchase.id, tier, sponsorship_only: atCap, engraved_at: now,
        });
      } else {
        await tx.insert('entitlements', {
          id: deps.ids.next(), account_id: accountId, purchase_id: purchase.id, kind: 'guild_storm_cosmetic',
          item_id: item.entitlements.cosmetic, quantity: 1, granted_at: now, permanent: true,
        });
      }
      await tx.insert('entitlements', {
        id: deps.ids.next(), account_id: accountId, purchase_id: purchase.id, kind: 'guild_storm_crafting',
        item_id: item.entitlements.craftingReward, quantity: 1, granted_at: now, permanent: true,
      });
      await appendEvent(tx, deps.clock, { accountId, topic: 'guild.storm-activated', payload: stormView(row) });
      const members = await tx.find('guild_members', { guild_id: row.guild_id, left_at: null });
      await appendJob(tx, deps, {
        topic: 'push.guild_totems', dedupeKey: 'guild-storm:' + row.id,
        payload: { accountIds: members.map(member => member.account_id), guildId: row.guild_id,
          reservationId: row.id, expiresAtMs: activeUntil, weather: item.entitlements.weather },
      });
      await writeTelemetry(tx, deps.ids, 'app', {
        account_id: accountId, cohort_id: account.cohort_id, ts_ms: now, config_version: deps.config.configVersion,
        tx_id: deps.ids.next(), event: 'guild_storm_activated', properties: { guild_id: row.guild_id, sku_id: sku },
        balance_delta: [],
      });
      return { status: 'activated' as const, reservation: stormView(row) };
    }
  }

  if (applyFallback) {
    const wallet = wallets.get(accountId)!;
    const repayment = Math.min(wallet.purchased_debt, fallbackAmount);
    const credit = fallbackAmount - repayment;
    const owner = walletAccount(accountId);
    await applyPostings(tx, { txId: deps.ids.next(), nowMs: now, reason: 'guild.storm-fallback' }, [
      ...(credit ? [
        { account: 'system:revenuecat', currency: 'dewdrops' as const, subledger: 'purchased' as const, delta: -credit },
        { account: owner, currency: 'dewdrops' as const, subledger: 'purchased' as const, delta: credit },
      ] : []),
      ...(repayment ? [
        { account: 'system:revenuecat', currency: 'purchased_debt' as const, delta: repayment },
        { account: owner, currency: 'purchased_debt' as const, delta: -repayment },
      ] : []),
    ]);
    await tx.update('purchases', purchase.id, { purchased_dewdrops: fallbackAmount });
  }
  return { status: 'fallback' as const, purchasedDewdrops: fallbackAmount };
}

async function verifiedStormPurchase(tx: Transaction, deps: AppDeps, input: GuildStormPurchase) {
  await lockEconomyAccounts(tx, [input.accountId]);
  const [purchase, ...others] = await tx.find('purchases', {
    account_id: input.accountId, sku_id: input.sku, store_transaction_id: input.transactionId, status: 'verified',
  }, { limit: 2 });
  if (!purchase || others.length || !isTotemSku(purchase.sku_id)) {
    throw new HttpError(409, 'GUILD_STORM_PURCHASE_REQUIRED', 'We couldn’t confirm that purchase yet. Try again in a moment.');
  }
  return applyGuildStorm(tx, deps, purchase, purchase.sku_id, input.reservationId, true);
}

export function fulfillGuildStorm(tx: Transaction, deps: AppDeps, input: GuildStormPurchase): ReturnType<typeof verifiedStormPurchase>;
export function fulfillGuildStorm(tx: Transaction, deps: AppDeps, input: WebhookPurchase): Promise<boolean>;
export async function fulfillGuildStorm(tx: Transaction, deps: AppDeps, input: GuildStormPurchase | WebhookPurchase) {
  if ('transactionId' in input) return verifiedStormPurchase(tx, deps, input);
  const purchase = await tx.get('purchases', input.purchaseId);
  if (!purchase || purchase.account_id !== input.accountId || purchase.sku_id !== input.skuId ||
      purchase.purchased_at !== input.purchasedAtMs || purchase.status !== 'verified' || !isTotemSku(purchase.sku_id)) return false;
  return (await applyGuildStorm(tx, deps, purchase, purchase.sku_id, undefined, false)).status === 'activated';
}

export async function activateGuildStorm(deps: AppDeps, actor: AccountsRow, input: Omit<GuildStormPurchase, 'accountId'>) {
  requireHandle(actor);
  return deps.store.transaction(tx => fulfillGuildStorm(tx, deps, { ...input, accountId: actor.id }));
}

async function sweepGuild(deps: AppDeps) {
  const now = deps.clock.now();
  const due = await deps.store.read(async tx => [
    ...await tx.find('guild_storm_slot_reservations', { status: 'reserved' }, { lte: { expires_at: now }, limit: 100 }),
    ...await tx.find('guild_storm_slot_reservations', { status: 'active' }, { lte: { active_until: now }, limit: 100 }),
  ]);
  for (const guildId of new Set(due.map(row => row.guild_id))) {
    await deps.store.transaction(async tx => {
      await tx.get('guilds', guildId, { forUpdate: true });
      await releaseDueSlots(tx, guildId, now);
    });
  }

  const mature = await deps.store.read(tx => tx.find('rows', { kind: 'starter', merged_into_id: null }, {
    lte: { created_at: now - rowUnlockMs }, limit: 100,
  }));
  for (const row of mature) {
    await deps.store.transaction(async tx => {
      const members = await tx.find('row_members', { row_id: row.id, left_at: null });
      const sister = await tx.find('rows', { sister_row_id: row.id, merged_into_id: null }, { limit: 1 });
      const match = sister.length ? undefined : await compatibleRow(tx, row, members.length);
      const { accounts } = await lockEconomyAccounts(tx, members.map(member => member.account_id));
      const locked = new Map<string, RowsRow>();
      for (const rowId of (match ? [row.id, match.id] : [row.id]).sort()) {
        const current = await tx.get('rows', rowId, { forUpdate: true });
        if (current) locked.set(rowId, current);
      }
      const live = locked.get(row.id);
      if (!live || live.kind !== 'starter' || live.merged_into_id !== null) return;
      const current = await tx.find('row_members', { row_id: row.id, left_at: null });
      if (current.some(member => !accounts.has(member.account_id))) {
        throw Object.assign(new Error('Row members changed while acquiring account locks.'), { code: '40001' });
      }
      const target = match && locked.get(match.id);
      if (target?.kind === 'standard' && target.merged_into_id === null &&
          !(await tx.find('rows', { sister_row_id: row.id, merged_into_id: null }, { limit: 1 })).length) {
        const existing = await tx.find('row_members', { row_id: target.id, left_at: null });
        const regular = existing.filter(member => !member.guest).length;
        let blocked = false;
        for (const member of current) {
          for (const other of [...existing, ...current]) {
            if (member.account_id !== other.account_id && await isBlocked(tx, member.account_id, other.account_id)) blocked = true;
          }
        }
        if (!blocked && existing.length + current.length >= AUCTION.row.minPlayers &&
            existing.length + current.length <= target.capacity + AUCTION.row.guestSeats &&
            regular + current.length <= target.capacity) {
          for (const member of current) {
            await tx.update('row_members', {
              row_id: row.id, account_id: member.account_id, joined_at: member.joined_at,
            }, { left_at: now });
            if (!await enrollRow(tx, member.account_id, target, now)) {
              throw Object.assign(new Error('The target Row changed during the merge.'), { code: '40001' });
            }
          }
          await tx.update('rows', row.id, { merged_into_id: target.id });
          return;
        }
      }

      // Keep an existing group and its sister links together when there is no compatible full match.
      if (current.length < AUCTION.row.minPlayers) return;
      await tx.update('rows', row.id, { kind: 'standard', capacity: AUCTION.row.maxPlayers });
      for (const member of current) if (member.guest) {
        await tx.update('row_members', { row_id: row.id, account_id: member.account_id, joined_at: member.joined_at }, { guest: false });
      }
    });
  }
}

async function compatibleRow(tx: Transaction, starter: RowsRow, moving: number) {
  const candidates = await tx.find('rows', {
    kind: 'standard', merged_into_id: null, install_week: starter.install_week, utc_offset_bucket: starter.utc_offset_bucket,
  }, { orderBy: [['created_at', 'asc']] });
  for (const candidate of candidates) {
    const members = await tx.find('row_members', { row_id: candidate.id, left_at: null });
    if (members.length + moving >= AUCTION.row.minPlayers &&
        members.length + moving <= candidate.capacity + AUCTION.row.guestSeats &&
        members.filter(member => !member.guest).length + moving <= candidate.capacity) return candidate;
  }
}

export const guildJobs: readonly PeriodicJob[] = [{ name: 'guild-sweep', intervalMs: 10_000, run: sweepGuild }];

