import { describe, expect, it, vi } from 'vitest';
import { createOtaController, isOtaBannerRouteAllowed, type OtaAdapter } from '../src/platform/ota';

function fakeAdapter(overrides: Partial<OtaAdapter> = {}): OtaAdapter {
  return {
    isEnabled: true,
    checkForUpdateAsync: vi.fn().mockResolvedValue({ isAvailable: false }),
    fetchUpdateAsync: vi.fn().mockResolvedValue({ isNew: true }),
    reloadAsync: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('OTA updates controller', () => {
  it('stays disabled cleanly when expo-updates is unavailable', async () => {
    const ota = createOtaController({ loadAdapter: async () => null });
    await expect(ota.check()).resolves.toBe('disabled');
    expect(ota.snapshot()).toEqual({
      supported: false, checking: false, ready: false, applying: false, dismissed: false,
    });
  });

  it('downloads an available update, notifies subscribers, and applies via reloadAsync', async () => {
    const adapter = fakeAdapter({
      checkForUpdateAsync: vi.fn().mockResolvedValue({ isAvailable: true }),
      fetchUpdateAsync: vi.fn().mockResolvedValue({ isNew: true }),
    });
    const ota = createOtaController({ loadAdapter: async () => adapter });
    const events: boolean[] = [];
    const unsubscribe = ota.subscribe(() => { events.push(ota.snapshot().ready); });

    await expect(ota.check()).resolves.toBe('ready');
    expect(ota.snapshot().ready).toBe(true);
    expect(ota.snapshot().dismissed).toBe(false);
    expect(events.at(-1)).toBe(true);

    // Dismiss hides floating banner without losing ready state (so Settings can still apply)
    ota.dismiss();
    expect(ota.snapshot().dismissed).toBe(true);
    expect(ota.snapshot().ready).toBe(true);

    await ota.apply();
    expect(adapter.reloadAsync).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('throttles repeated foreground checks unless forced', async () => {
    let clock = 10_000;
    const adapter = fakeAdapter();
    const ota = createOtaController({
      loadAdapter: async () => adapter,
      now: () => clock,
      minCheckIntervalMs: 300_000,
    });

    await expect(ota.check()).resolves.toBe('up_to_date');
    clock += 60_000;
    await expect(ota.check()).resolves.toBe('throttled');
    await expect(ota.check(true)).resolves.toBe('up_to_date');
    expect(adapter.checkForUpdateAsync).toHaveBeenCalledTimes(2);
  });

  it('hides the floating banner during timed raids, Daily Storm, and FTUE', () => {
    expect(isOtaBannerRouteAllowed('/')).toBe(true);
    expect(isOtaBannerRouteAllowed('/shop')).toBe(true);
    expect(isOtaBannerRouteAllowed('/hatchery')).toBe(true);
    expect(isOtaBannerRouteAllowed('/social')).toBe(true);
    expect(isOtaBannerRouteAllowed('/settings')).toBe(true);
    expect(isOtaBannerRouteAllowed('/store')).toBe(true);
    expect(isOtaBannerRouteAllowed('/ftue')).toBe(false);
    expect(isOtaBannerRouteAllowed('/raid')).toBe(false);
    expect(isOtaBannerRouteAllowed('/raid/live')).toBe(false);
    expect(isOtaBannerRouteAllowed('/daily')).toBe(false);
    expect(isOtaBannerRouteAllowed('/(tabs)/daily')).toBe(false);
  });
});
