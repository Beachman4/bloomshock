import { randomUUID } from 'expo-crypto';
import { fetch as expoFetch } from 'expo/fetch';
import { useStore } from 'zustand';
import { ApiClient } from '../net/api';
import { ServerClock } from '../net/clock';
import { connectEvents } from '../net/sse';
import { createTelemetryDelivery, createTelemetryQueue } from '../net/telemetry';
import { clearSecureGuestKey, secureGuestKey, storage } from '../platform/native-storage';
import { createGardenStore, type GardenStore } from './store';

export const serverClock = new ServerClock(Date.now);
export const api = new ApiClient(serverClock);
export const telemetry = createTelemetryQueue(storage);
export const gardenStore = createGardenStore({
  deps: { now: Date.now, random: Math.random, id: randomUUID, utcOffsetMinutes: atMs => -new Date(atMs).getTimezoneOffset() },
  storage,
  guestKey: secureGuestKey,
  clearGuestKey: clearSecureGuestKey,
  api,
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
