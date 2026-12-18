import type { ExpoConfig } from 'expo/config';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Load monorepo-root .env.local / .env as fallback for local `eas build` / `expo config`
// invocations inside apps/mobile (never overrides CI / EAS cloud env vars or Vitest stubs).
if (!process.env.VITEST) {
  for (const name of ['.env.local', '.env']) {
    const file = join(__dirname, '..', '..', name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*?)\s*$/);
      if (!match) continue;
      const key = match[1];
      let value = match[2];
      if (!key || value === undefined) continue;
      if (process.env.BLOOMSHOCK_TESTER_BUILD === '0' && /^(EXPO_PUBLIC_TESTER_MARKER|BLOOMSHOCK_TESTER_)/i.test(key)) continue;
      if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
      process.env[key] ??= value;
    }
  }
}

function googleReversedScheme(clientId: string | undefined): string | undefined {
  const match = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\.apps\.googleusercontent\.com$/.exec(clientId?.trim() ?? '');
  return match?.[1] ? `com.googleusercontent.apps.${match[1]}` : undefined;
}

// SDK 54's embedded exporter resolves its entry relative to the app directory.
process.env.EXPO_NO_METRO_WORKSPACE_ROOT = '1';

const backgroundColor = '#0A0D10';
const host = new URL(process.env.EXPO_PUBLIC_WEB_BASE_URL?.trim() || 'https://bloomshock.app').hostname;
const admobSkAdNetworkItems = [
  'cstr6suwn9.skadnetwork',
  '22mmun2rn5.skadnetwork',
  '2fnua5tdw4.skadnetwork',
  '2u9pt9hc89.skadnetwork',
  '3qcr597p9d.skadnetwork',
  '3qy4746246.skadnetwork',
  '3rd42ekr43.skadnetwork',
  '3sh42y64q3.skadnetwork',
  '4468km3ulz.skadnetwork',
  '44jx6755aq.skadnetwork',
  '47vhws6wlr.skadnetwork',
  '4dzt52r2t5.skadnetwork',
  '4fzdc2evr5.skadnetwork',
  '578prtvx9j.skadnetwork',
  '7ug5zh24hu.skadnetwork',
  '8c4e2ghe7u.skadnetwork',
  '8s468mfl3y.skadnetwork',
  '97r2b46745.skadnetwork',
  '9t245vhmpl.skadnetwork',
  'a2p9lx4jpn.skadnetwork',
  'c3frkrj4fj.skadnetwork',
  'c6k4g5qg8m.skadnetwork',
  'cp8zw746q7.skadnetwork',
  'e5fvkxwrpn.skadnetwork',
  'f38h382jlk.skadnetwork',
  'gta9lk7p23.skadnetwork',
  'hs6bdukanm.skadnetwork',
  'k674qkevps.skadnetwork',
  'kbd757ywx3.skadnetwork',
  'kbmxgpxpgc.skadnetwork',
  'klf5c3l5u5.skadnetwork',
  'ludvb6z3bs.skadnetwork',
  'mlmmfzh3r3.skadnetwork',
  'n38lu8286q.skadnetwork',
  'p78axxw29g.skadnetwork',
  'ppxm28t8ap.skadnetwork',
  's39g8k73mm.skadnetwork',
  'su67r6k2v3.skadnetwork',
  't38b2kh725.skadnetwork',
  'tl55sbb4fm.skadnetwork',
  'uw77j35x4d.skadnetwork',
  'v4nxqhlyqp.skadnetwork',
  'v72qych5uu.skadnetwork',
  'v9wttpbfk9.skadnetwork',
  'vutu7akeur.skadnetwork',
  'wg4vff78zm.skadnetwork',
  'wzmmz9fp6w.skadnetwork',
  'y5ghdn5j9k.skadnetwork',
  'yclnxrl5pm.skadnetwork',
  'ydx93a7ass.skadnetwork',
];
const identifier = 'com.the9grounds.bloomshock';
const debugSigning = process.env.BLOOMSHOCK_TESTER_SIGNING === '1';
const testerBuild = process.env.BLOOMSHOCK_TESTER_BUILD === undefined
  ? debugSigning : process.env.BLOOMSHOCK_TESTER_BUILD === '1';
const testerMarker = testerBuild && (process.env.EXPO_PUBLIC_TESTER_MARKER?.trim() || process.env.BLOOMSHOCK_TESTER_BUILD_MARKER?.trim());
const testerApiUrl = testerMarker && process.env.EXPO_PUBLIC_API_URL?.trim();
const storeBuild = !testerBuild && !debugSigning && (process.env.APP_ENV === 'production' ||
  process.env.EAS_BUILD_PROFILE === 'production' || process.env.NODE_ENV === 'production');
const androidAppId = (process.env.ADMOB_ANDROID_APP_ID || process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID)?.trim();
const iosAppId = (process.env.ADMOB_IOS_APP_ID || process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID)?.trim();
const googleIosScheme = googleReversedScheme(process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID);
const googleAndroidScheme = googleReversedScheme(process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID);

if (storeBuild) {
  const buildPlatform = process.env.EAS_BUILD_PLATFORM;
  const targetPlatforms = buildPlatform === 'android' || buildPlatform === 'ios' ? [buildPlatform] : ['android', 'ios'];
  const invalidIds: string[] = [];
  for (const [platform, appId] of [['ANDROID', androidAppId], ['IOS', iosAppId]] as const) {
    if (!appId || !/^ca-app-pub-(?!0{16})\d{16}~(?!0{10})\d{10}$/.test(appId) || appId.startsWith('ca-app-pub-3940256099942544~')) {
      invalidIds.push(`EXPO_PUBLIC_ADMOB_${platform}_APP_ID`);
    }
    if (!targetPlatforms.includes(platform.toLowerCase())) continue;
    const seen = new Set<string>();
    for (const placement of ['HARVEST_BONUS', 'INCUBATOR_BOOST', 'CONTRACT_FRAGMENT', 'POST_RAID_SHIELD', 'RESTOCK_PEEK', 'SHATTER_SEED']) {
      const name = `EXPO_PUBLIC_ADMOB_${platform}_${placement}_AD_UNIT_ID`;
      const id = process.env[name]?.trim();
      if (!id || !/^ca-app-pub-(?!0{16})\d{16}\/(?!0{10})\d{10}$/.test(id) || id.startsWith('ca-app-pub-3940256099942544/') || seen.has(id)) {
        invalidIds.push(name);
      }
      if (id) seen.add(id);
    }
  }
  if (invalidIds.length) throw new Error('Set real, distinct production AdMob IDs for ' + invalidIds.join(', ') + '.');

  const missingKeys = targetPlatforms.map(platform => `EXPO_PUBLIC_REVENUECAT_${platform.toUpperCase()}_KEY`)
    .filter(name => !process.env[name]?.trim());
  if (missingKeys.length) throw new Error('Set production RevenueCat keys for ' + missingKeys.join(', ') + '.');
}
const versionCode = Number(readFileSync(join(__dirname, 'android-version-code.txt'), 'utf8').trim());
if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000) {
  throw new Error('Invalid Android version code.');
}

const appVersion = '1.0.0';
const easProjectId = 'c71a115e-f2c8-436a-a13d-04537e49bdd0';

const config: ExpoConfig = {
  name: 'Bloomshock',
  slug: 'bloomshock',
  owner: 'the-nine-grounds',
  version: appVersion,
  runtimeVersion: appVersion,
  updates: {
    url: `https://u.expo.dev/${easProjectId}`,
    enabled: !debugSigning,
    checkAutomatically: 'ON_LOAD',
    fallbackToCacheTimeout: 0,
    requestHeaders: {
      'expo-channel-name': testerBuild ? 'preview' : 'production',
    },
  },
  scheme: 'bloomshock',
  orientation: 'portrait',
  userInterfaceStyle: 'dark',
  backgroundColor,
  jsEngine: 'hermes',
  icon: './assets/icon.png',
  // expo-constants serializes fresh public config during each Android Gradle build.
  extra: {
    eas: { projectId: easProjectId },
    bloomshockTesterBuild: testerBuild,
    ...(testerMarker ? { bloomshockTesterMarker: testerMarker } : {}),
    ...(testerApiUrl ? { bloomshockTesterApiUrl: testerApiUrl } : {}),
  },
  ios: {
    bundleIdentifier: identifier,
    buildNumber: '17',
    supportsTablet: false,
    usesAppleSignIn: true,
    associatedDomains: [`applinks:${host}`],
    infoPlist: {
      NSPhotoLibraryAddUsageDescription: 'Save Bloomshock share cards to your Photos.',
      ITSAppUsesNonExemptEncryption: false,
      ...(googleIosScheme ? {
        CFBundleURLTypes: [{ CFBundleURLSchemes: ['bloomshock', identifier, googleIosScheme] }],
      } : {}),
    },
  },
  android: {
    package: identifier,
    versionCode,
    googleServicesFile: './google-services.json',
    blockedPermissions: [
      'android.permission.RECORD_AUDIO',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
      'android.permission.FOREGROUND_SERVICE_MICROPHONE',
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
    ],
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor },
    intentFilters: [
      {
        action: 'VIEW', autoVerify: true, category: ['BROWSABLE', 'DEFAULT'],
        data: ['/s/', '/r/', '/d/', '/h/', '/invite/'].map(pathPrefix => ({ scheme: 'https', host, pathPrefix })),
      },
      ...(googleAndroidScheme ? [{
        action: 'VIEW', category: ['BROWSABLE', 'DEFAULT'],
        data: [{ scheme: googleAndroidScheme, pathPrefix: '/oauth2redirect' }],
      }] : []),
    ],
  },
  plugins: [
    ['react-native-google-mobile-ads', {
      androidAppId: androidAppId || 'ca-app-pub-3940256099942544~3347511713',
      iosAppId: iosAppId || 'ca-app-pub-3940256099942544~1458002511',
      delayAppMeasurementInit: true,
      userTrackingUsageDescription: 'Allow Bloomshock to use your device identifier to measure ad performance and deliver relevant rewarded ads.',
      skAdNetworkItems: admobSkAdNetworkItems,
    }],
    'expo-apple-authentication',
    'expo-web-browser',
    'expo-router',
    'expo-font',
    'expo-notifications',
    ['expo-secure-store', { configureAndroidBackup: true }],
    ['expo-audio', { microphonePermission: false, recordAudioAndroid: false }],
    ['expo-splash-screen', { backgroundColor, image: './assets/adaptive-icon.png', imageWidth: 220 }],
    './plugins/with-android-build.cjs',
  ],
};

export default config;
