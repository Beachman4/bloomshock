import { SKU_REGISTRY } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { applyPostings, walletAccount } from '../src/services/wallet.js';
import { createHarness } from './support.js';

const authorization = 'Bearer revenuecat-test-secret';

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
