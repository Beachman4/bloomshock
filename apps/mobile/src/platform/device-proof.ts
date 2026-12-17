import { requireOptionalNativeModule } from 'expo';
import { digestStringAsync, CryptoDigestAlgorithm } from 'expo-crypto';
import { Platform } from 'react-native';
import { createInstallAttribution } from '../net/attribution';
import { createRankedProof } from '../net/attestation';
import type { ApiClient } from '../net/api';
import { storage } from './native-storage';

const nativeDevice = Platform.OS === 'android' ? requireOptionalNativeModule<{
  readInstallReferrer(): Promise<string | null>;
  requestIntegrityToken(projectNumber: string, requestHash: string): Promise<string>;
}>('BloomshockDevice') : null;

export function nativeInstallAttribution(api: ApiClient) {
  return createInstallAttribution({ api, storage, provider: {
    readReferrer: () => nativeDevice?.readInstallReferrer() ?? Promise.resolve(null),
  } });
}

export function nativeRankedProof(api: ApiClient) {
  const project = process.env.EXPO_PUBLIC_PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER?.trim();
  if (!nativeDevice || !project || !/^\d+$/.test(project)) return () => Promise.resolve(undefined);
  return createRankedProof(api, async challenge => {
    const requestHash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, challenge);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const integrityToken = await Promise.race([
        nativeDevice.requestIntegrityToken(project, requestHash),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Play Integrity timed out.')), 15_000);
        }),
      ]);
      return { platform: 'android', integrityToken };
    } finally {
      clearTimeout(timer);
    }
  });
}
