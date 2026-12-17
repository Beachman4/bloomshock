import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { useRef, useState } from 'react';
import { Alert } from 'react-native';
import { Button } from '../ui';
import { peakCard, peakMessage, type Peak } from './peak';
import { shareWithImage } from './share';

export function PeakShareButton({ peak, label }: { readonly peak: Peak; readonly label: string }) {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  async function share() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const card = peakCard(peak);
      const message = peakMessage(card);
      const image = await Promise.all([import('./peak-image'), digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify(card))])
        .then(([{ peakImage }, id]) => peakImage(id, card)).catch(() => undefined);
      await shareWithImage(message, image, label);
    } catch {
      Alert.alert('Couldn’t open sharing', 'Try sharing again in a moment.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return <Button compact label={busy ? 'Opening share…' : label} icon="invite" variant="secondary" disabled={busy} onPress={share} />;
}
