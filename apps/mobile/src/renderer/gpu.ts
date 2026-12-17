import { GPU_TIER_CONFIGS, selectGpuTier, type GpuTier } from '@bloomshock/art-pipeline';
import { requireOptionalNativeModule } from 'expo';
import { File } from 'expo-file-system';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { useFrameCallback, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { create } from 'zustand';
import { storage } from '../platform/native-storage';
import { startupCheckpoint } from '../platform/first-frame';
import { setArtTier } from './bake-native';

interface GpuBenchmark { readonly tier: GpuTier; readonly ramGb: number | null; readonly p95FrameMs: number | null }
const benchmarkKey = 'renderer.gpu.v1';
function deviceRamGb(): number | null {
  const memory = requireOptionalNativeModule<{ totalMemory?: number }>('ExpoDevice')?.totalMemory;
  if (memory && memory > 0) return memory / 1024 ** 3;
  if (Platform.OS === 'android') {
    try {
      const match = /^MemTotal:\s+(\d+)\s+kB/m.exec(new File('file:///proc/meminfo').textSync());
      if (match?.[1]) return Number(match[1]) / 1024 ** 2;
    } catch { /* Some Android builds restrict access to /proc. */ }
  }
  return null;
}
let ramGb: number | null = null;

function initialBenchmark(): GpuBenchmark {
  try {
    const stored: Partial<GpuBenchmark> | null = JSON.parse(storage.getString(benchmarkKey) ?? 'null');
    if (stored && stored.ramGb === ramGb && (stored.tier === 1 || stored.tier === 2 || stored.tier === 3) &&
        typeof stored.p95FrameMs === 'number' && Number.isFinite(stored.p95FrameMs) && stored.p95FrameMs > 0) {
      return { tier: ramGb === null || ramGb < 4 ? 3 : stored.tier, ramGb, p95FrameMs: stored.p95FrameMs };
    }
  } catch { /* A new sample replaces invalid cached preferences. */ }
  return { ramGb, tier: ramGb === null || ramGb < 4 ? 3 : 2, p95FrameMs: null };
}

export const useGpuBenchmark = create<GpuBenchmark>(() => ({ tier: 3, ramGb: null, p95FrameMs: null }));
let initialized = false;

function initializeBenchmark() {
  if (initialized) return;
  initialized = true;
  ramGb = deviceRamGb();
  const benchmark = initialBenchmark();
  setArtTier(benchmark.tier);
  useGpuBenchmark.setState(benchmark);
}

function saveBenchmark(samples: number[]): void {
  if (useGpuBenchmark.getState().p95FrameMs !== null) return;
  const ordered = samples.sort((a, b) => a - b);
  const p95FrameMs = ordered[Math.ceil(ordered.length * 0.95) - 1]!;
  const tier = ramGb === null || ramGb < 4 ? 3 : selectGpuTier(ramGb, p95FrameMs);
  const benchmark = { ramGb, p95FrameMs, tier };
  startupCheckpoint('GPU benchmark finished');
  storage.set(benchmarkKey, JSON.stringify(benchmark));
  setArtTier(tier);
  useGpuBenchmark.setState(benchmark);
}

export function useBenchmarkCanvas(ready: boolean) {
  const finished = useGpuBenchmark(value => value.p95FrameMs !== null);
  const intervals = useSharedValue<number[]>([]);
  const frame = useFrameCallback(({ timeSincePreviousFrame }) => {
    if (timeSincePreviousFrame === null || intervals.value.length === 84) return;
    intervals.modify(value => { value.push(timeSincePreviousFrame); return value; });
    if (intervals.value.length === 84) scheduleOnRN(saveBenchmark, intervals.value.slice(12));
  }, false);
  useEffect(() => {
    if (!ready || finished) return;
    initializeBenchmark();
    const timer = setTimeout(() => {
      frame.setActive(useGpuBenchmark.getState().p95FrameMs === null);
    }, 350);
    return () => { clearTimeout(timer); frame.setActive(false); };
  }, [ready, finished, frame]);
}

export const gpuTarget = (tier: GpuTier) => GPU_TIER_CONFIGS[tier].targetFps;
