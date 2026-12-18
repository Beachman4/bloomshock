import { randomUUID } from 'expo-crypto';
import { useCallback, useSyncExternalStore } from 'react';
import type { AdPlacement } from '@bloomshock/telemetry';
import { getAudio } from '../audio/manager';
import { api, gardenStore, posthog, useGarden } from '../game/native-store';
import { storage } from '../platform/native-storage';
import { nativeRewardedAd } from './native-adapter';
import { createRewardedAds, needsPlant, rewardedAdRequest } from './rewarded';

export const rewardedAds = createRewardedAds(api, storage, randomUUID, nativeRewardedAd, () => {
  const state = gardenStore.getState();
  const account = api.authenticatedAccountId;
  return state.mode === 'server' && state.connection === 'online' && state.server?.accountId === account ? account : undefined;
}, () => gardenStore.getState().sync(), () => getAudio()?.playAdReward(), () => posthog.remoteFlags().adsEnabled);

export function retryAdDelivery() {
  void rewardedAds.flushCompletions().catch(() => undefined);
  void rewardedAds.flushAcknowledgements().catch(() => undefined);
}

export function useAdsEnabled(): boolean {
  return useSyncExternalStore(posthog.subscribeFlags, posthog.remoteFlags, posthog.remoteFlags).adsEnabled;
}

export function useRewardedAd(placement: AdPlacement, plantId?: string) {
  const adsEnabled = useAdsEnabled();
  const online = useGarden(state => state.mode === 'server' && state.connection === 'online');
  const state = useSyncExternalStore(rewardedAds.subscribe, rewardedAds.snapshot, rewardedAds.snapshot);
  const show = useCallback(() => rewardedAds.show(placement, plantId), [placement, plantId]);
  const ownRequest = state.request === rewardedAdRequest(placement, plantId);
  const unavailableReason = rewardedAds.unavailableReason(placement);
  return {
    available: adsEnabled && online && api.authenticated && !unavailableReason &&
      (!needsPlant(placement) || !!plantId),
    testUnits: rewardedAds.testUnits(placement),
    status: ownRequest || state.status === 'loading' || state.status === 'showing' ? state.status : 'idle' as const,
    error: adsEnabled ? (unavailableReason ?? (ownRequest ? state.error : null)) : null,
    show,
  };
}
