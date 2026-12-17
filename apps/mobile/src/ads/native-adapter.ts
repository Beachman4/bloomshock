import Constants from 'expo-constants';
import { AppState, Platform } from 'react-native';
import type { AdsConsentInfo } from 'react-native-google-mobile-ads';
import type { RewardedAdAdapter } from './rewarded';
import { resolveRewardedUnits } from './units';

const configured = Platform.OS === 'ios' ? {
  harvest_bonus: process.env.EXPO_PUBLIC_ADMOB_IOS_HARVEST_BONUS_AD_UNIT_ID,
  incubator_boost: process.env.EXPO_PUBLIC_ADMOB_IOS_INCUBATOR_BOOST_AD_UNIT_ID,
  contract_fragment: process.env.EXPO_PUBLIC_ADMOB_IOS_CONTRACT_FRAGMENT_AD_UNIT_ID,
  post_raid_shield: process.env.EXPO_PUBLIC_ADMOB_IOS_POST_RAID_SHIELD_AD_UNIT_ID,
  restock_peek: process.env.EXPO_PUBLIC_ADMOB_IOS_RESTOCK_PEEK_AD_UNIT_ID,
  shatter_seed: process.env.EXPO_PUBLIC_ADMOB_IOS_SHATTER_SEED_AD_UNIT_ID,
} : {
  harvest_bonus: process.env.EXPO_PUBLIC_ADMOB_ANDROID_HARVEST_BONUS_AD_UNIT_ID,
  incubator_boost: process.env.EXPO_PUBLIC_ADMOB_ANDROID_INCUBATOR_BOOST_AD_UNIT_ID,
  contract_fragment: process.env.EXPO_PUBLIC_ADMOB_ANDROID_CONTRACT_FRAGMENT_AD_UNIT_ID,
  post_raid_shield: process.env.EXPO_PUBLIC_ADMOB_ANDROID_POST_RAID_SHIELD_AD_UNIT_ID,
  restock_peek: process.env.EXPO_PUBLIC_ADMOB_ANDROID_RESTOCK_PEEK_AD_UNIT_ID,
  shatter_seed: process.env.EXPO_PUBLIC_ADMOB_ANDROID_SHATTER_SEED_AD_UNIT_ID,
};
const units = resolveRewardedUnits(Platform.OS, configured,
  __DEV__ || (Platform.OS === 'android' && Constants.expoConfig?.extra?.bloomshockTesterBuild === true));

let initialized: Promise<unknown> | undefined;
let consentGathered = false;
const adsSdk = () => import('react-native-google-mobile-ads');
let consentFlight: Promise<AdsConsentInfo> | undefined;

function checkCancellation(signal: AbortSignal) {
  if (signal.aborted) throw new Error('The ad was interrupted. Try again.');
}

async function checkAdConsent(signal: AbortSignal) {
  const { AdsConsent } = await adsSdk();
  checkCancellation(signal);
  if (Platform.OS === 'ios' && AppState.currentState !== 'active') {
    throw new Error('Return to Bloomshock before watching an ad.');
  }
  // UMP handles the iOS ATT explainer when configured. Wait for it to finish before initializing ads.
  const consent = consentGathered ? await AdsConsent.getConsentInfo()
    : await (consentFlight ??= AdsConsent.gatherConsent().finally(() => { consentFlight = undefined; }));
  checkCancellation(signal);
  consentGathered = consent.canRequestAds;
  if (!consent.canRequestAds) throw new Error('Your privacy choices are blocking ads right now.');
  if (Platform.OS === 'ios' && AppState.currentState !== 'active') {
    throw new Error('Return to Bloomshock before watching an ad.');
  }
}

export async function requiresAdPrivacyOptions() {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return false;
  const { AdsConsent, AdsConsentPrivacyOptionsRequirementStatus } = await adsSdk();
  return (await AdsConsent.getConsentInfo()).privacyOptionsRequirementStatus === AdsConsentPrivacyOptionsRequirementStatus.REQUIRED;
}

export async function openAdPrivacyOptions() {
  const { AdsConsent } = await adsSdk();
  await AdsConsent.showPrivacyOptionsForm();
}

export const AD_LOAD_TIMEOUT_MS = 20_000;
export const AD_SHOW_TIMEOUT_MS = 75_000;

export const nativeRewardedAd: RewardedAdAdapter = {
  testUnits: placement => units[placement].testUnit,
  unavailableReason: placement => units[placement].reason,
  prepare: checkAdConsent,
  async present(placement, options, callbacks, signal) {
    const unit = units[placement];
    if (unit.reason) throw new Error(unit.reason);
    await checkAdConsent(signal);
    const { default: mobileAds, RewardedAd, RewardedAdEventType, AdEventType } = await adsSdk();
    checkCancellation(signal);
    const initialization = initialized ??= mobileAds().initialize();
    const retryInitialization = () => { if (initialized === initialization) initialized = undefined; };
    signal.addEventListener('abort', retryInitialization, { once: true });
    try { await initialization; }
    catch (error) { retryInitialization(); throw error; }
    finally { signal.removeEventListener('abort', retryInitialization); }
    checkCancellation(signal);
    const ad = RewardedAd.createForAdRequest(unit.unitId, {
      requestNonPersonalizedAdsOnly: true,
      serverSideVerificationOptions: options,
    });
    await new Promise<void>((resolve, reject) => {
      const subscriptions: (() => void)[] = [];
      let settled = false;
      let showing = false;
      let timer = setTimeout(() => finish(new Error('The ad took too long to load. Try again.')), AD_LOAD_TIMEOUT_MS);
      const abort = () => finish(new Error('The ad was interrupted. Try again.'));
      function finish(error?: unknown) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        subscriptions.forEach(unsubscribe => unsubscribe());
        if (error) reject(error);
        else resolve();
      }
      signal.addEventListener('abort', abort, { once: true });
      try {
        subscriptions.push(ad.addAdEventListener(RewardedAdEventType.LOADED, () => {
          if (settled || showing) return;
          showing = true;
          clearTimeout(timer);
          timer = setTimeout(() => finish(new Error('The ad did not finish. Try again.')), AD_SHOW_TIMEOUT_MS);
          try { void ad.show().catch(finish); } catch (error) { finish(error); }
        }));
        subscriptions.push(ad.addAdEventListener(AdEventType.OPENED, () => { if (!settled) callbacks.shown(); }));
        subscriptions.push(ad.addAdEventListener(RewardedAdEventType.EARNED_REWARD, () => {
          if (settled) return;
          try { callbacks.earned(); } catch (error) { finish(error); }
        }));
        subscriptions.push(ad.addAdEventListener(AdEventType.CLOSED, () => finish()));
        subscriptions.push(ad.addAdEventListener(AdEventType.ERROR, error => finish('code' in error && typeof error.code === 'string' && error.code.endsWith('no-fill')
          ? new Error('No ads right now. Try again later.') : error)));
        ad.load();
      } catch (error) { finish(error); }
    });
  },
};
