import type { ExpoConfig } from 'expo/config';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// SDK 54's embedded exporter resolves its entry relative to the app directory.
process.env.EXPO_NO_METRO_WORKSPACE_ROOT = '1';

const backgroundColor = '#0A0D10';
const host = 'bloomshock.the9grounds.com';
const identifier = 'com.the9grounds.bloomshock';
const versionCode = Number(readFileSync(join(__dirname, 'android-version-code.txt'), 'utf8').trim());
if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000) {
  throw new Error('Invalid Android version code.');
}

const config: ExpoConfig = {
  name: 'Bloomshock: Grow Mutant Garden',
  slug: 'bloomshock',
  version: '0.1.0',
  scheme: 'bloomshock',
  orientation: 'portrait',
  userInterfaceStyle: 'dark',
  backgroundColor,
  jsEngine: 'hermes',
  icon: './assets/icon.png',
  // expo-constants serializes fresh public config during each Android Gradle build.
  extra: { bloomshockTesterBuild: process.env.BLOOMSHOCK_TESTER_SIGNING === '1' },
  ios: {
    bundleIdentifier: identifier,
    associatedDomains: [`applinks:${host}`],
  },
  android: {
    package: identifier,
    versionCode,
    googleServicesFile: './google-services.json',
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor },
    intentFilters: [{
      action: 'VIEW', autoVerify: true, category: ['BROWSABLE', 'DEFAULT'],
      data: ['/s/', '/r/', '/d/', '/invite/'].map(pathPrefix => ({ scheme: 'https', host, pathPrefix })),
    }],
  },
  plugins: [
    ['react-native-google-mobile-ads', {
      androidAppId: process.env.ADMOB_ANDROID_APP_ID || process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID || 'ca-app-pub-3940256099942544~3347511713',
      iosAppId: process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID || 'ca-app-pub-3940256099942544~1458002511',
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
