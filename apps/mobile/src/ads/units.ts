import { AD_PLACEMENTS, type AdPlacement } from '@bloomshock/telemetry';

const testPublisher = 'ca-app-pub-3940256099942544/';
const testRewarded = {
  android: testPublisher + '5224354917',
  ios: testPublisher + '1712485313',
};

const unavailable = { testUnit: false, reason: 'Ads aren’t available for this reward.' } as const;
type RewardedUnit = typeof unavailable | { readonly unitId: string; readonly testUnit: boolean; readonly reason?: never };

export function resolveRewardedUnits(platform: string, configured: Partial<Record<AdPlacement, string | undefined>>,
  allowTestUnits = false): Readonly<Record<AdPlacement, RewardedUnit>> {
  const candidates = AD_PLACEMENTS.map(placement => configured[placement]?.trim());
  const resolve = (placement: AdPlacement): RewardedUnit => {
    if (platform !== 'android' && platform !== 'ios') return unavailable;
    const unitId = configured[placement]?.trim();
    if (unitId && /^ca-app-pub-\d{16}\/\d{10}$/.test(unitId) && !unitId.startsWith(testPublisher) &&
        candidates.indexOf(unitId) === candidates.lastIndexOf(unitId)) return { unitId, testUnit: false };
    return allowTestUnits ? { unitId: testRewarded[platform], testUnit: true } : unavailable;
  };
  return {
    harvest_bonus: resolve('harvest_bonus'),
    incubator_boost: resolve('incubator_boost'),
    contract_fragment: resolve('contract_fragment'),
    post_raid_shield: resolve('post_raid_shield'),
    restock_peek: resolve('restock_peek'),
    shatter_seed: resolve('shatter_seed'),
  };
}
