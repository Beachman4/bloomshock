import { requireOptionalNativeModule } from 'expo';
import type { NativeReplayExporter } from './exporter';

export const nativeReplayExporter = requireOptionalNativeModule<NativeReplayExporter>('BloomshockReplayExporter') ?? undefined;
