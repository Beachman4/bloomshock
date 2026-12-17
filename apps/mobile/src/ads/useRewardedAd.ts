import { randomUUID } from 'expo-crypto';
import { useCallback, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import type { AdPlacement } from '@bloomshock/telemetry';
import { api, gardenStore, useGarden } from '../game/native-store';
import { storage } from '../platform/native-storage';
import { nativeRewardedAd } from './native-adapter';
import { createRewardedAds, rewardedAdRequest } from './rewarded';

export const rewardedAds = createRewardedAds(api, storage, randomUUID, nativeRewardedAd, () => {
  const state = gardenStore.getState();
  const account = api.authenticatedAccountId;
  return state.mode === 'server' && state.connection === 'online' && state.server?.accountId === account ? account : undefined;
}, () => gardenStore.getState().refreshAfterNotification());

export function retryAdDelivery() {
  void rewardedAds.flushCompletions().catch(() => undefined);
  void rewardedAds.flushAcknowledgements().catch(() => undefined);
}

export function useRewardedAd(placement: AdPlacement, plantId?: string) {
  const online = useGarden(state => state.mode === 'server' && state.connection === 'online');
  const state = useSyncExternalStore(rewardedAds.subscribe, rewardedAds.snapshot);
  const show = useCallback(() => rewardedAds.show(placement, plantId), [placement, plantId]);
  const ownRequest = state.request === rewardedAdRequest(placement, plantId);
  return {
    available: online && api.authenticated && (Platform.OS === 'android' || Platform.OS === 'ios') &&
      (placement !== 'incubator_boost' || !!plantId),
    testUnits: rewardedAds.testUnits,
    status: ownRequest || state.status === 'loading' || state.status === 'showing' ? state.status : 'idle' as const,
    error: ownRequest ? state.error : null,
    show,
  };
}
