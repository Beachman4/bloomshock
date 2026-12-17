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

export const totemFootnote = 'All Totems grant the same bounded cosmetic crafting reward. If fulfillment fails after payment, you receive exactly these amounts in purchased Dewdrops: ' +
  totemFallbacks.map(({ priceCents, amount }) => `${amount.toLocaleString()} for ${referencePrice(priceCents)}`).join(' · ') + '.';

export const prestigeFootnote = 'Permanent, one purchase per item, restorable.';
