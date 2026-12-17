import { ECONOMY, SKU_REGISTRY, utcDay } from '@bloomshock/engine';
import type { SkuId } from '@bloomshock/engine';
import type { BalanceDelta } from '@bloomshock/telemetry';
import { assertAccountActive } from '../auth.js';
import { HttpError } from '../errors.js';
import { appendJob } from '../events.js';
import { withIdempotency } from '../idempotency.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import type { Json, PurchasesRow, Transaction, WalletsRow } from '../store/index.js';
import type { PurchaseStore } from '../store/tables/definition.js';
import { writeTelemetry } from '../telemetry.js';
import { fulfillGuildStorm } from './guild.js';
import { applyPostings, lockEconomyAccounts, walletAccount } from './wallet.js';
import type { WalletPosting } from './wallet.js';

const purchaseTypes = new Set(['INITIAL_PURCHASE', 'NON_RENEWING_PURCHASE', 'RENEWAL']);
const refundTypes = new Set(['REFUND', 'CHARGEBACK']);
const passSku = 'bs_gh_pass_999';
const seasonSku = 'bs_season_1499';

export interface RevenueCatEvent {
  id: string;
  type: string;
  app_user_id?: string;
  product_id?: string;
  store?: string;
  transaction_id?: string;
  environment?: 'PRODUCTION' | 'SANDBOX';
  purchased_at_ms?: number;
  expiration_at_ms?: number | null;
  event_timestamp_ms?: number;
  cancel_reason?: string | null;
  quantity?: number;
}

type EventKind = 'purchase' | 'refund' | 'expiry' | 'ignored';

function eventKind(event: RevenueCatEvent): EventKind {
  if (purchaseTypes.has(event.type)) return 'purchase';
  if (refundTypes.has(event.type) || (event.type === 'CANCELLATION' &&
    (event.cancel_reason === 'CUSTOMER_SUPPORT' || event.cancel_reason === 'CHARGEBACK'))) return 'refund';
  return event.type === 'EXPIRATION' ? 'expiry' : 'ignored';
}

function storeName(store: string | undefined): PurchaseStore | undefined {
  if (store === 'APP_STORE') return 'apple';
  if (store === 'PLAY_STORE') return 'google';
  return undefined;
}

function isSku(id: string): id is SkuId {
  return Object.hasOwn(SKU_REGISTRY, id);
}

function catalogProduct(productId: string, store: PurchaseStore | undefined): { skuId: SkuId; itemId: string | null } | undefined {
  if (isSku(productId)) return { skuId: productId, itemId: null };
  if (store === 'google' && /^bs_gh_pass_999:[a-z0-9-]+$/.test(productId)) return { skuId: passSku, itemId: null };
  // Permanent item and theme selection is part of the verified store product id.
  const [base, variant, extra] = productId.split('.');
  if (!base || !variant || extra !== undefined || !isSku(base)) return undefined;
  const sku = SKU_REGISTRY[base];
  if (sku.cap === 'once_per_item' && /^\d{2}$/.test(variant) &&
    Number(variant) >= 1 && Number(variant) <= sku.entitlements.itemCount) {
    return { skuId: base, itemId: sku.entitlements.kind + '_' + variant };
  }
  if (sku.cap === 'once_per_theme' && /^[a-z0-9_-]{1,40}$/.test(variant)) {
    return { skuId: base, itemId: 'themed_gallery_' + variant };
  }
  return undefined;
}

function pair(accountId: string, currency: 'hatch_ticket' | 'purchased_debt', delta: number): WalletPosting[];
function pair(accountId: string, currency: 'dewdrops', delta: number, subledger: 'promo' | 'purchased'): WalletPosting[];
function pair(accountId: string, currency: 'dewdrops' | 'hatch_ticket' | 'purchased_debt', delta: number,
  subledger?: 'promo' | 'purchased'): WalletPosting[] {
  if (!delta) return [];
  const lines = [{ account: walletAccount(accountId), delta }, { account: 'system:revenuecat', delta: -delta }];
  if (currency === 'dewdrops') return lines.map(line => ({ ...line, currency, subledger: subledger! }));
  return lines.map(line => ({ ...line, currency }));
}

function purchasedCredit(account: WalletsRow, amount: number): WalletPosting[] {
  const repayment = Math.min(account.purchased_debt, amount);
  return [...pair(account.account_id, 'purchased_debt', -repayment),
    ...pair(account.account_id, 'dewdrops', amount - repayment, 'purchased')];
}

function deltas(postings: readonly WalletPosting[], accountId: string): BalanceDelta[] {
  const result: BalanceDelta[] = [];
  for (const line of postings) {
    if (line.account !== walletAccount(accountId)) continue;
    if (line.currency === 'hatch_ticket') result.push({ currency: line.currency, amount: line.delta });
    if (line.currency === 'dewdrops') result.push({ currency: line.currency, amount: line.delta,
      ...(line.subledger ? { subledger: line.subledger } : {}) });
  }
  return result;
}

async function syncPasses(tx: Transaction, accountId: string, now: number) {
  const greenhouse = await tx.find('entitlements', { account_id: accountId, kind: 'greenhouse_pass', revoked_at: null },
    { gt: { expires_at: now }, orderBy: [['expires_at', 'desc']], limit: 1 });
  const season = await tx.find('purchases', { account_id: accountId, sku_id: seasonSku, status: 'verified' },
    { orderBy: [['purchased_at', 'desc']] });
  let current: string | null = null;
  for (const purchase of season) {
    const row = purchase.season_id ? await tx.get('seasons', purchase.season_id) : undefined;
    if (row && now >= row.starts_at && now < row.resets_at) { current = row.id; break; }
  }
  await tx.update('accounts', accountId, { greenhouse_pass_until: greenhouse[0]?.expires_at ?? null, season_pass_id: current });
}

async function grantPurchase(tx: Transaction, deps: AppDeps, purchase: PurchasesRow, skuId: SkuId, wallet: WalletsRow,
  event: RevenueCatEvent, seasonEnd: number | undefined, now: number) {
  const sku = SKU_REGISTRY[skuId];
  const benefits = sku.entitlements;
  const accountId = purchase.account_id;
  const entitlement = (kind: string, itemId: string, options: { quantity?: number; expiresAt?: number; permanent?: boolean } = {}) =>
    tx.insert('entitlements', {
      id: deps.ids.next(), account_id: accountId, purchase_id: purchase.id, kind, item_id: itemId,
      quantity: options.quantity ?? 1, granted_at: now, expires_at: options.expiresAt ?? null, permanent: options.permanent ?? true,
    });
  let purchased = 'dewdrops' in benefits && 'amount' in benefits.dewdrops && benefits.dewdrops.ledger === 'purchased'
    ? benefits.dewdrops.amount : 0;
  if ('fulfillmentFailure' in sku) {
    const fulfilled = await fulfillGuildStorm(tx, deps, {
      purchaseId: purchase.id, accountId, skuId, purchasedAtMs: purchase.purchased_at,
    });
    if (!fulfilled) purchased = sku.fulfillmentFailure.dewdrops.amount;
  } else if (sku.cap === 'auto_renew') {
    await entitlement('greenhouse_pass', skuId, { expiresAt: event.expiration_at_ms!, permanent: false });
    await syncPasses(tx, accountId, now);
  } else if (sku.cap === 'once_per_season') {
    await entitlement('season_pass', purchase.season_id!, { expiresAt: seasonEnd!, permanent: false });
    await syncPasses(tx, accountId, now);
  } else if (sku.cap === 'once_per_item') {
    await entitlement(sku.entitlements.kind, purchase.item_id!);
  } else {
    if ('cosmetic' in benefits) await entitlement('cosmetic', benefits.cosmetic);
    if ('exclusiveThemedGalleries' in benefits) {
      await entitlement('cosmetic', purchase.item_id!);
      await entitlement('cosmetic', purchase.item_id! + '_animated_trophy_treatment');
    }
    if ('epicSelector' in benefits) {
      await tx.insert('item_inventory', {
        id: deps.ids.next(), account_id: accountId, item_id: 'epic_selector', purchase_id: purchase.id,
        quantity: benefits.epicSelector.count, purchased_entitlement: benefits.epicSelector.purchasedEntitlement,
        source: 'revenuecat', acquired_at: now,
      });
    }
    if ('rareSeeds' in benefits) {
      for (let index = 0; index < benefits.rareSeeds.count; index++) {
        await tx.insert('seed_inventory', {
          id: deps.ids.next(), account_id: accountId, species_id: 'sp_rare_01', rarity: 'rare', kind: 'flora',
          buy_price: ECONOMY.seedClasses.rare.cost, source: 'revenuecat', acquired_at: now,
          purchase_id: purchase.id, purchased_entitlement: benefits.rareSeeds.purchasedEntitlement,
        });
      }
    }
  }
  const postings = purchasedCredit(wallet, purchased);
  if ('hatchTickets' in benefits && sku.cap !== 'once_per_season') {
    const quantity = typeof benefits.hatchTickets === 'number' ? benefits.hatchTickets : benefits.hatchTickets.count;
    await entitlement('hatch_tickets', 'hatch_tickets', { quantity });
    postings.push(...pair(accountId, 'hatch_ticket', quantity));
  }
  await tx.update('purchases', purchase.id, { purchased_dewdrops: purchased });
  return postings;
}

async function reconcileRefund(tx: Transaction, deps: AppDeps, purchase: PurchasesRow, wallet: WalletsRow,
  eventId: string, now: number) {
  const accountId = purchase.account_id;
  const revoked = Math.min(wallet.dewdrops_purchased, purchase.purchased_dewdrops);
  const debt = purchase.purchased_dewdrops - revoked;
  const grants = await tx.find('entitlements', { purchase_id: purchase.id, redeemed_at: null, revoked_at: null });
  let tickets = 0;
  for (const grant of grants) {
    if (grant.kind === 'hatch_tickets') tickets += grant.quantity;
    await tx.update('entitlements', grant.id, { revoked_at: now });
  }
  for (const row of await tx.find('item_inventory', { purchase_id: purchase.id, redeemed_at: null, revoked_at: null })) {
    await tx.update('item_inventory', row.id, { revoked_at: now });
  }
  for (const row of await tx.find('seed_inventory', { purchase_id: purchase.id, redeemed_at: null, revoked_at: null })) {
    await tx.update('seed_inventory', row.id, { revoked_at: now });
  }
  await tx.update('purchases', purchase.id, { status: 'refunded', purchase_scope: null });
  await tx.insert('refunds', {
    id: deps.ids.next(), purchase_id: purchase.id, event_id: eventId, refunded_at: now, dewdrops_revoked: revoked, debt_recorded: debt,
  });
  if (purchase.sku_id === passSku || purchase.sku_id === seasonSku) await syncPasses(tx, accountId, now);
  return [...pair(accountId, 'dewdrops', -revoked, 'purchased'), ...pair(accountId, 'purchased_debt', debt),
    ...pair(accountId, 'hatch_ticket', -Math.min(wallet.hatch_tickets, tickets))];
}

export async function receiveRevenueCat(deps: AppDeps, event: RevenueCatEvent, payload: Json) {
  if (event.environment === 'SANDBOX' && deps.config.environment === 'production' && !deps.config.revenueCatAllowSandbox) {
    throw new HttpError(403, 'SANDBOX_REFUSED', 'Sandbox purchase events are disabled.');
  }
  const store = storeName(event.store);
  const product = event.product_id ? catalogProduct(event.product_id, store) : undefined;
  const kind = event.type === 'EXPIRATION' && product?.skuId !== passSku ? 'ignored' : eventKind(event);
  if (kind !== 'ignored' && (!event.app_user_id || !event.product_id || !event.store || !event.environment ||
    !event.transaction_id || event.purchased_at_ms === undefined || event.event_timestamp_ms === undefined ||
    (event.quantity !== undefined && event.quantity !== 1) ||
    (product?.skuId === passSku && kind !== 'refund' &&
      (event.expiration_at_ms == null || event.expiration_at_ms <= event.purchased_at_ms)))) {
    throw new HttpError(400, 'INVALID_REVENUECAT_EVENT', 'The store event is missing required transaction fields.');
  }
  return deps.store.transaction(async tx => {
    const now = deps.clock.now();
    const prior = await tx.get('revenuecat_events', event.id);
    if (prior) return { received: true, duplicate: true };
    const eligible = kind !== 'ignored' && store && product && event.app_user_id;
    const account = eligible ? await tx.get('accounts', eligible) : undefined;
    const wallet = account ? (await lockEconomyAccounts(tx, [account.id])).wallets.get(account.id)! : undefined;
    const inserted = await tx.insertIfAbsent('revenuecat_events', {
      id: event.id, event_type: event.type, account_id: account?.id ?? null, payload, received_at: now,
    });
    if (!inserted) return { received: true, duplicate: true };
    const finish = async (duplicate = false) => {
      await tx.update('revenuecat_events', event.id, { processed_at: now });
      return { received: true, duplicate };
    };
    const alert = (topic: string, reason: string) => appendJob(tx, deps, {
      topic: 'revenuecat.' + topic, dedupeKey: 'revenuecat:' + event.id,
      payload: { eventId: event.id, reason, skuId: product?.skuId ?? null },
    });
    if (event.type === 'REFUND_REVERSED') await alert('refund-reversed', 'refund_reversed');
    if (!account || !wallet || !store || !product || kind === 'ignored') {
      if (kind === 'purchase') {
        await alert('unfulfilled', !store ? 'unknown_store' : !product ? 'unknown_product' : 'unknown_account');
      }
      return finish();
    }
    const skuId = product.skuId;
    const sku = SKU_REGISTRY[skuId];
    const transaction = { store, store_transaction_id: event.transaction_id! };
    const [previous] = await tx.find('purchases', transaction, { forUpdate: true, limit: 1 });
    const matches = previous && previous.account_id === account.id && previous.sku_id === skuId &&
      previous.item_id === product.itemId;
    if (previous && !matches) {
      await alert('transaction-mismatch', 'transaction_mismatch');
      return finish(true);
    }
    if (kind === 'expiry') {
      if (previous) {
        const [grant] = await tx.find('entitlements', { purchase_id: previous.id, kind: 'greenhouse_pass' }, { limit: 1 });
        if (grant && grant.expires_at !== null && event.expiration_at_ms! < grant.expires_at) {
          await tx.update('entitlements', grant.id, { expires_at: event.expiration_at_ms! });
        }
        await syncPasses(tx, account.id, now);
      }
      return finish();
    }
    if (previous && (kind === 'purchase' || previous.status === 'refunded')) {
      if (kind === 'purchase' && previous.status === 'refunded') {
        const original = previous.event_id ? await tx.get('revenuecat_events', previous.event_id) : undefined;
        if (original && !purchaseTypes.has(original.event_type)) await alert('unfulfilled', 'refunded_before_purchase');
      }
      return finish(true);
    }
    const purchasedAt = event.purchased_at_ms!;
    const [season] = sku.cap === 'once_per_season' && kind === 'purchase' ? await tx.find('seasons', {}, {
      lte: { starts_at: purchasedAt }, gt: { resets_at: purchasedAt }, orderBy: [['starts_at', 'desc']], limit: 1,
    }) : [];
    const incompleteSelection = (sku.cap === 'once_per_item' || sku.cap === 'once_per_theme') && !product.itemId;
    const invalidRenewal = event.type === 'RENEWAL' && sku.cap !== 'auto_renew';
    const subscriptionPack = sku.cap === 'auto_renew' && event.type === 'NON_RENEWING_PURCHASE';
    if (kind === 'purchase' && (incompleteSelection || invalidRenewal || subscriptionPack || (sku.cap === 'once_per_season' && !season))) {
      await alert('unfulfilled', incompleteSelection ? 'missing_selection' : invalidRenewal ? 'invalid_renewal' :
        subscriptionPack ? 'invalid_subscription_event' : 'missing_season');
      return finish();
    }
    const scope = kind !== 'purchase' ? null :
      'excludes' in sku ? 'starter' : sku.cap === 'once_per_account' ? skuId :
      sku.cap === 'once_per_season' ? skuId + ':' + season!.id :
      product.itemId ? skuId + ':' + product.itemId : null;
    const purchase = previous ?? await tx.insertIfAbsent('purchases', {
      id: deps.ids.next(), account_id: account.id, event_id: event.id, ...transaction, sku_id: skuId,
      item_id: product.itemId, purchased_at: purchasedAt, purchase_scope: scope, season_id: season?.id ?? null,
    });
    if (!purchase) {
      const [conflict] = await tx.find('purchases', transaction, { limit: 1, forUpdate: true });
      if (kind === 'refund' && conflict?.account_id === account.id) {
        throw new Error('Concurrent RevenueCat purchase requires retry');
      }
      if (kind === 'purchase' && !conflict) await alert('capped-purchase', 'purchase_cap');
      if (conflict && (conflict.account_id !== account.id || conflict.sku_id !== skuId || conflict.item_id !== product.itemId)) {
        await alert('transaction-mismatch', 'transaction_mismatch');
      }
      return finish(true);
    }
    const postings = kind === 'refund'
      ? await reconcileRefund(tx, deps, purchase, wallet, event.id, now)
      : await grantPurchase(tx, deps, purchase, skuId, wallet, event, season?.resets_at, now);
    const txId = deps.ids.next();
    await applyPostings(tx, { txId, nowMs: now, reason: kind === 'refund' ? 'purchase_refund' : 'purchase_verified' }, postings);
    await writeTelemetry(tx, deps.ids, 'app', {
      event: kind === 'refund' ? 'purchase_refunded' : 'purchase_verified', properties: { sku_id: skuId },
      account_id: account.id, cohort_id: account.cohort_id, ts_ms: now, config_version: deps.config.configVersion,
      tx_id: txId, balance_delta: deltas(postings, account.id),
    });
    return finish();
  });
}

export function claimGreenhouseDewdrops(deps: AppDeps, accountId: string) {
  return deps.store.transaction(async tx => {
    const { accounts } = await lockEconomyAccounts(tx, [accountId]);
    const account = accounts.get(accountId)!;
    assertAccountActive(account);
    const now = deps.clock.now();
    const day = utcDay(now);
    return withIdempotency(tx, {
      accountId, scope: 'greenhouse.daily', key: String(day), body: {}, nowMs: now,
    }, async () => {
      if (account.greenhouse_pass_until === null || now >= account.greenhouse_pass_until) {
        throw new HttpError(409, 'PASS_INACTIVE', 'An active Greenhouse Pass is required.');
      }
      const amount = SKU_REGISTRY[passSku].entitlements.dewdrops.amountPerDay;
      await applyPostings(tx, { txId: deps.ids.next(), nowMs: now, reason: 'greenhouse_daily_claim' },
        pair(accountId, 'dewdrops', amount, 'promo'));
      return { status: 200, body: { day, promoDewdrops: amount } };
    });
  });
}

async function sweepExpiredPasses(deps: AppDeps): Promise<void> {
  const now = deps.clock.now();
  const expired = await deps.store.read(async tx => {
    const accounts = new Set((await tx.find('accounts', {}, { lte: { greenhouse_pass_until: now }, limit: 100 })).map(row => row.id));
    for (const season of await tx.find('seasons', {}, { lte: { resets_at: now } })) {
      for (const account of await tx.find('accounts', { season_pass_id: season.id }, { limit: 100 })) accounts.add(account.id);
    }
    return accounts;
  });
  for (const accountId of expired) {
    await deps.store.transaction(async tx => {
      await lockEconomyAccounts(tx, [accountId]);
      await syncPasses(tx, accountId, deps.clock.now());
    });
  }
}

export const webhooksJobs: readonly PeriodicJob[] = [
  { name: 'expire-store-passes', intervalMs: 60_000, run: sweepExpiredPasses },
];
