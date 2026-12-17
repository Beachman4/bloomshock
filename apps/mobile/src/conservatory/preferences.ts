import { AccessibilityInfo } from 'react-native';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import type { Rarity } from '@bloomshock/engine';
import { normalizeDevicePreferences, parseDevicePreferences, type DevicePreferences } from '../audio/preferences';
import { storage } from '../platform/native-storage';

export const alertRarities = ['common', 'rare', 'epic', 'mythic', 'prismatic'] as const satisfies readonly Rarity[];
const key = 'settings.device.v2';
const legacyKey = 'settings.device.v1';

function loadDevicePreferences(): DevicePreferences {
  const current = storage.getString(key);
  if (current !== undefined) return parseDevicePreferences(current);
  const legacy = storage.getString(legacyKey);
  if (legacy === undefined) return normalizeDevicePreferences();
  const migrated = { ...parseDevicePreferences(legacy), ambienceEnabled: false };
  storage.set(key, JSON.stringify(migrated));
  return migrated;
}

export const useDevicePreferences = create<DevicePreferences>(loadDevicePreferences);
export function updateDevicePreferences(values: Partial<DevicePreferences>) {
  const next = normalizeDevicePreferences({ ...useDevicePreferences.getState(), ...values });
  storage.set(key, JSON.stringify(next));
  useDevicePreferences.setState(next);
}

export function useReducedMotion() {
  const reduced = useDevicePreferences(state => state.reducedMotion);
  const [system, setSystem] = useState(false);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (mounted) setSystem(value); }).catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setSystem);
    return () => { mounted = false; subscription.remove(); };
  }, []);
  return reduced || system;
}
