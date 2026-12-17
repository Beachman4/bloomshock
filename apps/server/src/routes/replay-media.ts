import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppDeps } from '../runtime.js';
import { publicReplay } from '../services/public.js';
import { replayExpiresAt, replayNotFound } from '../services/replay-exports.js';
import { replayFilePattern, replayMediaPath } from '../services/replay-renderer.js';

function byteRange(value: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || size === 0 || (!match[1] && !match[2])) return;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (suffix === 0) return;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start < size && end >= start) return { start, end };
}

async function openMedia(storage: string, file: string) {
  try {
    const root = await realpath(resolve(storage));
    const path = join(root, file);
    if (dirname(path) !== root || await realpath(path) !== path) throw replayNotFound();
    return await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    throw replayNotFound();
  }
}

export async function replayMedia(deps: AppDeps, prefix: string,
  request: FastifyRequest<{ Params: { file: string } }>, reply: FastifyReply) {
  const { file } = request.params;
  if (!replayFilePattern.test(file) || request.url.split('?')[0] !== prefix + file) throw replayNotFound();
  const code = file.slice(0, -4);
  const localMedia = replayMediaPath + file;
  const replay = await publicReplay(deps, code);
  if (!('videoUrl' in replay) || replay.videoUrl !== localMedia) throw replayNotFound();
  const expiresAt = await deps.store.read(async tx => {
    const [job] = await tx.find('replay_exports', { share_code: code, status: 'ready' }, { limit: 1 });
    const share = await tx.get('share_replays', code);
    if (job && share?.account_id === job.account_id && share.media_url === localMedia) {
      return Math.min(replayExpiresAt(deps, job, share.created_at), share.expires_at ?? Infinity);
    }
  });
  if (expiresAt === undefined || expiresAt <= deps.clock.now()) throw replayNotFound();
  const handle = await openMedia(deps.config.replayStorageDir, file);
  let streaming = false;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw replayNotFound();
    const remainingMs = expiresAt - deps.clock.now();
    if (remainingMs <= 0) throw replayNotFound();

    reply.header('Accept-Ranges', 'bytes');
    const range = request.headers.range ? byteRange(request.headers.range, stat.size) : undefined;
    if (request.headers.range && !range) {
      return reply.code(416).header('Content-Range', 'bytes */' + stat.size).send();
    }
    if (range) {
      reply.code(206).header('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + stat.size);
    }
    reply.type('video/mp4')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, max-age=' + Math.min(300, Math.floor(remainingMs / 1_000)) + ', must-revalidate')
      .header('Content-Length', range ? range.end - range.start + 1 : stat.size);
    if (request.method === 'HEAD') return reply.send();
    const stream = handle.createReadStream(range);
    streaming = true;
    return reply.send(stream);
  } finally {
    if (!streaming) await handle.close();
  }
}
