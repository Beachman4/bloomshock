import Constants from 'expo-constants';
import { Platform } from 'react-native';
import type { RewardedAdAdapter } from './rewarded';
import { resolveRewardedUnits } from './units';

const configured = Platform.OS === 'ios' ? {
  harvest_bonus: process.env.EXPO_PUBLIC_ADMOB_IOS_HARVEST_BONUS_AD_UNIT_ID,
  incubator_boost: process.env.EXPO_PUBLIC_ADMOB_IOS_INCUBATOR_BOOST_AD_UNIT_ID,
  contract_fragment: process.env.EXPO_PUBLIC_ADMOB_IOS_CONTRACT_FRAGMENT_AD_UNIT_ID,
  post_raid_shield: process.env.EXPO_PUBLIC_ADMOB_IOS_POST_RAID_SHIELD_AD_UNIT_ID,
} : {
  harvest_bonus: process.env.EXPO_PUBLIC_ADMOB_ANDROID_HARVEST_BONUS_AD_UNIT_ID,
  incubator_boost: process.env.EXPO_PUBLIC_ADMOB_ANDROID_INCUBATOR_BOOST_AD_UNIT_ID,
  contract_fragment: process.env.EXPO_PUBLIC_ADMOB_ANDROID_CONTRACT_FRAGMENT_AD_UNIT_ID,
  post_raid_shield: process.env.EXPO_PUBLIC_ADMOB_ANDROID_POST_RAID_SHIELD_AD_UNIT_ID,
};
const units = resolveRewardedUnits(Platform.OS, configured,
  __DEV__ || (Platform.OS === 'android' && Constants.expoConfig?.extra?.bloomshockTesterBuild === true));

let initialized: Promise<unknown> | undefined;

export const nativeRewardedAd: RewardedAdAdapter = {
  testUnits: placement => units[placement].testUnit,
  unavailableReason: placement => units[placement].reason,
  async present(placement, options, callbacks) {
    const unit = units[placement];
    if (unit.reason) throw new Error(unit.reason);
    const { default: mobileAds, RewardedAd, RewardedAdEventType, AdEventType } =
      await import('react-native-google-mobile-ads');
    initialized ??= mobileAds().initialize().catch(error => {
      initialized = undefined;
      throw error;
    });
    await initialized;
    const ad = RewardedAd.createForAdRequest(unit.unitId, {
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
