import { SKU_REGISTRY } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { bootstrapSeasonOne } from '../src/services/seasons.js';
import { applyPostings, walletAccount } from '../src/services/wallet.js';
import { createHarness } from './support.js';

const authorization = 'Bearer revenuecat-test-secret';

it.each(['memory', 'pglite'] as const)('transfers verified RevenueCat benefits once and follows the new owner for refunds (%s)', async store => {
  const h = await createHarness({ store, overrides: { config: loadConfig({ NODE_ENV: 'test', REVENUECAT_WEBHOOK_AUTH: authorization }) } });
  try {
    const old = await h.guest(), next = await h.guest();
    const now = h.clock.now();
    const season = await bootstrapSeasonOne(h.store, now);
    const webhook = (event: object) => h.app.inject({
      method: 'POST', url: '/v1/webhooks/revenuecat', headers: { authorization }, payload: { event },
    });
    const expires = now + 24 * 86_400_000;
    const event = (id: string, sku: string, type = 'NON_RENEWING_PURCHASE') => ({
      id, type, app_user_id: old.accountId, product_id: sku, store: 'PLAY_STORE', transaction_id: id,
      environment: 'PRODUCTION', purchased_at_ms: now, event_timestamp_ms: now, expiration_at_ms: expires,
    });
    for (const purchase of [event('pass', 'bs_gh_pass_999', 'INITIAL_PURCHASE'), event('season', 'bs_season_1499'),
      event('starter', 'bs_starter_099'), event('pack', 'bs_petset_1999')]) {
      const response = await webhook(purchase);
      expect(response.statusCode, response.body).toBe(200);
    }
    const claim = () => ({ method: 'POST', url: '/v1/commerce/greenhouse-pass/claim' } as const);
    expect((await h.authed(old, claim())).statusCode).toBe(200);
    const transfer = { type: 'TRANSFER', id: 'transfer', transferred_from: ['$RCAnonymousID:legacy', old.accountId],
      transferred_to: ['$RCAnonymousID:next', next.accountId], event_timestamp_ms: now + 1 };
    expect((await webhook({ type: 'TRANSFER', id: 'bad-transfer', transferred_from: [old.accountId] })).statusCode).toBe(400);
    expect((await webhook({ ...transfer, id: 'unknown-transfer', transferred_to: ['unknown-destination'] })).statusCode).toBe(503);
    expect(await h.store.read(tx => tx.get('revenuecat_events', 'unknown-transfer'))).toBeUndefined();
    const received = await Promise.all([webhook(transfer), webhook(transfer)]);
    expect(received.map(response => response.json().duplicate).sort()).toEqual([false, true]);
    expect(await h.store.read(tx => tx.get('accounts', old.accountId))).toMatchObject({ greenhouse_pass_until: null, season_pass_id: null });
    expect(await h.store.read(tx => tx.get('accounts', next.accountId))).toMatchObject({ greenhouse_pass_until: expires, season_pass_id: season.id });
    const oldCommerceEvents = await h.store.read(tx => tx.find('event_outbox', { account_id: old.accountId, topic: 'commerce.updated' }));
    expect(oldCommerceEvents.map(row => row.payload)).toEqual([
      { kind: 'purchase', skuId: 'bs_gh_pass_999' },
      { kind: 'purchase', skuId: 'bs_season_1499' },
      { kind: 'purchase', skuId: 'bs_starter_099' },
      { kind: 'purchase', skuId: 'bs_petset_1999' },
    ]);
    const nextTransferEvents = await h.store.read(tx => tx.find('event_outbox', { account_id: next.accountId, topic: 'commerce.updated' }));
    expect(nextTransferEvents.map(row => row.payload)).toEqual([{ kind: 'transfer' }]);
    expect(await h.store.read(tx => tx.find('purchases', { account_id: next.accountId }))).toHaveLength(4);
    expect(await h.store.read(tx => tx.find('seed_inventory', { account_id: next.accountId, purchased_entitlement: true }))).toHaveLength(2);
    expect(await h.store.read(tx => tx.find('item_inventory', { account_id: next.accountId, item_id: 'epic_selector' }))).toHaveLength(1);
    const wallet = () => h.store.read(tx => tx.get('wallets', next.accountId));
    expect(await wallet()).toMatchObject({ hatch_tickets: 10, dewdrops_purchased: 2_400, dewdrops_promo: 0 });
    expect((await h.authed(next, claim())).statusCode).toBe(200);
    expect(await wallet()).toMatchObject({ dewdrops_promo: 0 });
    await webhook({ ...transfer, id: 'stale-reverse', transferred_from: [next.accountId], transferred_to: [old.accountId],
      event_timestamp_ms: now });
    expect(await h.store.read(tx => tx.find('purchases', { account_id: old.accountId }))).toEqual([]);
    const refund = await webhook({ ...event('refund-pack', 'bs_petset_1999', 'REFUND'), transaction_id: 'pack' });
    expect(refund.statusCode, refund.body).toBe(200);
    expect(await wallet()).toMatchObject({ hatch_tickets: 0, dewdrops_purchased: 100 });
    const passRefund = await webhook({ ...event('refund-pass', 'bs_gh_pass_999', 'REFUND'), transaction_id: 'pass' });
    expect(passRefund.statusCode).toBe(200);
    expect(await h.store.read(tx => tx.get('accounts', next.accountId))).toMatchObject({ greenhouse_pass_until: null, season_pass_id: season.id });
    const nextAllEvents = await h.store.read(tx => tx.find('event_outbox', { account_id: next.accountId, topic: 'commerce.updated' }));
    expect(nextAllEvents.map(row => row.payload)).toEqual([
      { kind: 'transfer' },
      { kind: 'refund', skuId: 'bs_petset_1999' },
      { kind: 'refund', skuId: 'bs_gh_pass_999' },
    ]);
  } finally { await h.close(); }
}, 30_000);

it('preserves existing stored pass state when an older account has no purchase or entitlement rows', async () => {
  const h = await createHarness({ overrides: { config: loadConfig({ NODE_ENV: 'test', REVENUECAT_WEBHOOK_AUTH: authorization }) } });
  try {
    const source = await h.guest(), destination = await h.guest();
    const now = h.clock.now();
    const season = await bootstrapSeasonOne(h.store, now);
    await h.store.transaction(tx => tx.update('accounts', source.accountId, {
      greenhouse_pass_until: now + 60_000, season_pass_id: season.id,
    }));
    const response = await h.app.inject({ method: 'POST', url: '/v1/webhooks/revenuecat', headers: { authorization }, payload: {
      event: { type: 'TRANSFER', id: 'old-pass', transferred_from: [source.accountId], transferred_to: [destination.accountId] },
    } });
    expect(response.statusCode, response.body).toBe(200);
    expect(await h.store.read(tx => tx.get('accounts', source.accountId))).toMatchObject({ greenhouse_pass_until: null, season_pass_id: null });
    expect(await h.store.read(tx => tx.get('accounts', destination.accountId))).toMatchObject({
      greenhouse_pass_until: now + 60_000, season_pass_id: season.id,
    });
    expect(await h.store.read(tx => tx.find('entitlements', { account_id: destination.accountId }))).toHaveLength(2);
  } finally { await h.close(); }
});

for (const store of ['memory', 'pglite'] as const) describe('RevenueCat on ' + store, () => {
  it('dedupes event ids and transactions, reconciles refund debt and locks both starters together', async () => {
    const h = await createHarness({ store, overrides: { config: loadConfig({ NODE_ENV: 'test', REVENUECAT_WEBHOOK_AUTH: authorization }) } });
    try {
      const guest = await h.guest();
      const now = h.clock.now();
      let event = 0;
      const webhook = (tx: string, product = 'bs_dew_499', type = 'NON_RENEWING_PURCHASE', id = String(++event), auth = authorization) =>
        h.app.inject({ method: 'POST', url: '/v1/webhooks/revenuecat', headers: { authorization: auth }, payload: {
          api_version: '1.0', event: { id, type, app_user_id: guest.accountId, store: 'PLAY_STORE', transaction_id: tx,
            environment: 'PRODUCTION', product_id: product, purchased_at_ms: now, event_timestamp_ms: now },
        } });
      const wallet = () => h.store.read(tx => tx.get('wallets', guest.accountId));
      expect((await webhook('bad', undefined, undefined, undefined, 'wrong')).statusCode).toBe(401);
      expect((await webhook('tx-1', undefined, undefined, 'first')).json()).toMatchObject({ duplicate: false });
      expect((await webhook('tx-1', undefined, undefined, 'first')).json()).toMatchObject({ duplicate: true });
      expect((await webhook('tx-1')).json()).toMatchObject({ duplicate: true });
      const pack = SKU_REGISTRY.bs_dew_499.entitlements.dewdrops.amount;
      expect(await wallet()).toMatchObject({ dewdrops_purchased: pack });
      await h.store.transaction(tx => applyPostings(tx, { txId: 'spent-funds', nowMs: now, reason: 'test' }, [
        { account: walletAccount(guest.accountId), currency: 'dewdrops', subledger: 'purchased', delta: -(pack - 20) },
        { account: 'system:test', currency: 'dewdrops', subledger: 'purchased', delta: pack - 20 },
      ]));
      expect((await webhook('tx-1', undefined, 'REFUND')).json()).toMatchObject({ duplicate: false });
      expect((await webhook('tx-1', undefined, 'CHARGEBACK')).json()).toMatchObject({ duplicate: true });
      expect(await wallet()).toMatchObject({ dewdrops_purchased: 0, purchased_debt: pack - 20 });
      expect((await webhook('tx-2', undefined, 'REFUND')).statusCode).toBe(200);
      expect((await webhook('tx-2')).json()).toMatchObject({ duplicate: true });
      expect(await wallet()).toMatchObject({ dewdrops_purchased: 0, purchased_debt: pack - 20 });
      expect((await webhook('tx-3')).statusCode).toBe(200);
      expect(await wallet()).toMatchObject({ dewdrops_purchased: 20, purchased_debt: 0 });
      const starters = await Promise.all([
        webhook('start-a', 'bs_starter_099'),
        webhook('start-b', 'bs_starter_299'),
      ]);
      expect(starters.map(response => response.statusCode)).toEqual([200, 200]);
      const purchases = await h.store.read(tx => tx.find('purchases', { account_id: guest.accountId, purchase_scope: 'starter' }));
      expect(purchases).toHaveLength(1);
      const tokens = await h.store.read(tx => tx.find('item_inventory', { account_id: guest.accountId, item_id: 'epic_selector' }));
      expect(tokens).toMatchObject([{ quantity: 1, purchased_entitlement: true }]);
      expect((await h.store.read(tx => tx.find('refunds')))).toHaveLength(2);
      expect((await webhook('ignored', undefined, 'SOME_NEW_EVENT')).statusCode).toBe(200);
      expect(await h.store.read(tx => tx.find('revenuecat_events', { event_type: 'SOME_NEW_EVENT' }))).toHaveLength(1);
      const fallback = await webhook('totem-no-reservation', 'bs_totem_4999');
      expect(fallback.statusCode, fallback.body).toBe(200);
      const [totem] = await h.store.read(tx => tx.find('purchases', { store_transaction_id: 'totem-no-reservation' }));
      expect(totem?.purchased_dewdrops).toBe(SKU_REGISTRY.bs_totem_4999.fulfillmentFailure.dewdrops.amount);
    } finally { await h.close(); }
  }, 30_000);
});
