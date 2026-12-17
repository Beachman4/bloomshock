import { randomUUID } from 'expo-crypto';
import Constants from 'expo-constants';
import { fetch as expoFetch } from 'expo/fetch';
import { useStore } from 'zustand';
import { ApiClient } from '../net/api';
import { ServerClock } from '../net/clock';
import { createCosmeticsSync } from '../net/cosmetics';
import { connectEvents } from '../net/sse';
import { createTelemetryDelivery, createTelemetryQueue } from '../net/telemetry';
import { clearSecureGuestKey, secureGuestKey, storage } from '../platform/native-storage';
import { nativeInstallAttribution, nativeRankedProof } from '../platform/device-proof';
import { createGardenStore, type GardenStore } from './store';

export const serverClock = new ServerClock(Date.now);
export const api = new ApiClient(serverClock);
export const cosmetics = createCosmeticsSync(storage, api);
export const installAttribution = nativeInstallAttribution(api);
export const rankedDeviceProof = nativeRankedProof(api);
export const telemetry = createTelemetryQueue(storage);
const extra = Constants.expoConfig?.extra;
const testerMarker = typeof extra?.bloomshockTesterMarker === 'string' ? extra.bloomshockTesterMarker : undefined;
export const gardenStore = createGardenStore({
  deps: { now: Date.now, random: Math.random, id: randomUUID, utcOffsetMinutes: atMs => -new Date(atMs).getTimezoneOffset() },
  storage,
  guestKey: secureGuestKey,
  clearGuestKey: clearSecureGuestKey,
  api,
  ...(extra?.bloomshockTesterBuild === true ? { testerBuild: testerMarker ? { marker: testerMarker } : {} } : {}),
  syncInstallAttribution: account => installAttribution.sync(account),
  syncCosmetics: (account, profile) => { void cosmetics.sync(account, profile); },
  enqueueTelemetry: (event, once) => telemetry.enqueue(event, 'server', once),
  openEvents: (onEvent, lastEventId) => connectEvents({ api, fetchStream: expoFetch, random: Math.random, onEvent, lastEventId }),
});

export const telemetryDelivery = createTelemetryDelivery(telemetry, api, () => {
  const state = gardenStore.getState();
  const account = api.authenticatedAccountId;
  return state.mode === 'server' && state.server?.accountId === account ? account : undefined;
}, Date.now);

export function useGarden<T>(select: (state: GardenStore) => T): T {
  return useStore(gardenStore, select);
}
