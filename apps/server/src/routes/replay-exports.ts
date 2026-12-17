import { requireAuth, sessionAccountId } from '../auth.js';
import { getReplayExport, replayCapabilities, replayFormat, replayPeakBytes,
  requestReplayExport, validateReplayLog } from '../services/replay-exports.js';
import { replayMediaPath, replayOgMediaPath } from '../services/replay-renderer.js';
import { replayMedia } from './replay-media.js';
import type { RoutePlugin } from './types.js';

export const replayExportRoutes: RoutePlugin = async (app, { deps }) => {
  for (const prefix of [replayMediaPath, replayOgMediaPath]) {
    app.route<{ Params: { file: string } }>({
      method: ['GET', 'HEAD'], url: prefix + ':file', exposeHeadRoute: false,
      config: { externalAuthorization: true },
      handler: (request, reply) => replayMedia(deps, prefix, request, reply),
    });
  }
  app.get('/v1/replays/export/capabilities', request => replayCapabilities(deps, requireAuth(request).id));
  app.post<{ Body: ({ strikeLog: string } | { stormId: string }) & { frames?: number } }>('/v1/replays/export', {
    schema: { body: { type: 'object', oneOf: [{ required: ['strikeLog'] }, { required: ['stormId'] }],
      additionalProperties: false, properties: {
      strikeLog: { type: 'string' },
      stormId: { type: 'string', pattern: '^[a-f0-9]{64}$', minLength: 64, maxLength: 64 },
      fps: { const: replayFormat.fps }, width: { const: replayFormat.width }, height: { const: replayFormat.height },
      frames: { type: 'integer' }, peakBytesExclusive: { const: replayPeakBytes },
      videoCodec: { const: 'h264' }, audioCodec: { const: 'aac' },
    } } },
  }, request => {
    const account = requireAuth(request);
    const body = request.body;
    if ('stormId' in body) return requestReplayExport(deps, account.id, body);
    validateReplayLog(body.strikeLog, body.frames);
    return requestReplayExport(deps, account.id, body.strikeLog);
  });
  app.get<{ Params: { jobId: string }; Querystring: { code?: unknown } }>('/v1/replays/export/:jobId', {
    config: { externalAuthorization: true },
  }, request => {
    const viewerId = sessionAccountId(request.headers.authorization, deps.config.jwtSecret, deps.clock.now());
    const { code } = request.query;
    return getReplayExport(deps, request.params.jobId, viewerId ?? undefined, typeof code === 'string' ? code : undefined);
  });
};
