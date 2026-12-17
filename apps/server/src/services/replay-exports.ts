import { execFile } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { utcDay } from '@bloomshock/engine';
import { assertAccountActive } from '../auth.js';
import { HttpError } from '../errors.js';
import { provisional } from '../game-config.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { ReplayExportsRow } from '../store/index.js';
import { isBlocked, matchesSecret } from './moderation.js';
import { replayMediaPath, replayStorageWritable } from './replay-renderer.js';
import { replayFps, replayTimeline } from './replay-timeline.js';

const settings = provisional.replayExport;
export const replayFormat = { format: 'mp4', width: 720, height: 1280, fps: replayFps, dailyLimit: 3 } as const;
export const replayPeakBytes = 16 * 1024 ** 2;
const probeCache = new WeakMap<AppDeps, { expiresAt: number; result: Promise<string | undefined> }>();

function probeFfmpeg() {
  return new Promise<boolean>(resolve => {
    execFile('ffmpeg', ['-version'], { timeout: settings.probeTimeoutMs, windowsHide: true }, error => resolve(!error));
  });
}

async function unavailableReason(deps: AppDeps) {
  if (!deps.replayRenderer) return 'Replay rendering is not configured.';
  const now = deps.clock.now();
  let probe = probeCache.get(deps);
  if (!probe || probe.expiresAt <= now) {
    const result = (async () => {
      const ffmpeg = await Promise.resolve().then(deps.replayFfmpegProbe ?? probeFfmpeg).catch(() => false);
      if (!ffmpeg) return 'FFmpeg is unavailable.';
      if (!await replayStorageWritable(deps.config.replayStorageDir).catch(() => false)) {
        return 'Replay storage is unavailable.';
      }
    })();
    probe = { expiresAt: now + settings.probeCacheMs, result };
    probeCache.set(deps, probe);
  }
  return probe.result;
}

export function validateReplayLog(log: string, frames?: number) {
  try {
    const timeline = replayTimeline(log);
    if (frames !== undefined && frames !== timeline.frames) throw new Error('Invalid frame count');
  } catch {
    throw new HttpError(400, 'INVALID_REPLAY_LOG', 'The strike log does not match the replay envelope.');
  }
}

export async function replayCapabilities(deps: AppDeps, accountId: string) {
  const reason = await unavailableReason(deps);
  const usage = await deps.store.read(tx => tx.get('replay_export_usage', { account_id: accountId, day: utcDay(deps.clock.now()) }));
  return { ...replayFormat, available: reason === undefined, remainingToday: replayFormat.dailyLimit - (usage?.count ?? 0),
    ...(reason ? { reason } : {}) };
}

function replayView(row: ReplayExportsRow, owner: boolean) {
  return { jobId: row.id, replayId: row.replay_id, status: row.status, ...(owner ? { shareCode: row.share_code } : {}),
    ...(row.status === 'ready' ? { downloadUrl: row.download_url, uri: row.download_url,
      width: replayFormat.width, height: replayFormat.height, fps: replayFormat.fps } : {}),
    ...(row.status === 'failed' ? { error: row.error } : {}),
  };
}

function exportShareCode(secret: string, jobId: string, counter: number) {
  const mac = createHmac('sha256', secret).update('mp4-export\0').update(jobId);
  if (counter) mac.update('\0' + counter);
  return mac.digest('base64url').slice(0, 12);
}

export async function requestReplayExport(deps: AppDeps, accountId: string, log: string) {
  const reason = await unavailableReason(deps);
  if (reason) throw new HttpError(503, 'REPLAY_EXPORT_UNAVAILABLE', reason);
  const replay_id = createHash('sha256').update(log).digest('hex');
  return deps.store.transaction(async tx => {
    const account = await tx.get('accounts', accountId, { forUpdate: true });
    if (!account) throw new StoreError('missing');
    assertAccountActive(account);
    const [existing] = await tx.find('replay_exports', { account_id: accountId, replay_id }, { limit: 1, forUpdate: true });
    if (existing && existing.status !== 'failed') return replayView(existing, true);
    const now = deps.clock.now();
    const key = { account_id: accountId, day: utcDay(now) };
    const usage = await tx.get('replay_export_usage', key);
    if ((usage?.count ?? 0) >= replayFormat.dailyLimit) {
      throw new HttpError(429, 'REPLAY_EXPORT_LIMIT', 'The daily replay export limit has been reached.');
    }
    if (usage) await tx.update('replay_export_usage', key, { count: usage.count + 1 });
    else await tx.insert('replay_export_usage', { ...key, count: 1 });
    if (existing) return replayView(await tx.update('replay_exports', existing.id, {
      status: 'queued', available_at: now, attempts: 0, error: null,
    }), true);
    const id = deps.ids.next();
    for (let counter = 0; counter < 64; counter++) {
      const share_code = exportShareCode(deps.config.serverSecret, id, counter);
      if (await tx.get('share_replays', share_code)) continue;
      const queued = await tx.insertIfAbsent('replay_exports', {
        id, account_id: accountId, replay_id, share_code, strike_log: log, created_at: now, available_at: now,
      });
      if (queued) return replayView(queued, true);
    }
    throw new Error('Unable to allocate a replay share code');
  });
}

export function replayNotFound() {
  return new HttpError(404, 'REPLAY_NOT_FOUND', 'This replay is unavailable.');
}

export async function getReplayExport(deps: AppDeps, id: string, viewerId?: string, code?: string) {
  if (id.includes('\0')) throw replayNotFound();
  return deps.store.read(async tx => {
    const row = await tx.get('replay_exports', id);
    if (!row) throw replayNotFound();
    const account = await tx.get('accounts', row.account_id);
    if (!account || account.ejected_at !== null) throw replayNotFound();
    const owner = viewerId === row.account_id;
    if (!owner && (!matchesSecret(code, row.share_code) || account.privacy_enabled ||
      (viewerId && await isBlocked(tx, viewerId, account.id)))) throw replayNotFound();
    return replayView(row, owner);
  });
}

export async function processReplayExports(deps: AppDeps) {
  const render = deps.replayRenderer;
  if (!render || await unavailableReason(deps)) return;
  const claimed = await deps.store.transaction(async tx => {
    const now = deps.clock.now();
    const [row] = await tx.find('replay_exports', { status: 'queued' }, {
      lte: { available_at: now }, orderBy: [['available_at', 'asc']], limit: 1, forUpdate: true,
    });
    if (!row) return;
    if (row.attempts >= settings.maxAttempts) {
      await tx.update('replay_exports', row.id, { status: 'failed', error: 'REPLAY_RENDER_TIMEOUT', lease_token: null });
      return;
    }
    return tx.update('replay_exports', row.id, {
      lease_token: deps.ids.next(), available_at: now + settings.leaseMs, attempts: row.attempts + 1,
    });
  });
  if (!claimed) return;
  let url: string | null = null;
  let timeline: ReturnType<typeof replayTimeline> | undefined;
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new Error('Replay renderer timed out'));
    }, settings.renderTimeoutMs);
  });
  try {
    timeline = replayTimeline(claimed.strike_log);
    const rendered = await Promise.race([render(claimed.strike_log, claimed.share_code, controller.signal), deadline]);
    const parsed = new URL(rendered);
    if (!controller.signal.aborted && parsed.protocol === 'https:' && /^https:\/\//i.test(rendered)) url = rendered;
  } catch {
    // The transport exposes a stable error code without renderer details.
  } finally {
    clearTimeout(timeout);
  }
  await deps.store.transaction(async tx => {
    const row = await tx.get('replay_exports', claimed.id, { forUpdate: true });
    if (row?.lease_token !== claimed.lease_token) return;
    if (url !== null && timeline) {
      const localMedia = replayMediaPath + row.share_code + '.mp4';
      const share = {
        kind: timeline.kind, event_log: timeline.eventLog,
        media_url: url === deps.config.publicBaseUrl + localMedia ? localMedia : url,
      };
      // A share from another source can claim the code between allocation and publication.
      const published = await tx.insertIfAbsent('share_replays', {
        ...share, code: row.share_code, account_id: row.account_id, created_at: deps.clock.now(),
      });
      if (!published) {
        for (let counter = 0; counter < 64; counter++) {
          const code = exportShareCode(deps.config.serverSecret, row.id, counter);
          const [exportOwner] = await tx.find('replay_exports', { share_code: code }, { limit: 1 });
          if (exportOwner || await tx.get('share_replays', code)) continue;
          await tx.update('replay_exports', row.id, {
            share_code: code, available_at: deps.clock.now(), lease_token: null, attempts: 0,
          });
          return;
        }
        url = null;
      }
    }
    await tx.update('replay_exports', claimed.id, url === null
      ? { status: 'failed', error: controller.signal.aborted ? 'REPLAY_RENDER_TIMEOUT' : 'REPLAY_RENDER_FAILED', lease_token: null }
      : { status: 'ready', download_url: url, lease_token: null });
  });
}

export const replayExportJobs: readonly PeriodicJob[] = [{
  name: 'replay-exports', intervalMs: settings.sweepIntervalMs, run: processReplayExports,
}];
