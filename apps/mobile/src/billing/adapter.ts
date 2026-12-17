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
}

export function unavailableBilling(reason: string): BillingAdapter {
  const unavailable = async () => { throw new Error(reason); };
  return { availability: 'unavailable', reason, products: async () => [], purchase: unavailable, restore: unavailable };
}

export async function loadBilling(
  key: string | undefined,
  accountId: string | undefined,
  nativeAvailable: boolean,
  open: (key: string, accountId: string) => Promise<BillingAdapter>,
): Promise<BillingAdapter> {
  if (!accountId) return unavailableBilling('Connect to Bloomshock to make store purchases.');
  if (!key?.trim()) return unavailableBilling('Store billing is unavailable in this build.');
  if (!nativeAvailable) return unavailableBilling('This version of the app does not include store billing.');
  try { return await open(key.trim(), accountId); } catch {
    return unavailableBilling('Store billing could not connect. Try again later.');
  }
}
