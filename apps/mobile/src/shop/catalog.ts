import { OFFER_GOVERNANCE, SKU_REGISTRY, type SkuId } from '@bloomshock/engine';

export const catalogGroups = ['Dewdrops', 'Passes', 'Contextual offers', 'Permanent Collection', 'Guild Storm Totems'] as const;
export type CatalogGroup = typeof catalogGroups[number];
const names = {
  bs_gh_pass_999: 'Greenhouse Pass', bs_season_1499: 'Season Pass', bs_starter_099: 'Welcome Crate',
  bs_starter_299: 'Starter Collection', bs_hatch_499: 'Hatchery Bundle', bs_petset_1999: 'Companion Collection',
  bs_gallery_4999: 'Themed Gallery', bs_arch_9999: 'Conservatories', bs_gal_4999: 'Galleries',
  bs_petevo_4999: 'Pet Evolutions', bs_wx_9999: 'Weather Effects', bs_set_4999: 'Collector Sets',
  bs_totem_1999: 'Blood Moon Totem', bs_totem_4999: 'Aurora Totem', bs_totem_9999: 'Prismatic Totem',
} as const;

export const isTotem = (id: SkuId): id is 'bs_totem_1999' | 'bs_totem_4999' | 'bs_totem_9999' => id.startsWith('bs_totem_');

export function catalogGroup(id: SkuId): CatalogGroup {
  const sku = SKU_REGISTRY[id];
  if (id.startsWith('bs_dew_')) return 'Dewdrops';
  if (isTotem(id)) return 'Guild Storm Totems';
  if (sku.cap === 'once_per_item') return 'Permanent Collection';
  return sku.cap === 'auto_renew' || sku.cap === 'once_per_season' ? 'Passes' : 'Contextual offers';
}

export const catalog = Object.freeze((Object.keys(SKU_REGISTRY) as SkuId[]).map(id =>
  Object.freeze({ id, sku: SKU_REGISTRY[id], group: catalogGroup(id) })));
export type CatalogEntry = typeof catalog[number];

/** Nothing in the game draws these yet, so nobody should be able to pay for them. */
const unrendered: ReadonlySet<SkuId> = new Set<SkuId>([
  'bs_season_1499', 'bs_petset_1999', 'bs_gallery_4999', 'bs_arch_9999', 'bs_gal_4999', 'bs_petevo_4999', 'bs_wx_9999', 'bs_set_4999',
]);
export const isSold = (id: SkuId) => !unrendered.has(id);
/** What the Store may show, price or ask the app store about. */
export const storefront = catalog.filter(entry => isSold(entry.id));

export const starterIds = ['bs_starter_099', 'bs_starter_299'] as const satisfies readonly SkuId[];
export const hatcheryBundleId = 'bs_hatch_499' satisfies SkuId;

export function catalogName({ id, sku }: CatalogEntry) {
  if (id in names) return names[id as keyof typeof names];
  return 'dewdrops' in sku.entitlements && 'amount' in sku.entitlements.dewdrops
    ? `${sku.entitlements.dewdrops.amount.toLocaleString()} Dewdrops` : id;
}

export function referencePrice(priceCents: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(priceCents / 100);
}

export function selectableProductIds({ id, sku }: CatalogEntry, theme?: string): string[] {
  if (sku.cap === 'once_per_item') {
    return Array.from({ length: sku.entitlements.itemCount }, (_, index) => `${id}.${String(index + 1).padStart(2, '0')}`);
  }
  if (sku.cap === 'once_per_theme') return theme && /^[a-z0-9_-]{1,40}$/.test(theme) ? [`${id}.${theme}`] : [];
  return [id];
}

export interface OfferActivity {
  readonly shownAt: readonly number[];
  readonly declinedAt?: number;
}

export function canShowOffer(eligible: boolean, nowMs: number, activity: OfferActivity, unsolicited: boolean): boolean {
  if (!eligible || (activity.declinedAt !== undefined &&
      nowMs - activity.declinedAt < OFFER_GOVERNANCE.declinedSuppressionHours * 3_600_000)) return false;
  if (!unsolicited) return true;
  const recent = activity.shownAt.filter(at => nowMs - at < 24 * 3_600_000);
  return recent.length < OFFER_GOVERNANCE.unsolicitedPerDay &&
    recent.every(at => nowMs - at >= OFFER_GOVERNANCE.cooldownMinutes * 60_000);
}
