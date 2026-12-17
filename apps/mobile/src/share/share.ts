import { requireOptionalNativeModule } from 'expo';
import { Platform, Share } from 'react-native';
import { planShare, type SharedImage } from './message';

const androidShare = Platform.OS === 'android'
  ? requireOptionalNativeModule<{ share(message: string, contentUri: string, title: string): void }>('BloomshockShare') : null;

export async function shareWithImage(message: string, image: SharedImage | undefined, title: string): Promise<void> {
  const plan = planShare(Platform.OS, message, image, androidShare !== null);
  if (plan.via === 'native') {
    try {
      androidShare!.share(plan.message, plan.contentUri, title);
      return;
    } catch { /* The link matters more than the picture, so fall back to text. */ }
    await Share.share({ message });
    return;
  }
  await Share.share(plan.content);
}
