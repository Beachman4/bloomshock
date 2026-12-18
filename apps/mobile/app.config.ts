import type { ExpoConfig } from 'expo/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// SDK 54's embedded exporter resolves its entry relative to the app directory.
process.env.EXPO_NO_METRO_WORKSPACE_ROOT = '1';

const backgroundColor = '#0A0D10';
const host = new URL(process.env.EXPO_PUBLIC_WEB_BASE_URL?.trim() || 'https://bloomshock.the9grounds.com').hostname;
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

const config: ExpoConfig = {
  name: 'Bloomshock',
  slug: 'bloomshock',
  version: '0.1.0',
  scheme: 'bloomshock',
  orientation: 'portrait',
  userInterfaceStyle: 'dark',
  backgroundColor,
  jsEngine: 'hermes',
  icon: './assets/icon.png',
  // expo-constants serializes fresh public config during each Android Gradle build.
  extra: {
    bloomshockTesterBuild: testerBuild,
    ...(testerMarker ? { bloomshockTesterMarker: testerMarker } : {}),
    ...(testerApiUrl ? { bloomshockTesterApiUrl: testerApiUrl } : {}),
  },
  ios: {
    bundleIdentifier: identifier,
    buildNumber: '10',
    associatedDomains: [`applinks:${host}`],
    infoPlist: {
      NSPhotoLibraryAddUsageDescription: 'Save Bloomshock share cards to your Photos.',
      ITSAppUsesNonExemptEncryption: false,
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
    intentFilters: [{
      action: 'VIEW', autoVerify: true, category: ['BROWSABLE', 'DEFAULT'],
      data: ['/s/', '/r/', '/d/', '/h/', '/invite/'].map(pathPrefix => ({ scheme: 'https', host, pathPrefix })),
    }],
  },
  plugins: [
    ['react-native-google-mobile-ads', {
      androidAppId: androidAppId || 'ca-app-pub-3940256099942544~3347511713',
      iosAppId: iosAppId || 'ca-app-pub-3940256099942544~1458002511',
      delayAppMeasurementInit: true,
    }],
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
