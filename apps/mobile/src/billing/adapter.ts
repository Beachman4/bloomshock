export interface BillingProduct {
  readonly id: string;
  readonly localizedPrice: string;
  readonly title: string;
}

export interface BillingAdapter {
  readonly availability: 'available' | 'unavailable';
  readonly reason?: string;
  products(productIds: readonly string[]): Promise<readonly BillingProduct[]>;
  purchase(productId: string): Promise<{ transactionId: string }>;
  restore(): Promise<void>;
  /** Every product this player has ever bought, including one-time offers that cannot be restored. */
  owned(): Promise<ReadonlySet<string>>;
}

export function unavailableBilling(reason: string): BillingAdapter {
  const unavailable = async () => { throw new Error(reason); };
  return { availability: 'unavailable', reason, products: async () => [], purchase: unavailable, restore: unavailable, owned: async () => new Set() };
}

export async function loadBilling(
  key: string | undefined,
  accountId: string | undefined,
  nativeAvailable: boolean,
  open: (key: string, accountId: string) => Promise<BillingAdapter>,
): Promise<BillingAdapter> {
  if (!accountId) return unavailableBilling('Connect to Bloomshock to shop.');
  if (!key?.trim()) return unavailableBilling('The store isn’t available in this version.');
  if (!nativeAvailable) return unavailableBilling('This version does not include purchases.');
  try { return await open(key.trim(), accountId); } catch {
    return unavailableBilling('Can’t reach the app store. Try again later.');
  }
}
