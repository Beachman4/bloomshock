import { requireAuth } from '../auth.js';
import { attributeInstall, deleteAccount, getMe, guestAccount, setHandle, setProfileCosmetics, wingIds } from '../services/accounts.js';
import type { ProfileCosmetics } from '../services/accounts.js';
import { claimFtue } from '../services/ftue.js';
import { linkOAuthAccount, signInWithOAuth, unlinkOAuthAccount } from '../services/oauth.js';
import type { LinkOAuthInput, SignInWithOAuthInput } from '../services/oauth.js';
import type { OAuthProvider } from '../store/index.js';
import { ingestTelemetry } from '../telemetry.js';
import type { RoutePlugin } from './types.js';

const guestBody = {
  type: 'object', additionalProperties: false,
  properties: {
    deviceKey: { type: 'string', minLength: 32, maxLength: 512 },
    utcOffsetMinutes: { type: 'integer', minimum: -840, maximum: 840 },
  },
};

const oauthProviderSchema = { type: 'string', enum: ['google', 'apple'] } as const;

const oauthLinkBody = {
  type: 'object', additionalProperties: false, required: ['provider', 'idToken'],
  properties: {
    provider: oauthProviderSchema,
    idToken: { type: 'string', minLength: 1, maxLength: 8_192 },
    nonce: { type: 'string', minLength: 1, maxLength: 512 },
  },
};

const oauthSignInBody = {
  type: 'object', additionalProperties: false, required: ['provider', 'idToken'],
  properties: {
    provider: oauthProviderSchema,
    idToken: { type: 'string', minLength: 1, maxLength: 8_192 },
    nonce: { type: 'string', minLength: 1, maxLength: 512 },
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
    async request => {
      const proof = request.headers['x-bloomshock-tester-build'];
      return guestAccount(deps, request.body.deviceKey, request.body.utcOffsetMinutes,
        typeof proof === 'string' ? proof : proof?.join(','));
    });
  app.post<{ Body: LinkOAuthInput }>('/v1/auth/oauth/link', {
    config: { strictRateLimit: 'guest' },
    schema: { body: oauthLinkBody },
  }, request => linkOAuthAccount(deps, requireAuth(request).id, request.body));
  app.post<{ Body: Omit<SignInWithOAuthInput, 'testerProof'> }>('/v1/auth/oauth/signin', {
    config: { strictRateLimit: 'guest' },
    schema: { body: oauthSignInBody },
  }, async request => {
    const proof = request.headers['x-bloomshock-tester-build'];
    const testerProof = typeof proof === 'string' ? proof : proof?.join(',');
    return signInWithOAuth(deps, {
      ...request.body,
      ...(testerProof === undefined ? {} : { testerProof }),
    });
  });
  app.delete<{ Params: { provider: OAuthProvider } }>('/v1/auth/oauth/:provider', {
    schema: {
      params: {
        type: 'object', additionalProperties: false, required: ['provider'],
        properties: { provider: oauthProviderSchema },
      },
    },
  }, request => unlinkOAuthAccount(deps, requireAuth(request).id, request.params.provider));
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
  for (const [method, url] of [['DELETE', '/v1/accounts/me'], ['POST', '/v1/account/delete']] as const) {
    app.route<{ Body: { confirm?: unknown } }>({ method, url,
      schema: { body: { type: 'object', additionalProperties: false, properties: { confirm: {} } } },
      async preValidation(request) { if (request.body === undefined) request.body = {}; },
      handler: request => deleteAccount(deps, requireAuth(request).id, request.body.confirm),
    });
  }
  app.post<{ Body: ProfileCosmetics }>('/v1/profile/cosmetics', {
    schema: { body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
      activeWing: { enum: [...wingIds, null] },
      perchedPetId: { anyOf: [{ type: 'null' }, { type: 'string', pattern: '^[a-z0-9_]{1,80}$' }] },
    } } },
  }, request => setProfileCosmetics(deps, requireAuth(request).id, request.body));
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
