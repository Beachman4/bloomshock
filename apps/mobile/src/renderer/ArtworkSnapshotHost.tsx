import { ATLAS_SIZE } from '@bloomshock/art-pipeline';
import { Skia, SkiaPictureView, type ISkiaViewApi } from '@shopify/react-native-skia';
import { useEffect, useRef } from 'react';
import { AppState, View } from 'react-native';
import { attachSnapshotHost, setArtActive, snapshotDp, snapshotsSupported } from './bake-native';

export function ArtworkSnapshotHost() {
  const stage = useRef<SkiaPictureView>(null);
  const side = snapshotDp(ATLAS_SIZE);
  useEffect(() => {
    if (!snapshotsSupported) return;
    const stop = attachSnapshotHost(async (picture, pixels) => {
      const nativeId = stage.current?.nativeId;
      if (nativeId === undefined) throw new Error('Artwork surface is unavailable.');
      const api = (globalThis as typeof globalThis & { SkiaViewApi?: ISkiaViewApi }).SkiaViewApi;
      if (!api) throw new Error('Artwork surface is unavailable.');
      let measured = api.size(nativeId);
      // React can mount the bridge just before Android creates its TextureView.
      for (let frame = 0; (!measured.width || !measured.height) && frame < 20; frame++) {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        measured = api.size(nativeId);
      }
      if (stage.current?.nativeId !== nativeId || !measured.width || !measured.height) {
        throw new Error('Artwork surface is not ready.');
      }
      api.setJsiProperty(nativeId, 'picture', picture);
      const size = snapshotDp(pixels + 0.01);
      try {
        return await api.makeImageSnapshotAsync(nativeId, Skia.XYWHRect(0, 0, size, size));
      } finally {
        if (stage.current?.nativeId === nativeId) api.setJsiProperty(nativeId, 'picture', null);
      }
    });
    setArtActive(AppState.currentState !== 'background');
    const app = AppState.addEventListener('change', state => setArtActive(state !== 'background'));
    return () => { app.remove(); stop(); };
  }, []);
  if (!snapshotsSupported) return null;
  return <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants"
    style={{ position: 'absolute', width: side, height: side }}>
    <SkiaPictureView ref={stage} style={{ width: side, height: side }} />
  </View>;
}
