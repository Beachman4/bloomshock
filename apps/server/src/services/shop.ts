import { createHmac } from 'node:crypto';
import { BELL_JAR, bellJarPrice, ECONOMY, raidBeacon, SplitMix64 } from '@bloomshock/engine';
import { HttpError } from '../errors.js';
import { deferEvent } from '../deferred-events.js';
import { appendJob } from '../events.js';
import { provisional } from '../game-config.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { AccountsRow, BellJarReservationsRow, ShopEpochsRow, ShopPurchasesRow, ShopSlotsRow, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { presenceSince, wasOnline } from './presence.js';
import { currentSeason, requireSeason } from './seasons.js';
import { applyPostings, lockEconomyAccounts, walletAccount } from './wallet.js';

const hourMs = 3_600_000;
export const shopEpochMs = BELL_JAR.shopMinutes * 60_000;
const graceMs = BELL_JAR.graceSeconds * 1_000;
const supportKinds = ['copper_reed', 'mist_fern', 'canopy'] as const;
const bonusSlot = provisional.shop.slots.indexOf('bonus');
const voucherId = 'guild_voucher';

export function currentShopEpoch(now: number): number {
  return Math.floor(now / shopEpochMs);
}

function shopRandom(secret: string, id: number): SplitMix64 {
  const digest = createHmac('sha256', secret).update(String(id)).digest('hex');
  return new SplitMix64(BigInt('0x' + digest));
}

function bonusRarity(draw: number): ShopSlotsRow['rarity'] {
  if (draw < provisional.shop.bonusPrismaticProbability) return 'prismatic';
  if (draw < provisional.shop.bonusPrismaticProbability + provisional.shop.bonusMythicProbability) return 'mythic';
  return 'common';
}

function epochStockV1(secret: string, id: number): ShopSlotsRow[] {
  const rng = shopRandom(secret, id);
  const bonus = bonusRarity(rng.nextDouble());
  return provisional.shop.slots.map((slot, slot_id) => {
    const rarity = slot === 'bonus' ? bonus : slot === 'epic_or_titan' ? 'epic' : slot === 'support' ? 'common' : slot;
    const kind = slot === 'support' ? supportKinds[Math.floor(rng.nextDouble() * supportKinds.length)]! :
      slot === 'epic_or_titan' && rng.nextDouble() < provisional.shop.titanProbability ? 'titan' : 'flora';
    const species = kind === 'flora' ? 1 + Math.floor(rng.nextDouble() * provisional.shop.speciesPerRarity) : 0;
    const species_id = kind === 'flora' ? `sp_${rarity}_${String(species).padStart(2, '0')}` : kind;
    const base_price = kind === 'titan' ? ECONOMY.titanCost
      : kind !== 'flora' ? ECONOMY.seedClasses.support.cost
      : ECONOMY.seedClasses[rarity === 'prismatic' ? 'mythic' : rarity].cost;
    return { shop_epoch_id: id, slot_id, species_id, rarity, kind, base_price };
  });
}

const epochsPerHour = hourMs / shopEpochMs;
const eligibleRarities: ReadonlySet<ShopSlotsRow['rarity']> = new Set(BELL_JAR.eligibleRarities);

// A UTC hour owns all twelve restocks. Keep V1's per-epoch HMAC stream stable across migration.
export function resolveStockHourV1(secret: string, hour: number) {
  const first = hour * epochsPerHour;
  return Array.from({ length: epochsPerHour }, (_, offset) => epochStockV1(secret, first + offset));
}

function eligibleBonus(slots: readonly ShopSlotsRow[]) {
  return slots.find(slot => slot.slot_id === bonusSlot && eligibleRarities.has(slot.rarity));
}

function stock(secret: string, id: number) {
  return resolveStockHourV1(secret, Math.floor(id / epochsPerHour))[id % epochsPerHour]!;
}

function epochRow(id: number): ShopEpochsRow {
  return { id, starts_at: id * shopEpochMs, expires_at: (id + 1) * shopEpochMs };
}

function stockView(epoch: ShopEpochsRow, slots: readonly ShopSlotsRow[]) {
  return {
    shopEpochId: epoch.id, startsAtMs: epoch.starts_at, expiresAtMs: epoch.expires_at,
    slots: slots.map(slot => ({ slot: slot.slot_id, speciesId: slot.species_id, rarity: slot.rarity, kind: slot.kind, price: slot.base_price })),
  };
}

async function ensureShopEpoch(tx: Transaction, secret: string, id: number, resolved?: ShopSlotsRow[]) {
  const epoch = epochRow(id);
  if (await tx.insertIfAbsent('shop_epochs', epoch)) {
    for (const slot of resolved ?? stock(secret, id)) await tx.insert('shop_slots', slot);
  }
  return { epoch, slots: await tx.find('shop_slots', { shop_epoch_id: id }) };
}

export async function restockPeek(tx: Transaction, deps: AppDeps, now: number) {
  const { epoch, slots } = await ensureShopEpoch(tx, deps.config.serverSecret, currentShopEpoch(now) + 1);
  return stockView(epoch, slots);
}

export async function getShop(deps: AppDeps) {
  const id = currentShopEpoch(deps.clock.now());
  return deps.store.read(async tx => {
    const epoch = await tx.get('shop_epochs', id);
    return epoch ? stockView(epoch, await tx.find('shop_slots', { shop_epoch_id: id }))
      : stockView(epochRow(id), stock(deps.config.serverSecret, id));
  });
}

function quietWindow(account: AccountsRow, atMs: number,
  schedule: Pick<AccountsRow, 'quiet_start_minute' | 'quiet_duration_minutes' | 'quiet_offset_minutes'> = account): number | null {
  return raidBeacon({
    balance: 0, charges: 0, shields: 0, voluntaryHold: false,
  }, { owner: account.id, bedId: '', stacks: 0, suncoins: 0, releasedTransfers: 0 }, {
    offsetMinutes: schedule.quiet_offset_minutes,
    quiet: { startMinute: schedule.quiet_start_minute, durationMinutes: schedule.quiet_duration_minutes },
  }, atMs).overnightWindow;
}

function passPolicy(account: AccountsRow, atMs: number) {
  return (account.greenhouse_pass_until ?? 0) > atMs ? BELL_JAR.pass : BELL_JAR.free;
}

async function findPurchase(tx: Transaction, accountId: string, epochId: number, slot: number) {
  const [purchase] = await tx.find('shop_purchases', { account_id: accountId, shop_epoch_id: epochId, slot_id: slot }, { limit: 1 });
  return purchase;
}

async function pushReservation(tx: Transaction, deps: AppDeps, account: AccountsRow, slot: ShopSlotsRow,
  policy: typeof BELL_JAR.free | typeof BELL_JAR.pass, startsAt: number, expiresAt: number) {
  const where = { account_id: account.id, shop_epoch_id: slot.shop_epoch_id, slot_id: slot.slot_id };
  if ((await tx.find('bell_jar_reservations', where, { limit: 1 })).length ||
      await findPurchase(tx, account.id, slot.shop_epoch_id, slot.slot_id)) return;
  const active = await tx.find('bell_jar_reservations', { account_id: account.id, claimed_at: null, replaced_at: null }, {
    gt: { expires_at: startsAt }, lte: { reserved_at: startsAt }, orderBy: [['reserved_at', 'asc']],
  });
  const reservation = await tx.insert('bell_jar_reservations', {
    ...where, id: deps.ids.next(), locked_base_price: slot.base_price, reserved_at: startsAt, expires_at: expiresAt,
  });
  // A lapse alone preserves existing slots. An incoming drop can replace the oldest.
  if (active.length >= policy.slots) {
    await tx.update('bell_jar_reservations', active[0]!.id, { replaced_at: startsAt });
  }
  const now = deps.clock.now();
  if (expiresAt <= now) return;
  deferEvent(tx, deps.clock, {
    accountId: account.id, topic: 'belljar.reserved',
    payload: { reservationId: reservation.id, shopEpochId: slot.shop_epoch_id, slot: slot.slot_id, expiresAtMs: expiresAt },
  });
  const quiet = quietWindow(account, now);
  const availableAt = quiet === null ? now : quiet + account.quiet_duration_minutes * 60_000;
  if (availableAt < expiresAt) {
    await appendJob(tx, deps, {
      topic: 'push.bell_jar_catchup', dedupeKey: 'belljar:' + reservation.id, availableAt,
      payload: {
        accountId: account.id, reservationId: reservation.id, shop_epoch_id: slot.shop_epoch_id, seed_id: slot.species_id,
        price: bellJarPrice(slot.base_price), expires_at_ms: expiresAt,
      },
    });
  }
}

export async function reconcileBellJar(tx: Transaction, deps: AppDeps, account: AccountsRow): Promise<boolean> {
  const now = deps.clock.now();
  const season = await currentSeason(tx, now);
  if (!season && (await tx.find('seasons', {}, { limit: 1 })).length) return false;
  const earliest = Math.max(account.created_at, now - BELL_JAR.pass.expiryHours * hourMs);
  const intervals = await presenceSince(tx, account.id, earliest);
  const schedules = await tx.find('quiet_hours_history', { account_id: account.id }, { gt: { replaced_at: earliest } });
  const entitlements = await tx.find('entitlements', { account_id: account.id, kind: 'greenhouse_pass' }, {
    gt: { expires_at: earliest }, lte: { granted_at: now },
  });
  const firstEpoch = Math.ceil(Math.max(earliest, season?.starts_at ?? 0) / shopEpochMs);
  let hour: ShopSlotsRow[][] | undefined;
  for (let id = firstEpoch; id <= currentShopEpoch(now); id++) {
    const startsAt = id * shopEpochMs;
    const hasPass = entitlements.length > 0
      ? entitlements.some(grant => grant.granted_at <= startsAt && (grant.expires_at ?? 0) > startsAt &&
        (grant.revoked_at ?? Infinity) > startsAt)
      : passPolicy(account, startsAt) === BELL_JAR.pass;
    const policy = hasPass ? BELL_JAR.pass : BELL_JAR.free;
    const expiresAt = Math.min(season?.resets_at ?? Infinity, startsAt + policy.expiryHours * hourMs);
    const schedule = schedules.find(prior => prior.replaced_at > startsAt);
    if (wasOnline(account, intervals, startsAt) && quietWindow(account, startsAt, schedule) === null) continue;
    const offset = id % epochsPerHour;
    if (hour?.[offset]?.[0]?.shop_epoch_id !== id) hour = resolveStockHourV1(deps.config.serverSecret, Math.floor(id / epochsPerHour));
    const resolved = hour[offset]!;
    if (!eligibleBonus(resolved)) continue;
    const { slots } = await ensureShopEpoch(tx, deps.config.serverSecret, id, resolved);
    const slot = eligibleBonus(slots);
    if (slot) await pushReservation(tx, deps, account, slot, policy, startsAt, expiresAt);
  }
  return true;
}

function receipt(purchase: ShopPurchasesRow) {
  return {
    purchaseId: purchase.id, shopEpochId: purchase.shop_epoch_id, slot: purchase.slot_id,
    seedId: purchase.seed_id, price: purchase.paid_suncoins, source: purchase.source, purchasedAtMs: purchase.purchased_at,
  };
}

async function buy(tx: Transaction, deps: AppDeps, account: AccountsRow, slot: ShopSlotsRow,
  price: number, useVoucher: boolean, reservation?: BellJarReservationsRow) {
  const accountId = account.id;
  const now = deps.clock.now();
  const wallet = await tx.get('wallets', accountId);
  if (!wallet || wallet.suncoins < price) throw new HttpError(409, 'INSUFFICIENT_SUNCOINS', 'You need more Suncoins.');
  if (useVoucher) {
    const vouchers = await tx.find('item_inventory', {
      account_id: accountId, item_id: voucherId, redeemed_at: null, revoked_at: null,
    }, { gt: { quantity: 0 }, orderBy: [['acquired_at', 'asc']], limit: 1, forUpdate: true });
    const voucher = vouchers[0];
    if (!voucher) throw new HttpError(409, 'VOUCHER_UNAVAILABLE', 'You do not have a Guild Voucher.');
    await tx.update('item_inventory', voucher.id, voucher.quantity === 1 ? { redeemed_at: now } : { quantity: voucher.quantity - 1 });
  }
  const id = deps.ids.next();
  const source = reservation ? 'bell_jar' : 'live';
  const seed = await tx.insert('seed_inventory', {
    id: deps.ids.next(), account_id: accountId, species_id: slot.species_id, rarity: slot.rarity, kind: slot.kind,
    buy_price: price, source, acquired_at: now,
  });
  const purchase = await tx.insert('shop_purchases', {
    id, account_id: accountId, shop_epoch_id: slot.shop_epoch_id, slot_id: slot.slot_id, seed_id: seed.id,
    paid_suncoins: price, source, purchased_at: now,
  });
  const [existing] = reservation ? [reservation] : await tx.find('bell_jar_reservations', {
    account_id: accountId, shop_epoch_id: slot.shop_epoch_id, slot_id: slot.slot_id,
  }, { limit: 1 });
  if (existing) await tx.update('bell_jar_reservations', existing.id, { claimed_at: now });
  await applyPostings(tx, { txId: id, nowMs: now, reason: 'shop.purchase' }, [
    { account: walletAccount(accountId), currency: 'suncoins', delta: -price },
    { account: 'burn:seed-shop', currency: 'suncoins', delta: price },
    ...(useVoucher ? [
      { account: 'inventory:' + accountId, currency: 'guild_voucher', delta: -1 } as const,
      { account: 'burn:seed-shop', currency: 'guild_voucher', delta: 1 } as const,
    ] : []),
  ]);
  await writeTelemetry(tx, deps.ids, 'app', {
    account_id: accountId, cohort_id: account.cohort_id, ts_ms: now, config_version: deps.config.configVersion, tx_id: id,
    event: 'currency_burned', properties: {}, balance_delta: [
      { currency: 'suncoins', amount: -price }, ...(useVoucher ? [{ currency: 'guild_voucher', amount: -1 } as const] : []),
    ],
  });
  const result = receipt(purchase);
  deferEvent(tx, deps.clock, { accountId, topic: 'shop.purchased', payload: result });
  return result;
}

export async function buyShop(deps: AppDeps, accountId: string, epochId: number, slotId: number) {
  return deps.store.transaction(async tx => {
    const { accounts } = await lockEconomyAccounts(tx, [accountId]);
    const prior = await findPurchase(tx, accountId, epochId, slotId);
    if (prior) return receipt(prior);
    const now = deps.clock.now();
    const active = currentShopEpoch(now);
    if (epochId !== active && (epochId !== active - 1 || now > epochRow(epochId).expires_at + graceMs)) {
      throw new HttpError(409, 'SHOP_EPOCH_EXPIRED', 'Too late! The shop just restocked.');
    }
    const account = accounts.get(accountId)!;
    await reconcileBellJar(tx, deps, account);
    const { slots } = await ensureShopEpoch(tx, deps.config.serverSecret, epochId);
    const slot = slots.find(candidate => candidate.slot_id === slotId);
    if (!slot) throw new HttpError(404, 'SLOT_NOT_FOUND', 'That seed isn’t in the shop.');
    return buy(tx, deps, account, slot, slot.base_price, false);
  });
}

export async function getBellJar(deps: AppDeps, accountId: string) {
  return deps.store.transaction(async tx => {
    const { accounts } = await lockEconomyAccounts(tx, [accountId]);
    const account = accounts.get(accountId)!;
    const active = await reconcileBellJar(tx, deps, account);
    const now = deps.clock.now();
    if (!active) return { slots: passPolicy(account, now).slots, reservations: [] };
    const rows = await tx.find('bell_jar_reservations', { account_id: accountId, claimed_at: null, replaced_at: null }, {
      gt: { expires_at: now }, orderBy: [['reserved_at', 'asc']],
    });
    const reservations = await Promise.all(rows.map(async row => {
      const slot = await tx.get('shop_slots', { shop_epoch_id: row.shop_epoch_id, slot_id: row.slot_id });
      if (!slot) throw new StoreError('constraint');
      return {
        reservationId: row.id, shopEpochId: row.shop_epoch_id, slot: row.slot_id, speciesId: slot.species_id,
        rarity: slot.rarity, kind: slot.kind, expiresAtMs: row.expires_at, lockedBasePrice: row.locked_base_price,
        price: bellJarPrice(row.locked_base_price), voucherPrice: bellJarPrice(row.locked_base_price, true),
      };
    }));
    return { slots: passPolicy(account, now).slots, reservations };
  });
}

export async function buyBellJar(deps: AppDeps, accountId: string, id: string, useVoucher: boolean) {
  return deps.store.transaction(async tx => {
    const { accounts } = await lockEconomyAccounts(tx, [accountId]);
    const account = accounts.get(accountId)!;
    const original = await tx.get('bell_jar_reservations', id);
    if (!original || original.account_id !== accountId) throw new HttpError(404, 'RESERVATION_NOT_FOUND', 'We couldn’t find that saved seed.');
    const prior = await findPurchase(tx, accountId, original.shop_epoch_id, original.slot_id);
    if (prior) return receipt(prior);
    if (!await reconcileBellJar(tx, deps, account)) await requireSeason(tx, deps.clock.now());
    const row = await tx.get('bell_jar_reservations', id, { forUpdate: true });
    if (!row || row.replaced_at !== null || row.claimed_at !== null || row.expires_at <= deps.clock.now()) {
      throw new HttpError(409, 'RESERVATION_EXPIRED', 'That saved seed is gone.');
    }
    const slot = await tx.get('shop_slots', { shop_epoch_id: row.shop_epoch_id, slot_id: row.slot_id });
    if (!slot) throw new StoreError('constraint');
    if (!eligibleBonus([slot])) throw new HttpError(409, 'RESERVATION_EXPIRED', 'That saved seed is gone.');
    return buy(tx, deps, account, slot, bellJarPrice(row.locked_base_price, useVoucher), useVoucher, row);
  });
}

const sweepPageSize = 100;

export const shopJobs: readonly PeriodicJob[] = [
  {
    name: 'shop-epoch', intervalMs: 1_000,
    async run(deps) {
      const id = currentShopEpoch(deps.clock.now());
      await deps.store.transaction(async tx => {
        const { epoch, slots } = await ensureShopEpoch(tx, deps.config.serverSecret, id);
        if (await tx.insertIfAbsent('shop_announcements', { epoch_id: id })) {
          deferEvent(tx, deps.clock, { topic: 'shop.epoch', payload: stockView(epoch, slots) });
          const prismatic = slots.find(slot => slot.rarity === 'prismatic');
          if (prismatic) await appendJob(tx, deps, {
            topic: 'push.prismatic_drops', dedupeKey: 'prismatic:' + id, payload: {
              shop_epoch_id: id, seed_id: prismatic.species_id, price: prismatic.base_price, expires_at_ms: epoch.expires_at,
            },
          });
        }
      });
    },
  },
  {
    name: 'bell-jar', intervalMs: 1_000,
    async run(deps) {
      const id = currentShopEpoch(deps.clock.now() - graceMs);
      const sweep = await deps.store.transaction(async tx => {
        const resolved = id >= 0 ? stock(deps.config.serverSecret, id) : undefined;
        if (resolved && eligibleBonus(resolved)) {
          const { slots } = await ensureShopEpoch(tx, deps.config.serverSecret, id, resolved);
          if (eligibleBonus(slots)) {
            await tx.insertIfAbsent('bell_jar_sweeps', { epoch_id: id });
          }
        }
        const earliest = currentShopEpoch(deps.clock.now() - BELL_JAR.pass.expiryHours * hourMs);
        return (await tx.find('bell_jar_sweeps', { finished: false }, { gt: { epoch_id: earliest }, limit: 1 }))[0];
      });
      if (!sweep || sweep.finished) return;
      const page = await deps.store.read(tx => tx.find('accounts', { ejected_at: null, deleted_at: null }, {
        ...(sweep.last_account_id === null ? {} : { gt: { id: sweep.last_account_id } }),
        lte: { created_at: sweep.epoch_id * shopEpochMs }, limit: sweepPageSize,
      }));
      for (const { id: accountId } of page) {
        await deps.store.transaction(async tx => {
          const { accounts } = await lockEconomyAccounts(tx, [accountId]);
          await reconcileBellJar(tx, deps, accounts.get(accountId)!);
        });
      }
      await deps.store.transaction(async tx => {
        const current = await tx.get('bell_jar_sweeps', sweep.epoch_id, { forUpdate: true });
        if (!current || current.last_account_id !== sweep.last_account_id) return;
        await tx.update('bell_jar_sweeps', sweep.epoch_id, {
          last_account_id: page.at(-1)?.id ?? sweep.last_account_id, finished: page.length < sweepPageSize,
        });
      });
    },
  },
];
