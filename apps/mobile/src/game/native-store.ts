import { randomUUID } from 'expo-crypto';
import Constants from 'expo-constants';
import { fetch as expoFetch } from 'expo/fetch';
import { Platform } from 'react-native';
import { useStore } from 'zustand';
import { ApiClient } from '../net/api';
import { ServerClock } from '../net/clock';
import { createCosmeticsSync } from '../net/cosmetics';
import { createMobilePostHogClient, posthogEnvConfig } from '../net/posthog';
import { connectEvents } from '../net/sse';
import { createTelemetryDelivery, createTelemetryQueue } from '../net/telemetry';
import { clearSecureGuestKey, secureGuestKey, storage } from '../platform/native-storage';
import { nativeInstallAttribution, nativeRankedProof } from '../platform/device-proof';
import { createGardenStore, type GardenStore } from './store';

const extra = Constants.expoConfig?.extra;
const testerBuild = extra?.bloomshockTesterBuild === true
  ? { ...(typeof extra.bloomshockTesterMarker === 'string' ? { marker: extra.bloomshockTesterMarker } : {}) }
  : undefined;
const testerApiUrl = testerBuild && typeof extra?.bloomshockTesterApiUrl === 'string' ? extra.bloomshockTesterApiUrl : undefined;
export const serverClock = new ServerClock(Date.now);
export const api = new ApiClient(serverClock, testerApiUrl);
export const cosmetics = createCosmeticsSync(storage, api);
export const installAttribution = nativeInstallAttribution(api);
export const rankedDeviceProof = nativeRankedProof(api);
export const telemetry = createTelemetryQueue(storage);
const appVersion = Constants.expoConfig?.version ?? 'unknown';
const buildNumber = Platform.OS === 'ios'
  ? Constants.expoConfig?.ios?.buildNumber ?? 'unknown'
  : Constants.expoConfig?.android?.versionCode != null
    ? String(Constants.expoConfig.android.versionCode)
    : 'unknown';
export const posthog = createMobilePostHogClient({
  ...posthogEnvConfig(),
  storage,
  now: Date.now,
  nextId: randomUUID,
  staticProperties: {
    platform: Platform.OS,
    app_version: appVersion,
    build_number: buildNumber,
    tester_build: Boolean(testerBuild),
  },
});
export const gardenStore = createGardenStore({
  deps: { now: Date.now, random: Math.random, id: randomUUID, utcOffsetMinutes: atMs => -new Date(atMs).getTimezoneOffset() },
  storage,
  guestKey: secureGuestKey,
  clearGuestKey: clearSecureGuestKey,
  api,
  ...(testerBuild ? { testerBuild } : {}),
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
