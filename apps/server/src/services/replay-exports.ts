import { execFile } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { utcDay } from '@bloomshock/engine';
import { assertAccountActive } from '../auth.js';
import { HttpError } from '../errors.js';
import { provisional } from '../game-config.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { ReplayExportsRow, ShareReplaysRow, Transaction } from '../store/index.js';
import { isBlocked, matchesSecret } from './moderation.js';
import { replayFilePattern, replayMediaPath, replayPeakBytes, replayStorageWritable } from './replay-renderer.js';
import { encodeGardenReplay, exportReplayTimeline, replayFps, replayTimeline, type ReplayTimeline } from './replay-timeline.js';

const settings = provisional.replayExport;
export const replayFormat = { format: 'mp4', width: 720, height: 1280, fps: replayFps, dailyLimit: 3 } as const;
export { replayPeakBytes };
const probeCache = new WeakMap<AppDeps, { expiresAt: number; result: Promise<string | undefined> }>();
const orphanGraceMs = Math.max(60_000, settings.leaseMs * 2);
const tempReplay = /^\.[a-f0-9-]{36}\.mp4$/;
const renderDirectory = /^\.(?:render|write)-[A-Za-z0-9]{6}$/;

export async function lockReplayStorage(tx: Transaction) {
  const key = 'replay-storage';
  await tx.insertIfAbsent('service_locks', { name: key });
  await tx.get('service_locks', key, { forUpdate: true });
}

async function replayFiles(root: string) {
  try {
    return await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function fileStat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

async function storedBytes(root: string) {
  let bytes = 0;
  for (const file of await replayFiles(root)) {
    if (file.isFile() && replayFilePattern.test(file.name)) bytes += (await fileStat(join(root, file.name)))?.size ?? 0;
  }
  return bytes;
}

export function replayExpiresAt(deps: AppDeps, row: ReplayExportsRow, publishedAt?: number) {
  return (row.completed_at ?? publishedAt ?? row.created_at) + deps.config.replayRetentionMs;
}

export function replayExpired(deps: AppDeps, row: ReplayExportsRow, publishedAt?: number) {
  return row.status !== 'queued' && replayExpiresAt(deps, row, publishedAt) <= deps.clock.now();
}

async function removeReplayExport(tx: Transaction, deps: AppDeps, job: ReplayExportsRow, share?: ShareReplaysRow) {
  const file = job.share_code + '.mp4';
  if (share?.account_id === job.account_id && job.status === 'ready') {
    const now = deps.clock.now();
    await tx.update('share_replays', share.code, { expires_at: Math.min(share.expires_at ?? now, now) });
    if (replayFilePattern.test(file)) {
      if (share.media_url === replayMediaPath + file) {
        await rm(join(deps.config.replayStorageDir, file), { force: true });
      } else if (deps.replayObjectStore && share.media_url === deps.replayObjectStore.publicUrl(file)) {
        await deps.replayObjectStore.delete(file).catch(() => {});
      }
    }
  }
  await tx.delete('replay_exports', job.id);
}

export async function cleanReplayStorage(deps: AppDeps) {
  await deps.store.transaction(async tx => {
    await lockReplayStorage(tx);
    const now = deps.clock.now();
    const cutoff = now - deps.config.replayRetentionMs;
    const root = deps.config.replayStorageDir;
    for (const status of ['ready', 'failed'] as const) {
      const completed = await tx.find('replay_exports', { status }, { lte: { completed_at: cutoff }, limit: 100 });
      const legacy = await tx.find('replay_exports', { status, completed_at: null }, { lte: { created_at: cutoff }, limit: 100 });
      for (const job of [...completed, ...legacy]) {
        const share = await tx.get('share_replays', job.share_code);
        if (replayExpired(deps, job, share?.account_id === job.account_id ? share.created_at : undefined)) {
          await removeReplayExport(tx, deps, job, share);
        }
      }
    }
    for (const entry of await replayFiles(root)) {
      const final = replayFilePattern.test(entry.name);
      const temporary = tempReplay.test(entry.name) || (entry.isDirectory() && renderDirectory.test(entry.name));
      if (!final && !temporary) continue;
      const path = join(root, entry.name);
      const stat = await fileStat(path);
      if (!stat || stat.mtimeMs > Date.now() - orphanGraceMs) continue;
      if (final) {
        const [job] = await tx.find('replay_exports', { share_code: entry.name.slice(0, -4) }, { limit: 1 });
        if (job?.status === 'queued' && job.lease_token && job.available_at > now) continue;
        if (job?.status === 'ready') {
          const share = await tx.get('share_replays', job.share_code);
          if (share?.account_id === job.account_id && share.media_url === replayMediaPath + entry.name) continue;
        }
        if (entry.isDirectory()) continue;
      }
      await rm(path, { force: true, recursive: entry.isDirectory() });
    }
  });
}

function probeFfmpeg() {
  return new Promise<boolean>(resolve => {
    execFile('ffmpeg', ['-version'], { timeout: settings.probeTimeoutMs, windowsHide: true }, error => resolve(!error));
  });
}

async function unavailableReason(deps: AppDeps) {
  if (!deps.replayRenderer) return 'Replay videos aren’t available right now.';
  const now = deps.clock.now();
  let probe = probeCache.get(deps);
  if (!probe || probe.expiresAt <= now) {
    const result = (async () => {
      const ffmpeg = await Promise.resolve().then(deps.replayFfmpegProbe ?? probeFfmpeg).catch(() => false);
      if (!ffmpeg) return 'Replay videos aren’t available right now.';
      if (!await replayStorageWritable(deps.config.replayStorageDir).catch(() => false)) {
        return 'Replay videos aren’t available right now.';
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
    throw new HttpError(400, 'INVALID_REPLAY_LOG', 'We couldn’t read this replay.');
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

export async function requestReplayExport(deps: AppDeps, accountId: string,
  source: string | { stormId: string; frames?: number }) {
  const reason = await unavailableReason(deps);
  if (reason) throw new HttpError(503, 'REPLAY_EXPORT_UNAVAILABLE', reason);
  const replay_id = createHash('sha256').update(typeof source === 'string' ? source : 'garden-storm\0' + source.stormId).digest('hex');
  return deps.store.transaction(async tx => {
    await lockReplayStorage(tx);
    const account = await tx.get('accounts', accountId, { forUpdate: true });
    if (!account) throw new StoreError('missing');
    assertAccountActive(account);
    let [existing] = await tx.find('replay_exports', { account_id: accountId, replay_id }, { limit: 1, forUpdate: true });
    let log: string;
    if (typeof source === 'string') log = source;
    else {
      if (existing) log = existing.strike_log;
      else {
        const row = await tx.get('garden_replays', accountId);
        if (row?.replay.stormId !== source.stormId) throw replayNotFound();
        log = encodeGardenReplay(row.replay);
      }
      if (source.frames !== undefined && source.frames !== exportReplayTimeline(log).frames) {
        throw new HttpError(400, 'INVALID_REPLAY_LOG', 'The frame count does not match this replay.');
      }
    }
    const now = deps.clock.now();
    if (existing?.status === 'queued') return replayView(existing, true);
    if (existing?.status === 'ready') {
      const share = await tx.get('share_replays', existing.share_code);
      if (!replayExpired(deps, existing, share?.created_at)) return replayView(existing, true);
      await removeReplayExport(tx, deps, existing, share);
      existing = undefined;
    }
    const key = { account_id: accountId, day: utcDay(now) };
    const usage = await tx.get('replay_export_usage', key);
    if ((usage?.count ?? 0) >= replayFormat.dailyLimit) {
      throw new HttpError(429, 'REPLAY_EXPORT_LIMIT', 'No more replay videos today. Come back tomorrow.');
    }
    if (usage) await tx.update('replay_export_usage', key, { count: usage.count + 1 });
    else await tx.insert('replay_export_usage', { ...key, count: 1 });
    if (existing) return replayView(await tx.update('replay_exports', existing.id, {
      status: 'queued', available_at: now, attempts: 0, error: null, completed_at: null,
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
  return new HttpError(404, 'REPLAY_NOT_FOUND', 'This replay is gone or private.');
}

export async function getReplayExport(deps: AppDeps, id: string, viewerId?: string, code?: string) {
  if (id.includes('\0')) throw replayNotFound();
  return deps.store.read(async tx => {
    const row = await tx.get('replay_exports', id);
    if (!row || replayExpired(deps, row, (await tx.get('share_replays', row.share_code))?.created_at)) throw replayNotFound();
    const account = await tx.get('accounts', row.account_id);
    if (!account || account.ejected_at !== null || account.deleted_at !== null) throw replayNotFound();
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
    await lockReplayStorage(tx);
    const now = deps.clock.now();
    const [row] = await tx.find('replay_exports', { status: 'queued' }, {
      lte: { available_at: now }, orderBy: [['available_at', 'asc']], limit: 1, forUpdate: true,
    });
    if (!row) return;
    const owner = await tx.get('accounts', row.account_id);
    if (owner?.deleted_at !== null || owner.ejected_at !== null) {
      await tx.delete('replay_exports', row.id);
      return;
    }
    if (row.attempts >= settings.maxAttempts) {
      await tx.update('replay_exports', row.id, {
        status: 'failed', error: 'REPLAY_RENDER_TIMEOUT', lease_token: null, completed_at: now,
      });
      return;
    }
    if (!deps.replayObjectStore) {
      const reserved = Math.min(replayPeakBytes, deps.config.replayStorageMaxBytes);
      const active = await tx.find('replay_exports', { status: 'queued' }, { gt: { available_at: now } });
      const running = active.filter(job => job.lease_token !== null).length;
      if (await storedBytes(deps.config.replayStorageDir) + reserved * (running + 1) > deps.config.replayStorageMaxBytes) {
        if (running === 0) await tx.update('replay_exports', row.id, {
          status: 'failed', error: 'REPLAY_STORAGE_QUOTA', lease_token: null, completed_at: now,
        });
        return;
      }
    }
    return tx.update('replay_exports', row.id, {
      lease_token: deps.ids.next(), available_at: now + settings.leaseMs, attempts: row.attempts + 1,
    });
  });
  if (!claimed) return;
  let url: string | null = null;
  let timeline: ReplayTimeline | undefined;
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new Error('Replay renderer timed out'));
    }, settings.renderTimeoutMs);
  });
  try {
    timeline = exportReplayTimeline(claimed.strike_log);
    const rendered = await Promise.race([render(claimed.strike_log, claimed.share_code, controller.signal), deadline]);
    const parsed = new URL(rendered);
    if (!controller.signal.aborted && parsed.protocol === 'https:' && /^https:\/\//i.test(rendered)) url = rendered;
  } catch {
    // The transport exposes a stable error code without renderer details.
  } finally {
    clearTimeout(timeout);
  }
  await deps.store.transaction(async tx => {
    await lockReplayStorage(tx);
    const account = await tx.get('accounts', claimed.account_id, { forUpdate: true });
    const row = await tx.get('replay_exports', claimed.id, { forUpdate: true });
    if (row?.lease_token !== claimed.lease_token) return;
    const now = deps.clock.now();
    const localMedia = replayMediaPath + row.share_code + '.mp4';
    const local = url === deps.config.publicBaseUrl + localMedia;
    const path = join(deps.config.replayStorageDir, row.share_code + '.mp4');
    const file = local ? await fileStat(path) : undefined;
    let quotaExceeded = false;
    if (local && ((file?.size ?? 0) > Math.min(replayPeakBytes, deps.config.replayStorageMaxBytes) ||
        await storedBytes(deps.config.replayStorageDir) > deps.config.replayStorageMaxBytes)) {
      quotaExceeded = true;
      url = null;
    }
    if (local && (!file?.isFile() || file.size === 0)) url = null;
    if (account?.deleted_at !== null || account.ejected_at !== null) {
      await tx.delete('replay_exports', claimed.id);
      if (local) await rm(path, { force: true });
      else if (deps.replayObjectStore && url === deps.replayObjectStore.publicUrl(row.share_code + '.mp4')) {
        await deps.replayObjectStore.delete(row.share_code + '.mp4').catch(() => {});
      }
      return;
    }
    if (quotaExceeded) await rm(path, { force: true });
    if (url !== null && timeline) {
      const share = {
        kind: timeline.kind, event_log: timeline.eventLog,
        media_url: local ? localMedia : url,
      };
      // A share from another source can claim the code between allocation and publication.
      const published = await tx.insertIfAbsent('share_replays', {
        ...share, code: row.share_code, account_id: row.account_id, created_at: now, expires_at: now + deps.config.replayRetentionMs,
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
      ? { status: 'failed', error: quotaExceeded ? 'REPLAY_STORAGE_QUOTA' : controller.signal.aborted
        ? 'REPLAY_RENDER_TIMEOUT' : 'REPLAY_RENDER_FAILED', lease_token: null, completed_at: now }
      : { status: 'ready', download_url: url, lease_token: null, completed_at: now });
  });
}

export const replayExportJobs: readonly PeriodicJob[] = [
  { name: 'replay-exports', intervalMs: settings.sweepIntervalMs, run: processReplayExports },
  { name: 'replay-storage-retention', intervalMs: 60_000, run: cleanReplayStorage },
];
