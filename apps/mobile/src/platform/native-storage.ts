import { MMKV } from 'react-native-mmkv';
import { randomUUID } from 'expo-crypto';
import { storageWithFallback } from './storage';

export const storage = storageWithFallback(() => new MMKV({ id: 'bloomshock' }));

const deviceKey = 'auth.device.v1';

export async function clearSecureGuestKey() {
  storage.delete(deviceKey);
  const { deleteItemAsync } = await import('expo-secure-store');
  await deleteItemAsync(deviceKey);
}

export async function secureGuestKey(): Promise<string> {
  try {
    const { getItemAsync, setItemAsync, WHEN_UNLOCKED_THIS_DEVICE_ONLY } = await import('expo-secure-store');
    const existing = await getItemAsync(deviceKey);
    if (existing) {
      if (storage.getString(deviceKey)) storage.delete(deviceKey);
      return existing;
    }
    const legacy = storage.getString(deviceKey);
    storage.assertDurable?.();
    const value = legacy ?? randomUUID();
    await setItemAsync(deviceKey, value, { keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    if (await getItemAsync(deviceKey) !== value) throw new Error('Guest credential could not be verified.');
    if (legacy) storage.delete(deviceKey);
    return value;
  } catch (cause) {
    throw new Error('Secure device storage is unavailable. Online actions are paused until it is available.', { cause });
  }
}
