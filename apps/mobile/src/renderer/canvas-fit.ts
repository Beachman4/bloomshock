import type { Transforms3d } from '@shopify/react-native-skia';
import { requireOptionalNativeModule } from 'expo';
import { PixelRatio, Platform } from 'react-native';

let cachedTransform: Transforms3d | undefined;

function computeCanvasTransform(): Transforms3d {
  if (Platform.OS !== 'android') return [];
  try {
    const mod = requireOptionalNativeModule<{ resourceDensity?: () => number }>('BloomshockDevice');
    const skiaDensity = mod?.resourceDensity?.() ?? 0;
    const rnDensity = PixelRatio.get();
    if (!Number.isFinite(skiaDensity) || skiaDensity <= 0 || !Number.isFinite(rnDensity) || rnDensity <= 0) {
      return [];
    }
    const ratio = rnDensity / skiaDensity;
    if (Math.abs(ratio - 1) < 0.004) return [];
    return [{ scaleX: ratio }, { scaleY: ratio }];
  } catch {
    return [];
  }
}

/**
 * Aligns Skia's internal drawing coordinate space with React Native's logical dp box without
 * passing Skia's `onSize` prop (which can dereference a null native view pointer on Android Fabric
 * in @shopify/react-native-skia 2.2.12). Reads the exact `resources.displayMetrics.density`
 * passed to `PlatformContext.initHybrid(...)` synchronously and scales by `PixelRatio.get() / density`.
 */
export function useCanvasFit(_width?: number, _height?: number): { readonly transform: Transforms3d } {
  cachedTransform ??= computeCanvasTransform();
  return { transform: cachedTransform };
}
