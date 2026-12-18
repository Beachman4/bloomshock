import { ECONOMY, SKU_REGISTRY, utcDay } from '@bloomshock/engine';
import type { SkuId } from '@bloomshock/engine';
import type { BalanceDelta } from '@bloomshock/telemetry';
import { assertAccountActive } from '../auth.js';
import { deferEvent } from '../deferred-events.js';
import { HttpError } from '../errors.js';
import { appendJob } from '../events.js';
import { withIdempotency } from '../idempotency.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, Json, PurchasesRow, Transaction, WalletsRow } from '../store/index.js';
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
  transferred_from?: string[];
  transferred_to?: string[];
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

function pair(accountId: string, currency: 'hatch_ticket' | 'purchased_debt' | 'dust', delta: number): WalletPosting[];
function pair(accountId: string, currency: 'dewdrops', delta: number, subledger: 'promo' | 'purchased'): WalletPosting[];
function pair(accountId: string, currency: 'dewdrops' | 'hatch_ticket' | 'purchased_debt' | 'dust', delta: number,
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
  if (!current) {
    const [grant] = await tx.find('entitlements', { account_id: accountId, kind: 'season_pass', purchase_id: null,
      revoked_at: null }, { gt: { expires_at: now }, orderBy: [['expires_at', 'desc']], limit: 1 });
    current = grant?.item_id ?? null;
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
  let dust = 0;
  for (const grant of grants) {
    if (grant.kind === 'hatch_tickets') tickets += grant.quantity;
    if (grant.kind === 'selector_dust') dust += grant.quantity;
    await tx.update('entitlements', grant.id, { revoked_at: now });
  }
  for (const row of await tx.find('item_inventory', { purchase_id: purchase.id, redeemed_at: null, revoked_at: null })) {
    await tx.update('item_inventory', row.id, { revoked_at: now });
  }
  for (const row of await tx.find('seed_inventory', { purchase_id: purchase.id, redeemed_at: null, revoked_at: null })) {
    await tx.update('seed_inventory', row.id, { revoked_at: now });
  }
  await tx.update('purchases', purchase.id, { status: 'refunded', purchase_scope: null });
  if (purchase.purchase_scope) {
    const remaining = await tx.find('purchases', { account_id: accountId, status: 'verified', purchase_scope: null });
    const replacement = remaining.find(row => row.transferred_at !== null && purchaseScope(row) === purchase.purchase_scope);
    if (replacement) await tx.update('purchases', replacement.id, { purchase_scope: purchase.purchase_scope });
  }
  await tx.insert('refunds', {
    id: deps.ids.next(), purchase_id: purchase.id, event_id: eventId, refunded_at: now, dewdrops_revoked: revoked, debt_recorded: debt,
  });
  if (purchase.sku_id === passSku || purchase.sku_id === seasonSku) await syncPasses(tx, accountId, now);
  return [...pair(accountId, 'dewdrops', -revoked, 'purchased'), ...pair(accountId, 'purchased_debt', debt),
    ...pair(accountId, 'dust', -Math.min(wallet.dust, dust)),
    ...pair(accountId, 'hatch_ticket', -Math.min(wallet.hatch_tickets, tickets))];
}

function purchaseScope(purchase: Pick<PurchasesRow, 'sku_id' | 'season_id' | 'item_id'>) {
  const skuId = purchase.sku_id;
  if (!isSku(skuId)) return null;
  const sku = SKU_REGISTRY[skuId];
  if ('excludes' in sku) return 'starter';
  if (sku.cap === 'once_per_account') return skuId;
  if (sku.cap === 'once_per_season' && purchase.season_id) return skuId + ':' + purchase.season_id;
  return purchase.item_id ? skuId + ':' + purchase.item_id : null;
}

async function preserveStoredPasses(tx: Transaction, deps: AppDeps, account: AccountsRow, now: number) {
  const passUntil = account.greenhouse_pass_until;
  if (passUntil !== null && passUntil > now) {
    const [record] = await tx.find('entitlements', { account_id: account.id, kind: 'greenhouse_pass' }, { limit: 1 });
    if (!record) await tx.insert('entitlements', {
      id: deps.ids.next(), account_id: account.id, kind: 'greenhouse_pass', item_id: passSku,
      granted_at: account.created_at, expires_at: passUntil, permanent: false,
    });
  }
  if (account.season_pass_id !== null) {
    const season = await tx.get('seasons', account.season_pass_id);
    if (!season || season.starts_at > now || season.resets_at <= now) return;
    const [record] = await tx.find('entitlements', { account_id: account.id, kind: 'season_pass', item_id: season.id }, { limit: 1 });
    if (!record) await tx.insert('entitlements', {
      id: deps.ids.next(), account_id: account.id, kind: 'season_pass', item_id: season.id,
      granted_at: account.created_at, expires_at: season.resets_at, permanent: false,
    });
  }
}

async function transferPurchases(deps: AppDeps, event: RevenueCatEvent, payload: Json) {
  const from = event.transferred_from;
  const to = event.transferred_to;
  if (!from?.length || !to?.length || [...from, ...to].some(id => !id.trim() || id.includes('\0'))) {
    throw new HttpError(400, 'INVALID_REVENUECAT_EVENT', 'The transfer must include source and destination IDs.');
  }
  return deps.store.transaction(async tx => {
    const now = deps.clock.now();
    if (await tx.get('revenuecat_events', event.id)) return { received: true, duplicate: true };
    const known = await tx.find('accounts', {}, { in: { id: [...new Set([...from, ...to])] } });
    const { accounts, wallets } = await lockEconomyAccounts(tx, known.map(account => account.id));
    const destinations = [...new Set(to)].filter(id => {
      const account = accounts.get(id);
      return account?.deleted_at === null && account.ejected_at === null;
    });
    if (destinations.length === 0 && from.some(id => accounts.has(id))) {
      throw new HttpError(503, 'TRANSFER_DESTINATION_UNAVAILABLE', 'The transfer destination is not yet available.');
    }
    const destination = destinations.length === 1 ? destinations[0] : undefined;
    const inserted = await tx.insertIfAbsent('revenuecat_events', {
      id: event.id, event_type: event.type, account_id: destination ?? null, payload, received_at: now,
    });
    if (!inserted) return { received: true, duplicate: true };
    if (destination) {
      await preserveStoredPasses(tx, deps, accounts.get(destination)!, now);
      let transferred = false;
      for (const source of accounts.keys()) {
        if (!from.includes(source) || to.includes(source)) continue;
        await preserveStoredPasses(tx, deps, accounts.get(source)!, now);
        const wallet = wallets.get(source)!;
        const timestamp = event.event_timestamp_ms ?? now;
        const purchases = await tx.find('purchases', { account_id: source, status: 'verified' },
          { lte: { purchased_at: timestamp }, orderBy: [['purchased_at', 'asc']] });
        let hatchTickets = 0;
        let dust = 0;
        let purchased = 0;
        let carriedGreenhouse = false;
        for (const grant of await tx.find('entitlements', { account_id: source, purchase_id: null, revoked_at: null, redeemed_at: null },
          { lte: { granted_at: timestamp }, gt: { expires_at: now }, in: { kind: ['greenhouse_pass', 'season_pass'] } })) {
          if (grant.transferred_at !== null && grant.transferred_at >= timestamp) continue;
          await tx.update('entitlements', grant.id, { account_id: destination, transferred_at: timestamp });
          transferred = true;
          if (grant.kind === 'greenhouse_pass') carriedGreenhouse = true;
        }
        for (const purchase of purchases) {
          if (purchase.transferred_at !== null && purchase.transferred_at >= timestamp) continue;
          const grants = await tx.find('entitlements', { purchase_id: purchase.id, revoked_at: null, redeemed_at: null });
          const active = grants.filter(grant => grant.expires_at === null || grant.expires_at > now);
          const seeds = await tx.find('seed_inventory', { purchase_id: purchase.id, revoked_at: null, redeemed_at: null });
          const items = await tx.find('item_inventory', { purchase_id: purchase.id, revoked_at: null, redeemed_at: null });
          if (!active.length && !seeds.length && !items.length && !purchase.purchased_dewdrops) continue;
          const scope = purchaseScope(purchase);
          const [conflict] = scope ? await tx.find('purchases', { account_id: destination, purchase_scope: scope }, { limit: 1 }) : [];
          await tx.update('purchases', purchase.id, { account_id: destination, purchase_scope: conflict ? null : scope,
            transferred_at: timestamp });
          transferred = true;
          purchased += Math.min(wallet.dewdrops_purchased - purchased, purchase.purchased_dewdrops);
          for (const grant of active) {
            if (grant.kind === 'selector_dust') {
              const remaining = Math.min(wallet.dust - dust, grant.quantity);
              dust += remaining;
              if (!remaining) {
                await tx.update('entitlements', grant.id, { redeemed_at: now });
                continue;
              }
              await tx.update('entitlements', grant.id, { account_id: destination, quantity: remaining });
            } else await tx.update('entitlements', grant.id, { account_id: destination });
            if (grant.kind === 'hatch_tickets') hatchTickets += grant.quantity;
            if (grant.kind === 'greenhouse_pass') carriedGreenhouse = true;
            for (const mail of await tx.find('mailbox', { entitlement_id: grant.id, claimed_at: null })) {
              await tx.update('mailbox', mail.id, { account_id: destination });
            }
          }
          for (const seed of seeds) await tx.update('seed_inventory', seed.id, { account_id: destination });
          for (const item of items) await tx.update('item_inventory', item.id, { account_id: destination });
        }
        hatchTickets = Math.min(hatchTickets, wallet.hatch_tickets);
        const destinationWallet = (await tx.get('wallets', destination))!;
        await applyPostings(tx, { txId: deps.ids.next(), nowMs: now, reason: 'purchase_transfer' }, [
          ...pair(source, 'dust', -dust), ...pair(destination, 'dust', dust),
          ...pair(source, 'hatch_ticket', -hatchTickets), ...pair(destination, 'hatch_ticket', hatchTickets),
          ...pair(source, 'dewdrops', -purchased, 'purchased'), ...purchasedCredit(destinationWallet, purchased),
        ]);
        if (carriedGreenhouse) {
          const claim = await tx.get('idempotency_keys', { account_id: source, scope: 'greenhouse.daily', key: String(utcDay(now)) });
          if (claim) await tx.insertIfAbsent('idempotency_keys', { ...claim, account_id: destination });
        }
        await syncPasses(tx, source, now);
      }
      await syncPasses(tx, destination, now);
      if (transferred) {
        deferEvent(tx, deps.clock, { accountId: destination, topic: 'commerce.updated', payload: { kind: 'transfer' } });
      }
    } else if (destinations.length > 1) {
      await appendJob(tx, deps, { topic: 'revenuecat.transfer-ambiguous', dedupeKey: 'revenuecat:' + event.id,
        payload: { eventId: event.id, reason: 'multiple_destination_accounts' } });
    }
    await tx.update('revenuecat_events', event.id, { processed_at: now });
    return { received: true, duplicate: false };
  });
}

export async function receiveRevenueCat(deps: AppDeps, event: RevenueCatEvent, payload: Json) {
  if (event.environment === 'SANDBOX' && deps.config.environment === 'production' && !deps.config.revenueCatAllowSandbox) {
    throw new HttpError(403, 'SANDBOX_REFUSED', 'Sandbox purchase events are disabled.');
  }
  if (event.type === 'TRANSFER') return transferPurchases(deps, event, payload);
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
    const existing = store && product && event.transaction_id && (kind === 'refund' || kind === 'expiry')
      ? (await tx.find('purchases', { store, store_transaction_id: event.transaction_id }, { limit: 1 }))[0] : undefined;
    const ownerId = existing?.transferred_at != null && existing.sku_id === product?.skuId &&
      existing.item_id === product.itemId ? existing.account_id : eligible;
    const candidate = ownerId ? await tx.get('accounts', ownerId) : undefined;
    const locked = candidate ? await lockEconomyAccounts(tx, [candidate.id]) : undefined;
    const account = candidate && locked?.accounts.get(candidate.id);
    const wallet = account && locked?.wallets.get(account.id);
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
    if (!account || !wallet || !store || !product || kind === 'ignored' || (kind === 'purchase' && account.deleted_at !== null)) {
      if (kind === 'purchase') {
        await alert('unfulfilled', !store ? 'unknown_store' : !product ? 'unknown_product' : 'unknown_account');
      }
      return finish();
    }
    const skuId = product.skuId;
    const sku = SKU_REGISTRY[skuId];
    const transaction = { store, store_transaction_id: event.transaction_id! };
    const [previous] = await tx.find('purchases', transaction, { forUpdate: true, limit: 1 });
    if (previous && previous.account_id !== account.id && previous.transferred_at != null &&
        (kind === 'refund' || kind === 'expiry')) throw new Error('Concurrent RevenueCat transfer requires retry');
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
        deferEvent(tx, deps.clock, { accountId: account.id, topic: 'commerce.updated', payload: { kind, skuId } });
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
    const scope = kind === 'purchase' ? purchaseScope({ sku_id: skuId, season_id: season?.id ?? null, item_id: product.itemId }) : null;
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
    deferEvent(tx, deps.clock, { accountId: account.id, topic: 'commerce.updated', payload: { kind, skuId } });
    await writeTelemetry(tx, deps.ids, 'app', {
      event: kind === 'refund' ? 'purchase_refunded' : 'purchase_verified', properties: { sku_id: skuId },
      account_id: account.id, cohort_id: account.cohort_id, ts_ms: now, config_version: deps.config.configVersion,
      tx_id: txId, balance_delta: deltas(postings, account.id),
    });
    return finish();
  });
}

const selector = SKU_REGISTRY.bs_starter_099.entitlements.epicSelector;
export const epicChoices = Array.from({ length: selector.launchChoices }, (_, index) =>
  'sp_epic_' + String(index + 1).padStart(2, '0'));

export function redeemEpicSelector(deps: AppDeps, accountId: string, input: { inventoryId: string; speciesId: string }) {
  return deps.store.transaction(async tx => {
    const { accounts } = await lockEconomyAccounts(tx, [accountId]);
    assertAccountActive(accounts.get(accountId)!);
    const { inventoryId, speciesId } = input;
    if (!epicChoices.includes(speciesId)) throw new HttpError(422, 'INVALID_EPIC', 'Choose a launch Epic.');
    const token = await tx.get('item_inventory', inventoryId, { forUpdate: true });
    if (!token || token.account_id !== accountId || token.item_id !== 'epic_selector' || token.quantity !== 1 ||
        !token.purchase_id || !token.purchased_entitlement || token.revoked_at !== null || token.redeemed_at !== null) {
      throw new HttpError(409, 'SELECTOR_UNAVAILABLE', 'This Epic selector is unavailable.');
    }
    const purchase = await tx.get('purchases', token.purchase_id);
    if (purchase?.account_id !== accountId || purchase.status !== 'verified' ||
        (purchase.sku_id !== 'bs_starter_099' && purchase.sku_id !== 'bs_starter_299')) {
      throw new HttpError(409, 'SELECTOR_UNAVAILABLE', 'This Epic selector is unavailable.');
    }
    const now = deps.clock.now();
    await tx.update('item_inventory', inventoryId, { redeemed_at: now });
    const [duplicate] = await tx.find('seed_inventory', { account_id: accountId, species_id: speciesId, rarity: 'epic',
      redeemed_at: null, revoked_at: null, exhibition_only: false }, { limit: 1 });
    if (duplicate) {
      const dust = selector.duplicateDust;
      await tx.insert('entitlements', { id: deps.ids.next(), account_id: accountId, purchase_id: purchase.id,
        kind: 'selector_dust', item_id: speciesId, quantity: dust, granted_at: now });
      await applyPostings(tx, { txId: deps.ids.next(), nowMs: now, reason: 'epic_selector_duplicate' },
        pair(accountId, 'dust', dust));
      return { inventoryId, speciesId, seedId: null, duplicateDust: dust };
    }
    const seed = await tx.insert('seed_inventory', {
      id: deps.ids.next(), account_id: accountId, species_id: speciesId, kind: 'flora', rarity: 'epic',
      purchase_id: purchase.id, purchased_entitlement: true, acquired_at: now, source: 'epic_selector',
      buy_price: ECONOMY.seedClasses.epic.cost,
    });
    return { inventoryId, speciesId, seedId: seed.id, duplicateDust: 0 };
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
        throw new HttpError(409, 'PASS_INACTIVE', 'You need a Greenhouse Pass to claim this.');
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
