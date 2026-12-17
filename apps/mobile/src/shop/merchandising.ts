import { catalog } from './catalog';

export const dewdropPacks = catalog.flatMap(entry => {
  const { entitlements, priceCents } = entry.sku;
  if (entry.group !== 'Dewdrops' || !('dewdrops' in entitlements) || !('amount' in entitlements.dewdrops)) return [];
  return [{ entry, amount: entitlements.dewdrops.amount, priceCents }];
}).sort((a, b) => a.priceCents - b.priceCents);

const base = dewdropPacks[0]!;
export const bestValue = dewdropPacks.reduce((best, pack) =>
  pack.amount * best.priceCents > best.amount * pack.priceCents ? pack : best, base);

// Back this featured pack with sales data before store release.
export const mostPopularPackId = 'bs_dew_1999';

export function bundleBonus(pack: typeof base): number {
  return Math.floor((pack.amount * base.priceCents - base.amount * pack.priceCents) * 100 / (base.amount * pack.priceCents));
}
