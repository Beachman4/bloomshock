import { chooseDare } from '../services/challenges.js';
import { darePng } from '../services/dare-image.js';
import { dareImage, publicDaily, publicDare, publicProfile, publicReplay, publicSos, recordAccountDeletionRequest, recordWebTelemetry } from '../services/public.js';
import type { AccountDeletionRequest } from '../services/public.js';
import { getPoll, votePoll } from '../services/polls.js';
import type { RoutePlugin } from './types.js';

const code = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' };

export const publicRoutes: RoutePlugin = async (app, { deps }) => {
  type Params = { code: string };
  const params = { type: 'object', required: ['code'], properties: { code } };
  for (const path of ['/v1/public/profile/:handle', '/v1/public/dome/:handle']) {
    app.get<{ Params: { handle: string } }>(path, { schema: { params: { type: 'object', required: ['handle'],
      properties: { handle: { type: 'string', pattern: '^[A-Za-z0-9_]{3,20}$' } } } } }, async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      return publicProfile(deps, request.params.handle, request.account?.id);
    });
  }
  app.get<{ Params: Params }>('/v1/public/dare/:code', { schema: { params } }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return publicDare(deps, request.params.code, request.account?.id);
  });
  app.post<{ Params: Params; Body: { choice: 'hold' | 'harvest'; anonWebId?: string } }>('/v1/public/dare/:code', {
    schema: { params, body: { type: 'object', additionalProperties: false, required: ['choice'],
      properties: { choice: { enum: ['harvest', 'hold'] }, anonWebId: code } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return chooseDare(deps, request.params.code, request.body.choice,
      request.body.anonWebId ?? JSON.stringify([request.ip, request.headers['user-agent']]), request.account?.id);
  });
  app.get<{ Params: Params }>('/v1/public/poll/:code', { schema: { params } }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return getPoll(deps, request.params.code, request.account?.id);
  });
  app.post<{ Params: Params; Body: { predict: 'survive' | 'shatter'; anonWebId?: string } }>('/v1/public/poll/:code/vote', {
    schema: { params, body: { type: 'object', additionalProperties: false, required: ['predict'],
      properties: { predict: { enum: ['survive', 'shatter'] }, anonWebId: code } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return votePoll(deps, request.params.code, request.body.predict,
      request.body.anonWebId ?? JSON.stringify([request.ip, request.headers['user-agent']]), request.account?.id);
  });
  app.get<{ Params: Params }>('/v1/public/daily/:code', { schema: { params } }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return publicDaily(deps, request.params.code, request.account?.id);
  });
  app.get<{ Params: Params }>('/v1/public/og/dare/:code.svg', { schema: { params } }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store').header('Content-Security-Policy', "default-src 'none'")
      .type('image/svg+xml');
    return dareImage(await publicDare(deps, request.params.code, request.account?.id));
  });
  app.get<{ Params: Params }>('/v1/public/og/dare/:code.png', { schema: { params } }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store').type('image/png');
    return darePng(await publicDare(deps, request.params.code, request.account?.id));
  });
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
  for (const url of ['/v1/telemetry/web', '/v1/public/web-events']) app.post<{ Body: Record<string, unknown> }>(url, {
    schema: { body: { type: 'object', additionalProperties: false, required: ['anon_web_id', 'share_code', 'artifact_type', 'channel', 'event'],
      properties: { anon_web_id: code, share_code: code, artifact_type: { enum: ['sos', 'replay', 'daily_storm', 'hold_dare', 'invite'] },
        channel: { const: 'web' }, event: { type: 'string', maxLength: 40 }, properties: { type: 'object' },
        ts_ms: { type: 'number' } } } },
  }, async (request, reply) => {
    await recordWebTelemetry(deps, request.body);
    return reply.code(204).send();
  });
};
