import { publicReplay, publicSos, recordWebTelemetry } from '../services/public.js';
import type { RoutePlugin } from './types.js';

const code = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' };

export const publicRoutes: RoutePlugin = async (app, { deps }) => {
  for (const path of ['/v1/public/sos/:token', '/v1/raid/sos/:token']) app.get<{ Params: { token: string } }>(path, {
    schema: { params: { type: 'object', required: ['token'], properties: { token: code } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return publicSos(deps, request.params.token);
  });
  for (const path of ['/v1/public/replay/:code', '/v1/replays/:code']) app.get<{ Params: { code: string } }>(path, {
    schema: { params: { type: 'object', required: ['code'], properties: { code } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return publicReplay(deps, request.params.code, request.account?.id);
  });
  app.post<{ Body: Record<string, unknown> }>('/v1/telemetry/web', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['anon_web_id', 'share_code', 'artifact_type', 'channel', 'event'],
      properties: { anon_web_id: code, share_code: code, artifact_type: { enum: ['sos', 'replay', 'daily_storm'] },
        channel: { const: 'web' }, event: { type: 'string', maxLength: 40 }, properties: { type: 'object' },
        ts_ms: { type: 'number' } } } },
  }, async (request, reply) => {
    await recordWebTelemetry(deps, request.body);
    return reply.code(204).send();
  });
};
