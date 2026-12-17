import { requireAuth } from '../auth.js';
import { attributeInstall, deleteAccount, getMe, guestAccount, setHandle } from '../services/accounts.js';
import { claimFtue } from '../services/ftue.js';
import { ingestTelemetry } from '../telemetry.js';
import type { RoutePlugin } from './types.js';

const guestBody = {
  type: 'object', additionalProperties: false,
  properties: {
    deviceKey: { type: 'string', minLength: 32, maxLength: 512 },
    utcOffsetMinutes: { type: 'integer', minimum: -840, maximum: 840 },
  },
};

const claimBody = {
  type: 'object', additionalProperties: false,
  properties: {
    choice: { type: 'string', enum: ['harvest', 'hold'] },
    inviterCode: { type: 'string', minLength: 1, maxLength: 128 },
  },
};

const campaign = { type: 'string', maxLength: 64, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' };

export const accountRoutes: RoutePlugin = async (app, { deps }) => {
  app.get('/health', { config: { rateLimitExempt: true } }, async (_request, reply) => {
    try {
      await deps.store.health();
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ error: { code: 'STORE_UNAVAILABLE', message: 'The data store is unavailable.' } });
    }
  });
  app.post<{ Body: { deviceKey?: string; utcOffsetMinutes?: number } }>('/v1/auth/guest', {
    config: { strictRateLimit: 'guest' },
    schema: { body: guestBody },
    async preValidation(request) { if (request.body === undefined) request.body = {}; },
  },
    async request => guestAccount(deps, request.body.deviceKey, request.body.utcOffsetMinutes));
  app.post<{ Body: { cohortId?: string; cohort_id?: string; channel?: string } }>('/v1/attribution/install', {
    schema: { body: {
      type: 'object', additionalProperties: false, properties: { cohortId: campaign, cohort_id: campaign, channel: campaign },
      oneOf: [{ required: ['cohortId'] }, { required: ['cohort_id'] }],
    } },
  }, request => attributeInstall(deps, requireAuth(request).id,
    request.body.cohortId ?? request.body.cohort_id!, request.body.channel));
  app.post<{ Body: { events: unknown[] } }>('/v1/telemetry', {
    bodyLimit: 256 * 1024,
    schema: { body: { type: 'object', required: ['events'], additionalProperties: false, properties: {
      events: { type: 'array', minItems: 1, maxItems: 100 },
    } } },
  }, request => ingestTelemetry(deps, requireAuth(request).id, request.body.events));
  app.get('/v1/me', async request => getMe(deps, requireAuth(request).id));
  app.delete<{ Body: { confirm?: boolean } }>('/v1/accounts/me', {
    schema: { body: { type: 'object', additionalProperties: false, properties: { confirm: { type: 'boolean' } } } },
    async preValidation(request) { if (request.body === undefined) request.body = {}; },
  }, request => deleteAccount(deps, requireAuth(request).id, request.body.confirm));
  app.post<{ Body: { handle: string } }>('/v1/profile/handle', {
    schema: {
      body: { type: 'object', additionalProperties: false, required: ['handle'], properties: { handle: { type: 'string' } } },
    },
  }, async request => setHandle(deps, requireAuth(request).id, request.body.handle));
  app.post<{ Body: { choice?: 'harvest' | 'hold'; inviterCode?: string } }>('/v1/ftue/claim',
    {
      schema: { body: claimBody },
      async preValidation(request) { if (request.body === undefined) request.body = {}; },
    }, async request => claimFtue(deps, requireAuth(request).id, request.body?.inviterCode));
};
