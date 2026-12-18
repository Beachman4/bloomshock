import { NativeModules, Platform } from 'react-native';
import type { PurchasesStoreProduct } from 'react-native-purchases';
import { api } from '../game/native-store';
import { track } from '../net/track';
import { loadBilling } from './adapter';

const subscriptionId = 'bs_gh_pass_999';
let identityWork = Promise.resolve();

export async function logoutRevenueCat(): Promise<void> {
  if (!NativeModules?.RNPurchases) return;
  const call = identityWork.then(async () => {
    const { default: Purchases } = await import('react-native-purchases');
    if (await Purchases.isConfigured()) await Purchases.logOut();
  }).catch(() => undefined);
  identityWork = call;
  await call;
}

export function revenueCatBilling(accountId: string | undefined) {
  const key = Platform.OS === 'android' ? process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY
    : Platform.OS === 'ios' ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY : undefined;
  return loadBilling(key, accountId, !!NativeModules.RNPurchases, async (apiKey, appUserID) => {
    const { default: Purchases, PRODUCT_CATEGORY } = await import('react-native-purchases');
    const cache = new Map<string, PurchasesStoreProduct>();
    function withIdentity<T>(action: () => Promise<T>) {
      const call = identityWork.then(async () => {
        if (!await Purchases.isConfigured()) Purchases.configure({ apiKey, appUserID });
        else if (await Purchases.getAppUserID() !== appUserID) await Purchases.logIn(appUserID);
        return action();
      });
      identityWork = call.then(() => undefined, () => undefined);
      return call;
    }
    await withIdentity(async () => undefined);
    return {
      availability: 'available',
      products: productIds => withIdentity(async () => {
        const ordinary = productIds.filter(id => id !== subscriptionId);
        const [oneTime, recurring] = await Promise.all([
          ordinary.length ? Purchases.getProducts(ordinary, PRODUCT_CATEGORY.NON_SUBSCRIPTION) : [],
          productIds.includes(subscriptionId) ? Purchases.getProducts([subscriptionId], PRODUCT_CATEGORY.SUBSCRIPTION) : [],
        ]);
        const products = [...oneTime, ...recurring].flatMap(product => {
          const id = product.identifier.split(':')[0]!;
          if (!productIds.includes(id) || !product.priceString.trim()) return [];
          // A base-plan suffix is a store identifier detail. The server verifies the SKU in its webhook.
          cache.set(id, product);
          return [{ id, localizedPrice: product.priceString, title: product.title }];
        });
        return [...new Map(products.map(product => [product.id, product])).values()];
      }),
      purchase: productId => withIdentity(async () => {
        const product = cache.get(productId);
        if (!product) throw new Error('Not available in your app store.');
        if (api.authenticatedAccountId === appUserID) track('purchase_started', { sku_id: productId });
        const { transaction } = await Purchases.purchaseStoreProduct(product);
        return { transactionId: transaction.transactionIdentifier };
      }),
      restore: () => withIdentity(async () => { await Purchases.restorePurchases(); }),
      owned: () => withIdentity(async () => new Set((await Purchases.getCustomerInfo()).allPurchasedProductIdentifiers
        .map(id => id.split(':')[0]!))),
    };
  });
}
