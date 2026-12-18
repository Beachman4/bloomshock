import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  appState: { currentState: 'active' },
  gatherConsent: vi.fn(),
  getConsentInfo: vi.fn(),
  showPrivacyOptionsForm: vi.fn(),
  initialize: vi.fn(),
  createAd: vi.fn(),
}));

vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: sdk.appState }));
vi.mock('react-native-google-mobile-ads', () => ({
  default: () => ({ initialize: sdk.initialize }),
  AdsConsent: { gatherConsent: sdk.gatherConsent, getConsentInfo: sdk.getConsentInfo, showPrivacyOptionsForm: sdk.showPrivacyOptionsForm },
  AdsConsentPrivacyOptionsRequirementStatus: { REQUIRED: 'required' },
  RewardedAd: { createForAdRequest: sdk.createAd },
  RewardedAdEventType: { LOADED: 'loaded', EARNED_REWARD: 'earned' },
  AdEventType: { OPENED: 'opened', CLOSED: 'closed', ERROR: 'error' },
}));

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubGlobal('__DEV__', true);
  sdk.appState.currentState = 'active';
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const verification = { userId: 'gardener', customData: 'signed-attempt' };
const callbacks = () => ({ shown: vi.fn(), earned: vi.fn() });

it('blocks the iOS consent prompt when inactive and blocks ad requests when UMP refuses', async () => {
  const { nativeRewardedAd } = await import('../src/ads/native-adapter');
  const signal = new AbortController().signal;
  sdk.appState.currentState = 'inactive';
  await expect(nativeRewardedAd.present('harvest_bonus', verification, callbacks(), signal)).rejects.toThrow('Return to Bloomshock');
  expect(sdk.gatherConsent).not.toHaveBeenCalled();
  sdk.appState.currentState = 'active';
  sdk.gatherConsent.mockResolvedValue({ canRequestAds: false });
  await expect(nativeRewardedAd.present('harvest_bonus', verification, callbacks(), signal)).rejects.toThrow('privacy choices');
  expect(sdk.initialize).not.toHaveBeenCalled();
  expect(sdk.createAd).not.toHaveBeenCalled();
});

it('waits for UMP, requests a non-personalized ad and cleans up when the SDK never closes', async () => {
  vi.useFakeTimers();
  const { nativeRewardedAd, AD_SHOW_TIMEOUT_MS } = await import('../src/ads/native-adapter');
  let resolveConsent!: (value: { canRequestAds: boolean }) => void;
  let consentOpened!: () => void;
  const waitingForConsent = new Promise<void>(resolve => { consentOpened = resolve; });
  sdk.gatherConsent.mockImplementation(() => new Promise(resolve => { resolveConsent = resolve; consentOpened(); }));
  sdk.initialize.mockResolvedValue(undefined);
  let didLoad!: () => void;
  const loading = new Promise<void>(resolve => { didLoad = resolve; });
  const events = new Map<string, () => void>();
  const unsubscribed = vi.fn();
  const show = vi.fn(async () => undefined);
  sdk.createAd.mockReturnValue({
    load: didLoad,
    show,
    addAdEventListener(event: string, listener: () => void) {
      events.set(event, listener);
      return () => { events.delete(event); unsubscribed(event); };
    },
  });

  const listeners = callbacks();
  const presentation = nativeRewardedAd.present('harvest_bonus', verification, listeners, new AbortController().signal);
  const result = expect(presentation).rejects.toThrow('The ad did not finish');
  await waitingForConsent;
  expect(sdk.initialize).not.toHaveBeenCalled();
  resolveConsent({ canRequestAds: true });
  await loading;
  expect(sdk.createAd).toHaveBeenCalledWith('ca-app-pub-3940256099942544/1712485313', {
    requestNonPersonalizedAdsOnly: true, serverSideVerificationOptions: verification,
  });
  events.get('loaded')!();
  events.get('loaded')!();
  expect(show).toHaveBeenCalledOnce();
  events.get('opened')!();
  expect(listeners.shown).toHaveBeenCalledOnce();
  const stale = events.get('earned')!;
  await vi.advanceTimersByTimeAsync(AD_SHOW_TIMEOUT_MS);
  await result;
  expect(events.size).toBe(0);
  expect(unsubscribed).toHaveBeenCalledTimes(5);
  stale();
  expect(listeners.earned).not.toHaveBeenCalled();

  sdk.getConsentInfo.mockResolvedValue({ canRequestAds: false });
  await expect(nativeRewardedAd.present('harvest_bonus', verification, callbacks(), new AbortController().signal))
    .rejects.toThrow('privacy choices');
  expect(sdk.createAd).toHaveBeenCalledOnce();
});

it.each(['APP_ENV', 'EAS_BUILD_PROFILE', 'NODE_ENV'])('rejects missing or sample IDs in %s production builds', async variable => {
  vi.stubEnv(variable, 'production');
  vi.stubEnv('BLOOMSHOCK_TESTER_SIGNING', '');
  vi.stubEnv('ADMOB_ANDROID_APP_ID', '');
  vi.stubEnv('EXPO_PUBLIC_ADMOB_ANDROID_APP_ID', 'ca-app-pub-3940256099942544~3347511713');
  vi.stubEnv('EXPO_PUBLIC_ADMOB_ANDROID_HARVEST_BONUS_AD_UNIT_ID', 'ca-app-pub-3940256099942544/5224354917');
  vi.stubEnv('EXPO_PUBLIC_ADMOB_ANDROID_CONTRACT_FRAGMENT_AD_UNIT_ID', 'placeholder');
  vi.stubEnv('EXPO_PUBLIC_ADMOB_ANDROID_POST_RAID_SHIELD_AD_UNIT_ID', '');
  await expect(import('../app.config')).rejects.toThrow(
    /EXPO_PUBLIC_ADMOB_ANDROID_APP_ID.*ANDROID_HARVEST_BONUS_AD_UNIT_ID.*ANDROID_CONTRACT_FRAGMENT_AD_UNIT_ID.*ANDROID_POST_RAID_SHIELD_AD_UNIT_ID/);
});

it('allows developer and Android tester builds and sets links from the public web URL', async () => {
  vi.stubEnv('APP_ENV', '');
  vi.stubEnv('EAS_BUILD_PROFILE', '');
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('BLOOMSHOCK_TESTER_BUILD', undefined);
  vi.stubEnv('BLOOMSHOCK_TESTER_SIGNING', '1');
  vi.stubEnv('EXPO_PUBLIC_WEB_BASE_URL', 'https://preview.example.test/');
  const { default: config } = await import('../app.config');
  expect(config.extra?.bloomshockTesterBuild).toBe(true);
  expect(config.ios?.associatedDomains).toEqual(['applinks:preview.example.test']);
  expect(config.android?.intentFilters?.[0]?.data).toEqual(expect.arrayContaining([
    { scheme: 'https', host: 'preview.example.test', pathPrefix: '/s/' },
  ]));
  const { parsePublicLink } = await import('../src/links/routes');
  expect(parsePublicLink('https://preview.example.test/s/token')).toEqual({ kind: 'sos', token: 'token' });
  expect(parsePublicLink('https://bloomshock.the9grounds.com/s/token')).toEqual({ kind: 'sos', token: 'token' });
});

it('configures iOS tablet lock, ATT/SKAdNetwork AdMob plugin fields, canonical web host, and legacy API host', async () => {
  vi.stubEnv('APP_ENV', '');
  vi.stubEnv('EAS_BUILD_PROFILE', '');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('EXPO_PUBLIC_WEB_BASE_URL', '');
  const { default: config } = await import('../app.config');
  const { DEFAULT_API_URL } = await import('../src/net/api');
  expect(DEFAULT_API_URL).toBe('https://bloomshock.the9grounds.com');
  expect(config.ios?.supportsTablet).toBe(false);
  expect(config.ios?.associatedDomains).toEqual(['applinks:bloomshock.app']);
  expect(config.android?.intentFilters?.[0]?.data).toEqual(expect.arrayContaining([
    { scheme: 'https', host: 'bloomshock.app', pathPrefix: '/s/' },
  ]));
  const admobPlugin = config.plugins?.find(
    (entry): entry is [string, Record<string, unknown>] => Array.isArray(entry) && entry[0] === 'react-native-google-mobile-ads',
  );
  expect(admobPlugin?.[1]).toMatchObject({
    delayAppMeasurementInit: true,
    userTrackingUsageDescription: 'Allow Bloomshock to use your device identifier to measure ad performance and deliver relevant rewarded ads.',
  });
  expect(admobPlugin?.[1]?.skAdNetworkItems).toEqual(expect.arrayContaining([
    'cstr6suwn9.skadnetwork', '4fzdc2evr5.skadnetwork', '2fnua5tdw4.skadnetwork', 'ydx93a7ass.skadnetwork',
  ]));
});

it('embeds the marker and API URL for Firebase testers with release signing', async () => {
  vi.stubEnv('APP_ENV', 'production');
  vi.stubEnv('BLOOMSHOCK_TESTER_BUILD', '1');
  vi.stubEnv('BLOOMSHOCK_TESTER_SIGNING', '0');
  vi.stubEnv('EXPO_PUBLIC_TESTER_MARKER', ' example-marker-for-a-firebase-build ');
  vi.stubEnv('EXPO_PUBLIC_API_URL', ' https://test-api.example.test ');
  const { default: config } = await import('../app.config');
  expect(config.extra).toMatchObject({ bloomshockTesterBuild: true,
    bloomshockTesterMarker: 'example-marker-for-a-firebase-build', bloomshockTesterApiUrl: 'https://test-api.example.test' });
});

it('lets explicit build classification override debug signing and leaves tester config out', async () => {
  vi.stubEnv('BLOOMSHOCK_TESTER_BUILD', '0');
  vi.stubEnv('BLOOMSHOCK_TESTER_SIGNING', '1');
  vi.stubEnv('EXPO_PUBLIC_TESTER_MARKER', 'example-marker-for-a-firebase-build');
  const { default: config } = await import('../app.config');
  expect(config.extra).toEqual({
    eas: { projectId: 'c71a115e-f2c8-436a-a13d-04537e49bdd0' },
    bloomshockTesterBuild: false,
  });
});

it('opens UMP privacy options when Google requires the entry point', async () => {
  const { requiresAdPrivacyOptions, openAdPrivacyOptions } = await import('../src/ads/native-adapter');
  sdk.getConsentInfo.mockResolvedValueOnce({ privacyOptionsRequirementStatus: 'not_required' })
    .mockResolvedValueOnce({ privacyOptionsRequirementStatus: 'required' });
  await expect(requiresAdPrivacyOptions()).resolves.toBe(false);
  await expect(requiresAdPrivacyOptions()).resolves.toBe(true);
  await openAdPrivacyOptions();
  expect(sdk.showPrivacyOptionsForm).toHaveBeenCalledOnce();
});
