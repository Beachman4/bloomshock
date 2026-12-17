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

const settings = provisional.replayExport;
export const replayFormat = { format: 'mp4', width: 720, height: 1280, fps: 30, dailyLimit: 3 } as const;
export const replayPeakBytes = 16 * 1024 ** 2;
export const replayMaxLogBytes = 4096;
const probeCache = new WeakMap<AppDeps, { expiresAt: number; result: Promise<boolean> }>();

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
    const result = Promise.resolve().then(deps.replayFfmpegProbe ?? probeFfmpeg).catch(() => false);
    probe = { expiresAt: now + settings.probeCacheMs, result };
    probeCache.set(deps, probe);
  }
  return await probe.result ? undefined : 'FFmpeg is unavailable.';
}

export function validateReplayLog(log: string, frames?: number) {
  const invalid = () => new HttpError(400, 'INVALID_REPLAY_LOG', 'The strike log does not match the replay envelope.');
  if (!log.length || log.length > replayMaxLogBytes || /[^\x20-\x7e]/.test(log)) throw invalid();
  let parsed: unknown;
  try { parsed = JSON.parse(log); } catch { throw invalid(); }
  if (!Array.isArray(parsed) || parsed.length !== 7 || parsed[0] !== 1) throw invalid();
  const [, rows, columns, , , pieces, steps] = parsed;
  if (!((rows === 2 && columns === 2) || ((rows === 3 || rows === 4) && columns === 4)) ||
      !Array.isArray(pieces) || pieces.length > rows * columns ||
      !Array.isArray(steps) || steps.length < 1 || steps.length > 8 ||
      (frames !== undefined && frames !== (steps.length > 3 ? 8 : 6) * replayFormat.fps)) throw invalid();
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
    const share_code = createHmac('sha256', deps.config.serverSecret).update('mp4-export\0').update(id).digest('base64url');
    return replayView(await tx.insert('replay_exports', {
      id, account_id: accountId, replay_id, share_code, strike_log: log, created_at: now, available_at: now,
    }), true);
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
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new Error('Replay renderer timed out'));
    }, settings.renderTimeoutMs);
  });
  try {
    const rendered = await Promise.race([render(claimed.strike_log, controller.signal), deadline]);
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
    await tx.update('replay_exports', claimed.id, url === null
      ? { status: 'failed', error: controller.signal.aborted ? 'REPLAY_RENDER_TIMEOUT' : 'REPLAY_RENDER_FAILED', lease_token: null }
      : { status: 'ready', download_url: url, lease_token: null });
  });
}

export const replayExportJobs: readonly PeriodicJob[] = [{
  name: 'replay-exports', intervalMs: settings.sweepIntervalMs, run: processReplayExports,
}];
