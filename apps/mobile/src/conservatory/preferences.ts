import { AccessibilityInfo } from 'react-native';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import type { Rarity } from '@bloomshock/engine';
import { storage } from '../platform/native-storage';

export const alertRarities = ['common', 'rare', 'epic', 'mythic', 'prismatic'] as const satisfies readonly Rarity[];
interface DevicePreferences {
  readonly reducedMotion: boolean;
  readonly mutedAlerts: readonly string[];
}
const key = 'settings.device.v1';

function readPreferences(): DevicePreferences {
  try {
    const data: Partial<DevicePreferences> | null = JSON.parse(storage.getString(key) ?? 'null');
    if (data) return {
      reducedMotion: data.reducedMotion === true,
      mutedAlerts: Array.isArray(data.mutedAlerts) ? data.mutedAlerts.filter(id => typeof id === 'string') : [],
    };
  } catch { /* Invalid preferences fall back to defaults. */ }
  return { reducedMotion: false, mutedAlerts: [] };
}

export const useDevicePreferences = create<DevicePreferences>(() => readPreferences());
export function updateDevicePreferences(values: Partial<DevicePreferences>) {
  const next = { ...useDevicePreferences.getState(), ...values };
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
