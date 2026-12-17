import { publicReplay, publicSos, recordAccountDeletionRequest, recordWebTelemetry } from '../services/public.js';
import type { AccountDeletionRequest } from '../services/public.js';
import type { RoutePlugin } from './types.js';

const code = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' };

export const publicRoutes: RoutePlugin = async (app, { deps }) => {
  app.post<{ Body: AccountDeletionRequest }>('/v1/public/account-deletion-request', {
    config: { externalAuthorization: true, strictRateLimit: 'account-deletion' },
    schema: { body: { type: 'object', additionalProperties: false, required: ['email'], properties: {
      email: { type: 'string', maxLength: 254 }, accountId: { type: 'string', maxLength: 128 },
      handle: { type: 'string', maxLength: 64 }, reason: { type: 'string', maxLength: 2_000 },
    } } },
  }, async (request, reply) => reply.code(202).send(await recordAccountDeletionRequest(deps, request.body)));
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
