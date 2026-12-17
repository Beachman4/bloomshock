import { decodeStrikeLog } from './log';
import { REPLAY_FPS, REPLAY_HEIGHT, REPLAY_PEAK_BYTES, REPLAY_WIDTH, replayTimeline } from './timeline';
import { ApiError, ApiProtocolError, ApiUnavailableError, record, type ApiClient } from '../net/api';
import { integer, member, object, text } from '../net/decode-fields';

export interface ReplayRenderRequest {
  readonly strikeLog: string;
  readonly fps: typeof REPLAY_FPS;
  readonly width: typeof REPLAY_WIDTH;
  readonly height: typeof REPLAY_HEIGHT;
  readonly frames: number;
  /** Native measures its own peak and fails if it would reach this exclusive bound. */
  readonly peakBytesExclusive: number;
  readonly videoCodec: 'h264';
  readonly audioCodec: 'aac';
}

export interface ReplayVideo {
  readonly uri: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
}

export interface ReplayCapability {
  readonly available: boolean;
  readonly reason?: string;
  readonly remainingToday?: number;
}

export interface NativeReplayExporter {
  capabilities(): Promise<ReplayCapability>;
  /**
   * Bind a headless Skia GrDirectContext to MediaCodec.createInputSurface() on Android,
   * or an AVAssetWriter CVPixelBuffer pool on iOS. Render and mux bundled AAC on the
   * native side. The bridge accepts only the strike log and returns a local file URI.
   */
  exportReplay(request: ReplayRenderRequest): Promise<ReplayVideo>;
}

export interface ReplayWorkerAdapter {
  capabilities(): Promise<ReplayCapability>;
  render(request: ReplayRenderRequest, options?: ReplayExportOptions): Promise<ReplayVideo>;
}

export type ReplayExportProgress = 'checking' | 'rendering' | 'submitting' | 'queued';
export interface ReplayExportOptions {
  signal?: AbortSignal;
  onProgress?(progress: ReplayExportProgress): void;
}

export const unavailableReplayWorker: ReplayWorkerAdapter = {
  capabilities: async () => ({ available: false, reason: 'The server can retrieve existing replays but does not accept MP4 render requests.' }),
  render: async () => { throw new Error('Server replay rendering is unavailable.'); },
};

function decodeVideo(value: Record<string, unknown>): ReplayVideo {
  const uri = text(value.uri ?? value.downloadUrl);
  try {
    if (value.width === REPLAY_WIDTH && value.height === REPLAY_HEIGHT && value.fps === REPLAY_FPS &&
        new URL(uri).protocol === 'https:') return { uri, width: REPLAY_WIDTH, height: REPLAY_HEIGHT, fps: REPLAY_FPS };
  } catch (error) {
    throw new ApiProtocolError('Invalid replay export result.', { cause: error });
  }
  throw new ApiProtocolError('Invalid replay export result.');
}

export function decodeReplayExport(value: unknown) {
  const data = object(value);
  const status = member(data.status, ['queued', 'ready', 'failed'] as const);
  const metadata = { jobId: text(data.jobId), replayId: text(data.replayId), shareCode: data.shareCode == null ? null : text(data.shareCode) };
  if (status === 'ready') return { ...metadata, status, video: decodeVideo(data) };
  if (status === 'failed') return { ...metadata, status, error: text(data.error) };
  return { ...metadata, status };
}

export function fetchReplayExport(api: ApiClient, jobId: string, code?: string, signal?: AbortSignal) {
  const query = code === undefined ? '' : '?code=' + encodeURIComponent(code);
  return api.request(`/v1/replays/export/${encodeURIComponent(jobId)}${query}`, decodeReplayExport, signal ? { signal } : {});
}

function waitForReplayPoll(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('Replay export cancelled.')); return; }
    const cancel = () => {
      clearTimeout(timer);
      reject(new Error('Replay export cancelled.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, 2_000);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

export function authenticatedReplayWorker(api: ApiClient, wait = waitForReplayPoll): ReplayWorkerAdapter {
  return {
    async capabilities() {
      if (!api.authenticated) return { available: false, reason: 'Sign in to export an MP4 through the server.' };
      try {
        return await api.request('/v1/replays/export/capabilities', value => {
          const response = record(value);
          if (typeof response?.available !== 'boolean') throw new ApiProtocolError('Invalid replay export capability.');
          return { available: response.available, ...(response.reason === undefined ? {} : { reason: text(response.reason) }),
            ...(response.remainingToday === undefined ? {} : { remainingToday: integer(response.remainingToday) }) };
        });
      } catch (error) {
        if (error instanceof ApiError && [404, 405, 501].includes(error.status)) return unavailableReplayWorker.capabilities();
        if ((error instanceof ApiError && error.status === 401) || error instanceof ApiUnavailableError) {
          return { available: false, reason: 'Sign in and connect to export an MP4 through the server.' };
        }
        throw error;
      }
    },
    async render(request, { onProgress, signal } = {}) {
      if (!api.authenticated) throw new ApiError(401, 'AUTH_REQUIRED', 'Sign in before exporting a replay.');
      onProgress?.('submitting');
      let job = await api.request('/v1/replays/export', value => {
        const data = object(value);
        return data.status === undefined && data.uri !== undefined
          ? { status: 'ready' as const, video: decodeVideo(data) } : decodeReplayExport(data);
      }, { method: 'POST', body: request, ...(signal ? { signal } : {}) });
      if (job.status === 'queued') onProgress?.('queued');
      for (let poll = 0; job.status === 'queued' && poll < 150; poll++) {
        const { jobId } = job;
        await wait(signal);
        const next = await fetchReplayExport(api, jobId, undefined, signal);
        if (next.jobId !== jobId) throw new ApiProtocolError('Replay export returned a different job.');
        job = next;
      }
      if (job.status === 'ready') return job.video;
      if (job.status === 'failed') throw new Error(job.error === 'REPLAY_RENDER_TIMEOUT'
        ? 'The replay render timed out. Try again.' : 'The replay could not be rendered. Try again.');
      throw new Error('The replay is still queued. Try again to check its progress.');
    },
  };
}

type ExportResult =
  | { readonly status: 'ready'; readonly source: 'native' | 'server'; readonly video: ReplayVideo }
  | { readonly status: 'unavailable' | 'failed'; readonly reason: string };

export async function exportStrikeReplay(
  strikeLog: string, tier: 1 | 2 | 3, native?: NativeReplayExporter, worker = unavailableReplayWorker, options?: ReplayExportOptions,
): Promise<ExportResult> {
  const timeline = replayTimeline(decodeStrikeLog(strikeLog));
  const request: ReplayRenderRequest = { strikeLog, fps: REPLAY_FPS, width: REPLAY_WIDTH, height: REPLAY_HEIGHT,
    frames: timeline.frames, peakBytesExclusive: REPLAY_PEAK_BYTES, videoCodec: 'h264', audioCodec: 'aac' };
  const validate = (video: ReplayVideo, protocol: 'file:' | 'https:') => {
    if (video.width !== REPLAY_WIDTH || video.height !== REPLAY_HEIGHT || video.fps !== REPLAY_FPS ||
        new URL(video.uri).protocol !== protocol) throw new Error('Replay renderer returned an invalid video.');
    return video;
  };
  let nativeError: string | undefined;
  options?.onProgress?.('checking');
  if (tier !== 3 && native) {
    try {
      const capability = await native.capabilities();
      if (capability.available) {
        options?.onProgress?.('rendering');
        return { status: 'ready', source: 'native', video: validate(await native.exportReplay(request), 'file:') };
      }
    } catch (error) {
      nativeError = error instanceof Error ? error.message : 'Native replay rendering failed.';
    }
  }
  try {
    const capability = await worker.capabilities();
    if (capability.available) return { status: 'ready', source: 'server', video: validate(await worker.render(request, options), 'https:') };
    return nativeError ? { status: 'failed', reason: nativeError } :
      { status: 'unavailable', reason: capability.reason ?? 'MP4 replay rendering is unavailable.' };
  } catch (error) {
    return { status: 'failed', reason: error instanceof Error ? error.message : 'Replay rendering failed.' };
  }
}
