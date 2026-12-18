import { IMFellDoublePica_400Regular } from '@expo-google-fonts/im-fell-double-pica/400Regular';
import { BarlowSemiCondensed_600SemiBold } from '@expo-google-fonts/barlow-semi-condensed/600SemiBold';
import { ImageFormat, Skia, type SkCanvas, type SkTypeface } from '@shopify/react-native-skia';
import { Asset } from 'expo-asset';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { loadArtPaths } from '../platform/art';
import { recordPicture } from '../renderer/artwork';
import { rasterSnapshot } from '../renderer/bake-native';
import type { SharedImage } from './message';
import { drawShatterCard, shatterCardSize, type CardFonts, type ShatterCardText } from './shatter-card';

let fonts: Promise<CardFonts> | undefined;

async function readAssetBytes(uri: string): Promise<Uint8Array> {
  try {
    return await new File(uri).bytes();
  } catch {
    const response = await fetch(uri);
    if (!response.ok) throw new Error('Card font could not be loaded.');
    return new Uint8Array(await response.arrayBuffer());
  }
}

async function typeface(module: number): Promise<SkTypeface> {
  const asset = await Asset.fromModule(module).downloadAsync();
  const uri = asset.localUri ?? asset.uri;
  if (!uri) throw new Error('Card font is missing.');
  const data = Skia.Data.fromBytes(await readAssetBytes(uri));
  const face = Skia.Typeface.MakeFreeTypeFaceFromData(data);
  if (!face) throw new Error('Card font could not be read.');
  return face;
}

function loadFonts() {
  return fonts ??= Promise.all([typeface(IMFellDoublePica_400Regular), typeface(BarlowSemiCondensed_600SemiBold)])
    .then(([title, label]) => ({ title, label }))
    .catch(error => { fonts = undefined; throw error; });
}

/** Draws the card on the device, so sharing never waits on a server render. */
export async function shatterImage(id: string, text: ShatterCardText): Promise<SharedImage> {
  return shareCardImage('shatter-' + id, (canvas, faces, descriptors) => drawShatterCard(canvas, text, faces, descriptors));
}

export async function shareCardImage(id: string, draw: (canvas: SkCanvas, faces: CardFonts,
  descriptors: Awaited<ReturnType<typeof loadArtPaths>>) => void): Promise<SharedImage> {
  const [faces, descriptors] = await Promise.all([loadFonts(), loadArtPaths()]);
  const picture = recordPicture(shatterCardSize, shatterCardSize, canvas => draw(canvas, faces, descriptors));
  try {
    const image = rasterSnapshot(picture, shatterCardSize, 1);
    try {
      const directory = new Directory(Paths.cache, 'bloomshock-share');
      directory.create({ idempotent: true, intermediates: true });
      const file = new File(directory, `${id.replace(/[^A-Za-z0-9_-]/g, '')}.png`);
      file.write(image.encodeToBytes(ImageFormat.PNG));
      return { uri: file.uri, ...(Platform.OS === 'android' ? { contentUri: file.contentUri } : {}) };
    } finally { image.dispose(); }
  } finally { picture.dispose(); }
}
