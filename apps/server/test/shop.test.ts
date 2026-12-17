import { BELL_JAR, bellJarPrice } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { getShop, shopEpochMs } from '../src/services/shop.js';
import { createHarness } from './support.js';

describe.each(['memory', 'pglite'] as const)('shop (%s)', store => {
  it('uses public stock and accepts the previous epoch up to +5,000ms inclusive', async () => {
    const h = await createHarness({ store });
    try {
      const account = await h.guest();
      await h.grant(account, 1_000);
      const current = await h.app.inject('/v1/shop/current');
      const authenticated = await h.authed(account, { method: 'GET', url: '/v1/shop/current' });
      expect(current.headers['cache-control']).toBe('public, max-age=5, stale-while-revalidate=10');
      expect(authenticated.body).toBe(current.body);
      const { shopEpochId, expiresAtMs } = current.json();
      const buy = (slot: number) => h.authed(account, { method: 'POST', url: '/v1/shop/buy', payload: { shopEpochId, slot } });
      h.clock.set(expiresAtMs + BELL_JAR.graceSeconds * 1_000);
      const accepted = await buy(0);
      expect(accepted.statusCode).toBe(200);
      h.clock.advance(1);
      expect((await buy(1)).statusCode).toBe(409);
      expect((await buy(0)).json()).toEqual(accepted.json());
      expect((await h.store.read(tx => tx.get('wallets', account.accountId)))?.suncoins).toBe(950);
    } finally { await h.close(); }
  }, 20_000);

  it('uses one purchase receipt across concurrent Bell Jar and live purchases, charging once', async () => {
    const h = await createHarness({ store });
    try {
      const guest = await h.guest();
      await h.grant(guest, 5_000);
      h.clock.set(Math.ceil((h.clock.now() + 1) / shopEpochMs) * shopEpochMs);
      let rare: Awaited<ReturnType<typeof getShop>>['slots'][number] | undefined;
      for (let i = 0; i < 1_000; i++) {
        rare = (await getShop(h.deps)).slots.find(slot => slot.rarity === 'mythic' || slot.rarity === 'prismatic');
        if (rare) break;
        h.clock.advance(shopEpochMs);
      }
      expect(rare).toBeDefined();
      const jar = await h.authed(guest, { method: 'GET', url: '/v1/belljar' });
      expect(jar.statusCode).toBe(200);
      const reservation = jar.json().reservations.find((row: { shopEpochId: number }) =>
        row.shopEpochId === Math.floor(h.clock.now() / shopEpochMs));
      expect(reservation.price).toBe(bellJarPrice(rare!.price));
      const [a, b] = await Promise.all([
        h.authed(guest, { method: 'POST', url: '/v1/belljar/buy', payload: { reservationId: reservation.reservationId } }),
        h.authed(guest, { method: 'POST', url: '/v1/shop/buy', payload: { shopEpochId: reservation.shopEpochId, slot: reservation.slot } }),
      ]);
      expect(a.statusCode).toBe(200);
      expect(b.statusCode).toBe(200);
      expect(a.json()).toEqual(b.json());
      const wallet = await h.store.read(tx => tx.get('wallets', guest.accountId));
      expect(wallet?.suncoins).toBe(5_000 - a.json().price);
      expect(await h.store.read(tx => tx.find('shop_purchases', { account_id: guest.accountId }))).toHaveLength(1);
      expect(await h.store.read(tx => tx.find('seed_inventory', { account_id: guest.accountId }))).toHaveLength(1);
    } finally { await h.close(); }
  }, 20_000);
});

it('keeps both remaining pass reservations after lapse and consumes a Guild Voucher once', async () => {
  const h = await createHarness();
  try {
    const guest = await h.guest();
    await h.grant(guest, 2_000);
    h.clock.set(Math.ceil((h.clock.now() + 1) / shopEpochMs) * shopEpochMs);
    const rareStarts: number[] = [];
    for (let i = 0; i < 1_000; i++) {
      const shop = await getShop(h.deps);
      if (shop.slots.some(slot => slot.rarity === 'mythic' || slot.rarity === 'prismatic')) {
        rareStarts.push(shop.startsAtMs);
        if (rareStarts.length >= 2 && shop.startsAtMs - rareStarts.at(-2)! < 8 * 3_600_000) break;
      }
      h.clock.advance(shopEpochMs);
    }
    expect(rareStarts.length).toBeGreaterThanOrEqual(2);
    const lapseAt = h.clock.now() + 1;
    await h.store.transaction(async tx => {
      await tx.update('accounts', guest.accountId, { greenhouse_pass_until: lapseAt });
      await tx.insert('item_inventory', {
        id: 'guild-voucher', account_id: guest.accountId, item_id: 'guild_voucher', source: 'fixture', acquired_at: h.clock.now(),
      });
    });
    const before = await h.authed(guest, { method: 'GET', url: '/v1/belljar' });
    expect(before.json().reservations).toHaveLength(2);
    h.clock.set(lapseAt);
    const after = await h.authed(guest, { method: 'GET', url: '/v1/belljar' });
    expect(after.json()).toEqual({ slots: 1, reservations: before.json().reservations });
    const reservation = after.json().reservations[0];
    const payload = { reservationId: reservation.reservationId, useVoucher: true };
    const buy = () => h.authed(guest, { method: 'POST', url: '/v1/belljar/buy', payload });
    const result = await buy();
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().price).toBe(reservation.lockedBasePrice);
    expect((await buy()).json()).toEqual(result.json());
    expect((await h.store.read(tx => tx.get('item_inventory', 'guild-voucher')))?.redeemed_at).toBe(lapseAt);
    expect((await h.store.read(tx => tx.find('audit_ledger', { currency: 'guild_voucher' }))).map(row => row.delta)).toEqual([-1, 1]);
  } finally { await h.close(); }
}, 20_000);
