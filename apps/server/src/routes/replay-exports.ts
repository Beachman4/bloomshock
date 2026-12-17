import { requireAuth, sessionAccountId } from '../auth.js';
import { getReplayExport, replayCapabilities, replayFormat, replayMaxLogBytes, replayPeakBytes,
  requestReplayExport, validateReplayLog } from '../services/replay-exports.js';
import type { RoutePlugin } from './types.js';

export const replayExportRoutes: RoutePlugin = async (app, { deps }) => {
  app.get('/v1/replays/export/capabilities', request => replayCapabilities(deps, requireAuth(request).id));
  app.post<{ Body: { strikeLog: string; frames?: number } }>('/v1/replays/export', {
    schema: { body: { type: 'object', required: ['strikeLog'], additionalProperties: false, properties: {
      strikeLog: { type: 'string', minLength: 1, maxLength: replayMaxLogBytes },
      fps: { const: replayFormat.fps }, width: { const: replayFormat.width }, height: { const: replayFormat.height },
      frames: { type: 'integer' }, peakBytesExclusive: { const: replayPeakBytes },
      videoCodec: { const: 'h264' }, audioCodec: { const: 'aac' },
    } } },
  }, request => {
    const account = requireAuth(request);
    validateReplayLog(request.body.strikeLog, request.body.frames);
    return requestReplayExport(deps, account.id, request.body.strikeLog);
  });
  app.get<{ Params: { jobId: string }; Querystring: { code?: unknown } }>('/v1/replays/export/:jobId', {
    config: { externalAuthorization: true },
  }, request => {
    const viewerId = sessionAccountId(request.headers.authorization, deps.config.jwtSecret, deps.clock.now());
    const { code } = request.query;
    return getReplayExport(deps, request.params.jobId, viewerId ?? undefined, typeof code === 'string' ? code : undefined);
  });
};
