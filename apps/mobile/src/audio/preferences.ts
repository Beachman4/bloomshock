export interface SoundPreferences {
  readonly soundEnabled: boolean;
  readonly masterVolume: number;
  readonly sfxEnabled: boolean;
  readonly sfxVolume: number;
  readonly ambienceEnabled: boolean;
  readonly ambienceVolume: number;
}

export interface DevicePreferences extends SoundPreferences {
  readonly reducedMotion: boolean;
  readonly mutedAlerts: readonly string[];
}

function volume(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
}

export function normalizeDevicePreferences(data?: Partial<DevicePreferences> | null): DevicePreferences {
  return {
    reducedMotion: data?.reducedMotion === true,
    mutedAlerts: Array.isArray(data?.mutedAlerts) ? data.mutedAlerts.filter(id => typeof id === 'string') : [],
    soundEnabled: data?.soundEnabled !== false,
    masterVolume: volume(data?.masterVolume),
    sfxEnabled: data?.sfxEnabled !== false,
    sfxVolume: volume(data?.sfxVolume),
    ambienceEnabled: data?.ambienceEnabled !== false,
    ambienceVolume: volume(data?.ambienceVolume),
  };
}

export function parseDevicePreferences(json?: string): DevicePreferences {
  try { return normalizeDevicePreferences(JSON.parse(json ?? 'null')); }
  catch { return normalizeDevicePreferences(); }
}
