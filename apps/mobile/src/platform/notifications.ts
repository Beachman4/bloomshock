import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { api, gardenStore } from '../game/native-store';
import { record } from '../net/api';
import { storage } from './native-storage';

export const pushChannels = {
  prismatic_drops: { name: 'Prismatic drops', priority: 'P1' },
  bell_jar_catchup: { name: 'Bell Jar seeds', priority: 'P1' },
  weather_storms: { name: 'Weather and storms', priority: 'P2' },
  guild_totems: { name: 'Guild Storm Totems', priority: 'P2' },
  raids_revenge: { name: 'Raids and revenge', priority: 'P3' },
} as const;

const importance = {
  P1: Notifications.AndroidImportance.DEFAULT,
  P2: Notifications.AndroidImportance.LOW,
  P3: Notifications.AndroidImportance.HIGH,
};

export async function registerPushChannels() {
  if (Platform.OS !== 'android') return;
  await Promise.all(Object.entries(pushChannels).map(([id, channel]) =>
    Notifications.setNotificationChannelAsync(id, { name: channel.name, importance: importance[channel.priority] })));
}

export async function requestProvisionalIosPush() {
  if (Platform.OS !== 'ios') return;
  const permission = await Notifications.getPermissionsAsync();
  if (!permission.granted && permission.canAskAgain && permission.ios?.status === Notifications.IosAuthorizationStatus.NOT_DETERMINED) {
    await Notifications.requestPermissionsAsync({ ios: { allowProvisional: true, allowAlert: true } });
  }
}

/** Called only after the player accepts the FTUE pre-prompt. */
export async function requestPushAfterFtue() {
  await registerPushChannels();
  const permission = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: true } });
  if (permission.granted) {
    storage.set('push.consent', 'true');
    void syncPushDevice();
  }
  return permission;
}

export const getPushPermission = Notifications.getPermissionsAsync;
export const getDevicePushToken = Notifications.getDevicePushTokenAsync;

let registration: Promise<string | undefined> | undefined;

export function syncPushDevice(): Promise<string | undefined> {
  if (registration) return registration;
  const { server } = gardenStore.getState();
  const platform = Platform.OS;
  if (!server || (platform !== 'ios' && platform !== 'android')) {
    return Promise.resolve(undefined);
  }
  const storeKey = 'push.device.' + server.accountId;
  registration = (async () => {
    const permission = await getPushPermission();
    if (!permission.granted || (platform === 'ios' && storage.getString('push.consent') !== 'true' &&
        permission.ios?.status !== Notifications.IosAuthorizationStatus.AUTHORIZED)) return;
    const nativeToken = await getDevicePushToken();
    if (typeof nativeToken.data !== 'string' || !nativeToken.data) return;
    const offset = -new Date().getTimezoneOffset();
    const fingerprint = JSON.stringify([nativeToken.data, offset]);
    const cached: unknown = JSON.parse(storage.getString(storeKey) ?? 'null');
    if (record(cached)?.fingerprint === fingerprint && typeof record(cached)?.deviceId === 'string') {
      return record(cached)!.deviceId as string;
    }
    const result = await api.request('/v1/push/devices', record, { method: 'POST',
      body: { token: nativeToken.data, platform, utcOffsetMinutes: offset } });
    if (typeof result?.deviceId !== 'string') return;
    storage.set(storeKey, JSON.stringify({ fingerprint, deviceId: result.deviceId }));
    return result.deviceId;
  })().catch(() => undefined).finally(() => { registration = undefined; });
  return registration;
}

export async function recordPushOpened(notificationId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(notificationId)) return;
  const pending = pendingOpens();
  if (!pending.includes(notificationId)) storage.set(openedQueueKey, JSON.stringify([...pending, notificationId].slice(-50)));
  await syncPushOpens();
}

const openedQueueKey = 'push.pending-opens';
let opening: Promise<void> | undefined;

function pendingOpens(): string[] {
  try {
    const value: unknown = JSON.parse(storage.getString(openedQueueKey) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

export function syncPushOpens() {
  if (opening) return opening;
  const { server } = gardenStore.getState();
  if (!server || pendingOpens().length === 0) return Promise.resolve();
  opening = (async () => {
    const key = 'push.device.' + server.accountId;
    let cached: unknown;
    try { cached = JSON.parse(storage.getString(key) ?? 'null'); } catch { /* Register again below. */ }
    const saved = record(cached)?.deviceId;
    const deviceId = typeof saved === 'string' ? saved : await syncPushDevice();
    if (!deviceId) return;
    for (const notificationId of pendingOpens()) {
      try {
        await api.request('/v1/push/opened', record, { method: 'POST', body: { deviceId, notificationId } });
        storage.set(openedQueueKey, JSON.stringify(pendingOpens().filter(id => id !== notificationId)));
      } catch { break; }
    }
  })().finally(() => { opening = undefined; });
  return opening;
}
