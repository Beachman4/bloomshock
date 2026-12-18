import { QueryClientProvider } from '@tanstack/react-query';
import { SplashScreen, Stack } from 'expo-router';
import { StatusBar } from 'react-native';
import { lazy, Suspense, useEffect, useState } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { useAudioLifecycle } from '../src/audio/useAudio';
import { CompensationToast } from '../src/ads/CompensationToast';
import { MilestoneBannerOverlay } from '../src/ui/MilestoneBanner';
import { RewardBurstOverlay } from '../src/ui/RewardBurst';
import { retryAdDelivery } from '../src/ads/useRewardedAd';
import { gardenStore, telemetryDelivery } from '../src/game/native-store';
import { useColdStart } from '../src/links/useColdStart';
import { queryClient } from '../src/net/query';
import { observeForeground } from '../src/platform/app-state';
import { colors, useGameFonts } from '../src/theme';

const ArtworkSnapshotHost = lazy(() => import('../src/renderer/ArtworkSnapshotHost')
  .then(({ ArtworkSnapshotHost }) => ({ default: ArtworkSnapshotHost })));

void SplashScreen.preventAutoHideAsync().catch(() => undefined);
export const unstable_settings = { initialRouteName: '(tabs)' };

export default function Layout() {
  useAudioLifecycle();
  const routed = useColdStart();
  useGameFonts();
  const [renderArt, setRenderArt] = useState(false);
  useEffect(() => {
    if (!routed) return;
    let stop: (() => void) | undefined;
    const start = requestAnimationFrame(() => {
      setRenderArt(true);
      stop = observeForeground(active => {
        const state = gardenStore.getState();
        state.setForeground(active);
        void telemetryDelivery.flush(true);
        if (active) void state.sync().then(() => {
          if (!gardenStore.getState().foreground) return;
          void telemetryDelivery.flush(true);
          retryAdDelivery();
        });
      });
    });
    const update = setInterval(() => {
      const state = gardenStore.getState();
      if (state.foreground) {
        state.tick();
        void telemetryDelivery.flush();
      }
    }, 1_000);
    const sync = setInterval(() => {
      const state = gardenStore.getState();
      if (state.foreground) void state.sync().then(() => {
        if (gardenStore.getState().foreground) retryAdDelivery();
      });
    }, 30_000);
    return () => {
      cancelAnimationFrame(start);
      stop?.();
      gardenStore.getState().setForeground(false);
      clearInterval(update);
      clearInterval(sync);
    };
  }, [routed]);
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.obsidian }}>
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <QueryClientProvider client={queryClient}>
          {renderArt && <Suspense fallback={null}><ArtworkSnapshotHost /></Suspense>}
          <StatusBar barStyle="light-content" />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.obsidian }, animation: 'none' }} />
          {routed && <CompensationToast />}
          <RewardBurstOverlay />
          <MilestoneBannerOverlay />
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
