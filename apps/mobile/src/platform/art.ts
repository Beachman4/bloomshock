import { decodeArtBin } from '@bloomshock/art-pipeline';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { startupCheckpoint } from './first-frame';

export const artModule: number = require('../../../../packages/art-pipeline/generated/art.bin');
let loading: Promise<ReturnType<typeof decodeArtBin>> | undefined;
let decoded: ReturnType<typeof decodeArtBin> | undefined;

export function cachedArtPaths() {
  return decoded;
}

export function loadArtPaths() {
  loading ??= (async () => {
    const asset = await Asset.fromModule(artModule).downloadAsync();
    if (!asset.localUri) throw new Error('Couldn’t load the garden art. Restart the game.');
    const result = decodeArtBin(await new File(asset.localUri).bytes());
    decoded = result;
    startupCheckpoint('art decoded');
    return result;
  })().catch(error => {
    loading = undefined;
    throw error;
  });
  return loading;
}
