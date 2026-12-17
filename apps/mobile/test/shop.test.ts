import { BELL_JAR, SKU_REGISTRY } from '@bloomshock/engine';
import { describe, expect, it, vi } from 'vitest';
import { loadBilling } from '../src/billing/adapter';
import { ApiProtocolError } from '../src/net/api';
import { canShowOffer, catalog, catalogGroups, selectableProductIds } from '../src/shop/catalog';
import { decodeTotemReservation } from '../src/shop/commerce';
import { exchangeKey, exchangePhase, matchesLiveQuote } from '../src/shop/exchange';
import { bestValue, bundleBonus, dewdropPacks, featuredPackId, prestigeFootnote, totemFootnote } from '../src/shop/merchandising';
import { StoreOfferVisit } from '../src/shop/offer-visit';
import { stackSeeds } from '../src/shop/stacks';
import { starterOffer } from '../src/shop/starter-offer';
import { memoryStorage } from '../src/platform/storage';

describe('Seed Exchange', () => {
  it('purchases duplicate stock one slot at a time and keeps different prices separate', () => {
    const seed = { speciesId: 'sp_rare_01', rarity: 'rare', kind: 'flora', price: 80 } as const;
    const stock = [...[1, 2, 3].map(slot => ({ ...seed, slot })), { ...seed, slot: 4, price: 100 }];
    const claimed = new Set<number>();
    const available = () => stackSeeds(stock, slot => claimed.has(slot.slot));
    for (const next of [1, 2, 3]) {
      const [stack, other] = available();
      expect(stack).toMatchObject({ slot: { slot: next, price: 80 }, count: 4 - next });
      expect(other).toMatchObject({ slot: { slot: 4, price: 100 }, count: 1 });
      claimed.add(stack!.slot.slot);
    }
    expect(available()).toHaveLength(1);
    expect(available()[0]?.slot.slot).toBe(4);
  });

  it('requires a matching authoritative price, seed, epoch and slot during grace', () => {
    const slot = { slot: 2, price: 250, speciesId: 'sp_rare_01', rarity: 'rare', kind: 'flora' } as const;
    const quote = { shopEpochId: 6, startsAtMs: 100, expiresAtMs: 200, slots: [slot] };
    expect(matchesLiveQuote(quote, 6, slot, 201)).toBe(true);
    expect(matchesLiveQuote(null, 6, slot, 201)).toBe(false);
    expect(matchesLiveQuote(quote, 7, slot, 201)).toBe(false);
    expect(matchesLiveQuote(quote, 6, { ...slot, speciesId: 'offline-stock' }, 201)).toBe(false);
    expect(matchesLiveQuote(quote, 6, { ...slot, price: 1 }, 201)).toBe(false);
  });
  it('keeps a previous epoch valid through grace and reuses its key after rollover', () => {
    const epoch = { shopEpochId: 13, startsAtMs: 2_000, expiresAtMs: 302_000, slots: [] };
    const graceEnd = epoch.expiresAtMs + BELL_JAR.graceSeconds * 1_000;
    expect(exchangePhase(epoch, epoch.startsAtMs)).toBe('current');
    expect(exchangePhase(epoch, epoch.expiresAtMs)).toBe('grace');
    expect(exchangePhase(epoch, graceEnd)).toBe('grace');
    expect(exchangePhase(epoch, graceEnd + 1)).toBe('expired');
    const priorKey = exchangeKey('account', epoch.shopEpochId, 4);
    expect(exchangeKey('account', epoch.shopEpochId, 4)).toBe(priorKey);
    expect(exchangeKey('account', epoch.shopEpochId + 1, 4)).not.toBe(priorKey);
    expect(exchangeKey('other', epoch.shopEpochId, 4)).not.toBe(priorKey);
  });
});

describe('Store catalog', () => {
  it('derives Best Value and bonus from reference prices', () => {
    expect(bestValue.entry.id).toBe('bs_dew_19999');
    const base = dewdropPacks[0]!;
    for (const pack of dewdropPacks) {
      expect(bestValue.amount / bestValue.priceCents).toBeGreaterThanOrEqual(pack.amount / pack.priceCents);
      expect(bundleBonus(pack)).toBe(Math.floor((pack.amount / pack.priceCents / (base.amount / base.priceCents) - 1) * 100));
    }
    expect(dewdropPacks.some(pack => pack.entry.id === featuredPackId && pack !== bestValue)).toBe(true);
  });

  it('keeps the shared catalog disclosures and exact purchased fallback amounts', () => {
    expect(totemFootnote).toContain('same bounded cosmetic crafting reward');
    expect(totemFootnote).toContain('in purchased Dewdrops');
    for (const id of ['bs_totem_1999', 'bs_totem_4999', 'bs_totem_9999'] as const) {
      const sku = SKU_REGISTRY[id];
      expect(totemFootnote).toContain(`${sku.fulfillmentFailure.dewdrops.amount.toLocaleString()} for $${(sku.priceCents / 100).toFixed(2)}`);
    }
    expect(prestigeFootnote).toMatch(/permanent.*one purchase per item.*restorable/i);
  });

  it('offers Starter only after a confirmed harvest and respects an account-specific decline', () => {
    const storage = memoryStorage();
    expect(starterOffer(storage, 'grower', undefined, 200).visible).toBe(false);
    const confirmed = starterOffer(storage, 'grower', 100, 200);
    expect(confirmed.visible).toBe(true);
    confirmed.decline();
    expect(starterOffer(storage, 'grower', 100, 300).visible).toBe(false);
    expect(starterOffer(storage, 'neighbor', 100, 300).visible).toBe(true);
  });
  it('contains every engine SKU exactly once and resolves permanent item IDs', () => {
    expect(catalog.map(entry => entry.id).sort()).toEqual(Object.keys(SKU_REGISTRY).sort());
    expect(new Set(catalog.map(entry => entry.group))).toEqual(new Set(catalogGroups));
    const entry = catalog.find(item => item.id === 'bs_arch_9999')!;
    const products = selectableProductIds(entry);
    expect(products).toHaveLength(SKU_REGISTRY.bs_arch_9999.entitlements.itemCount);
    expect(products[0]).toBe('bs_arch_9999.01');
    expect(new Set(products).size).toBe(products.length);
  });

  it('respects eligibility, cooling off, suppression and the offer cap', () => {
    const now = 1_000_000_000;
    expect(canShowOffer(false, now, { shownAt: [] }, false)).toBe(false);
    expect(canShowOffer(true, now, { shownAt: [], declinedAt: now - 47 * 3_600_000 }, false)).toBe(false);
    expect(canShowOffer(true, now, { shownAt: [], declinedAt: now - 48 * 3_600_000 }, false)).toBe(true);
    expect(canShowOffer(true, now, { shownAt: [now - 10 * 60_000] }, true)).toBe(false);
    expect(canShowOffer(true, now, { shownAt: [now - 1 * 3_600_000, now - 2 * 3_600_000] }, true)).toBe(false);
  });

  it('never loads the native SDK without the platform key and module', async () => {
    const open = vi.fn(() => { throw new Error('unreachable'); });
    const noKey = await loadBilling(undefined, 'account', true, open);
    const noNative = await loadBilling('public-key', 'account', false, open);
    expect(open).not.toHaveBeenCalled();
    expect(noKey.availability).toBe('unavailable');
    expect(noNative.availability).toBe('unavailable');
    expect(await noNative.products(['bs_dew_099'])).toEqual([]);
    await expect(noNative.purchase('bs_dew_099')).rejects.toThrow(/does not include/);
  });

  it('rejects a reservation with inconsistent weather', () => {
    const data = { sku: 'bs_totem_9999', guildId: 'guild', reservationId: 'reservation', expiresAtMs: 10_000,
      sponsorshipOnly: true, status: 'reserved', weather: 'prismatic' };
    expect(decodeTotemReservation(data)).toEqual(data);
    expect(() => decodeTotemReservation({ ...data, weather: 'aurora' })).toThrow(ApiProtocolError);
  });
});

describe('Store offer telemetry', () => {
  it('records offers once when they reach the viewport', () => {
    const emit = vi.fn();
    const visit = new StoreOfferVisit('bs_starter_099', emit);
    visit.card(['bs_dew_099', 'bs_dew_499'], { y: 200, height: 160 });
    visit.viewport(220);
    expect(emit).not.toHaveBeenCalled();
    visit.viewport(220, 60);
    visit.viewport(220, 180);
    expect(emit.mock.calls).toEqual([
      ['offer_impression', 'bs_dew_099'],
      ['offer_impression', 'bs_dew_499'],
    ]);
    visit.closeStore();
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('waits until a sheet is presented and counts dismissal without duplicating the exit', () => {
    const emit = vi.fn();
    const visit = new StoreOfferVisit('bs_starter_099', emit);
    visit.openSheet('bs_starter_099');
    visit.card(['bs_dew_099'], { y: 80, height: 160 });
    visit.viewport(260);
    expect(emit).not.toHaveBeenCalled();
    visit.showSheet();
    visit.closeSheet();
    visit.closeStore();
    expect(emit.mock.calls).toEqual([
      ['offer_impression', 'bs_starter_099'],
      ['offer_dismissed', 'bs_starter_099'],
      ['offer_impression', 'bs_dew_099'],
    ]);
  });

  it.each([true, false])('waits for a pending payment on exit (purchased=%s)', purchased => {
    const emit = vi.fn();
    const visit = new StoreOfferVisit('bs_starter_099', emit);
    visit.viewport(400);
    visit.card(['bs_starter_099'], { y: 80, height: 120 });
    visit.openSheet('bs_starter_099');
    visit.showSheet();
    visit.startPayment('bs_starter_099');
    visit.closeSheet();
    visit.closeStore();
    expect(emit.mock.calls).toEqual([['offer_impression', 'bs_starter_099']]);
    visit.finishPayment(purchased);
    expect(emit).toHaveBeenCalledTimes(purchased ? 1 : 2);
    if (!purchased) expect(emit).toHaveBeenLastCalledWith('offer_dismissed', 'bs_starter_099');
  });
});
