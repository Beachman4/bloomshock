import { QueryClientProvider } from '@tanstack/react-query';
import { SplashScreen, Stack, usePathname } from 'expo-router';
import { StatusBar } from 'react-native';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { useAudioLifecycle } from '../src/audio/useAudio';
import { CompensationToast } from '../src/ads/CompensationToast';
import { MilestoneBannerOverlay } from '../src/ui/MilestoneBanner';
import { OtaUpdateBanner } from '../src/ui/OtaUpdateBanner';
import { RewardBurstOverlay } from '../src/ui/RewardBurst';
import { retryAdDelivery } from '../src/ads/useRewardedAd';
import { gardenStore, posthog, telemetryDelivery, useGarden } from '../src/game/native-store';
import { selectFtueComplete } from '../src/game/store';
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
  const pathname = usePathname();
  const accountId = useGarden(state => state.mode === 'server' ? state.server?.accountId : undefined);
  const hasOpened = useRef(false);
  const wasForeground = useRef<boolean | null>(null);
  const sessionStartedAt = useRef<number | null>(null);
  useEffect(() => {
    if (accountId) {
      posthog.identify(accountId);
      void posthog.fetchFlags();
    }
  }, [accountId]);
  useEffect(() => {
    if (pathname) posthog.capture('$screen', { $screen_name: pathname });
  }, [pathname]);
  useEffect(() => {
    const failsafe = setTimeout(() => {
      void SplashScreen.hideAsync().catch(() => undefined);
    }, 4_000);
    return () => clearTimeout(failsafe);
  }, []);
  useEffect(() => {
    if (!routed) return;
    let stop: (() => void) | undefined;
    const start = requestAnimationFrame(() => {
      setRenderArt(true);
      stop = observeForeground(active => {
        const state = gardenStore.getState();
        state.setForeground(active);
        if (active && wasForeground.current !== true) {
          const coldStart = !hasOpened.current;
          hasOpened.current = true;
          wasForeground.current = true;
          sessionStartedAt.current = Date.now();
          posthog.capture('app_opened', {
            cold_start: coldStart,
            mode: state.mode,
            ftue_complete: selectFtueComplete(state),
          });
          void posthog.fetchFlags();
        } else if (!active && wasForeground.current === true) {
          wasForeground.current = false;
          const sessionDurationMs = sessionStartedAt.current !== null
            ? Math.max(0, Date.now() - sessionStartedAt.current)
            : 0;
          sessionStartedAt.current = null;
          posthog.capture('app_backgrounded', { session_duration_ms: sessionDurationMs });
        }
        void telemetryDelivery.flush(true);
        void posthog.flush(true);
        if (active) void state.sync().then(() => {
          if (!gardenStore.getState().foreground) return;
          void telemetryDelivery.flush(true);
          void posthog.flush(true);
          retryAdDelivery();
        });
      });
    });
    const update = setInterval(() => {
      const state = gardenStore.getState();
      if (state.foreground) {
        state.tick();
        void telemetryDelivery.flush();
        void posthog.flush();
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
          {routed && <OtaUpdateBanner />}
          <RewardBurstOverlay />
          <MilestoneBannerOverlay />
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
