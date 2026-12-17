import { Platform } from 'react-native';
import type { RewardedAdAdapter } from './rewarded';

const configuredUnit = Platform.OS === 'ios'
  ? process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_AD_UNIT_ID
  : process.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_AD_UNIT_ID;
const unitId = configuredUnit || process.env.EXPO_PUBLIC_ADMOB_REWARDED_AD_UNIT_ID;

let initialized: Promise<unknown> | undefined;

export const nativeRewardedAd: RewardedAdAdapter = {
  testUnits: !unitId || unitId.startsWith('ca-app-pub-3940256099942544/'),
  async present(options, callbacks) {
    const { default: mobileAds, RewardedAd, RewardedAdEventType, AdEventType, TestIds } =
      await import('react-native-google-mobile-ads');
    initialized ??= mobileAds().initialize().catch(error => {
      initialized = undefined;
      throw error;
    });
    await initialized;
    const ad = RewardedAd.createForAdRequest(unitId || TestIds.REWARDED, {
      requestNonPersonalizedAdsOnly: true,
      serverSideVerificationOptions: options,
    });
    await new Promise<void>((resolve, reject) => {
      const subscriptions: (() => void)[] = [];
      const loadTimeout = setTimeout(() => finish(new Error('The ad took too long to load. Try again.')), 20_000);
      function finish(error?: unknown) {
        clearTimeout(loadTimeout);
        subscriptions.forEach(unsubscribe => unsubscribe());
        if (error) reject(error);
        else resolve();
      }
      subscriptions.push(
        ad.addAdEventListener(RewardedAdEventType.LOADED, () => {
          clearTimeout(loadTimeout);
          void ad.show().catch(finish);
        }),
        ad.addAdEventListener(AdEventType.OPENED, callbacks.shown),
        ad.addAdEventListener(RewardedAdEventType.EARNED_REWARD, () => {
          try { callbacks.earned(); } catch (error) { finish(error); }
        }),
        ad.addAdEventListener(AdEventType.CLOSED, () => finish()),
        ad.addAdEventListener(AdEventType.ERROR, error => finish('code' in error && typeof error.code === 'string' && error.code.endsWith('no-fill')
          ? new Error('No rewarded ad is available right now. Try again later.') : error)),
      );
      try { ad.load(); } catch (error) { finish(error); }
    });
  },
};
