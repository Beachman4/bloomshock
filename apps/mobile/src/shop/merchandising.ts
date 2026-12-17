import { SKU_REGISTRY } from '@bloomshock/engine';
import { catalog, isTotem, referencePrice } from './catalog';

export const dewdropPacks = catalog.flatMap(entry => {
  const { entitlements, priceCents } = entry.sku;
  if (entry.group !== 'Dewdrops' || !('dewdrops' in entitlements) || !('amount' in entitlements.dewdrops)) return [];
  return [{ entry, amount: entitlements.dewdrops.amount, priceCents }];
}).sort((a, b) => a.priceCents - b.priceCents);

const base = dewdropPacks[0]!;
export const bestValue = dewdropPacks.reduce((best, pack) =>
  pack.amount * best.priceCents > best.amount * pack.priceCents ? pack : best, base);

export const featuredPackId = 'bs_dew_1999';

export function bundleBonus(pack: typeof base): number {
  return Math.floor((pack.amount * base.priceCents - base.amount * pack.priceCents) * 100 / (base.amount * pack.priceCents));
}

export const totemFallbacks = catalog.flatMap(({ id }) => {
  if (!isTotem(id)) return [];
  const sku = SKU_REGISTRY[id];
  return [{ id, priceCents: sku.priceCents, amount: sku.fulfillmentFailure.dewdrops.amount }];
}).sort((a, b) => a.priceCents - b.priceCents);

export const totemFootnote = 'Every Totem gives the same limited cosmetic crafting reward. If your storm can’t be delivered after you pay, you’ll get exactly these amounts in purchased Dewdrops: ' +
  totemFallbacks.map(({ priceCents, amount }) => `${amount.toLocaleString()} for ${referencePrice(priceCents)}`).join(' · ') + '.';

export const prestigeFootnote = 'Permanent. One purchase per item. Restorable anytime.';
