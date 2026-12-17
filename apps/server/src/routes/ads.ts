import { ACTIVE_AD_PLACEMENTS } from '@bloomshock/telemetry';
import type { AdPlacement } from '@bloomshock/telemetry';
import { requireAuth } from '../auth.js';
import { HttpError } from '../errors.js';
import { idempotencyKey } from '../idempotency.js';
import { admobCallbackVerifier } from '../services/admob.js';
import { acknowledgeAdCompensations, adRewardHistory, completeAd, receiveAdSsv, startAd } from '../services/ads.js';
import { matchesSecret } from '../services/moderation.js';
import type { RoutePlugin } from './types.js';

const identifier = { type: 'string', minLength: 1, maxLength: 256, pattern: '^[^\\s\\u0000]+$' };

export const adsRoutes: RoutePlugin = async (app, { deps }) => {
  app.post<{ Body: { placement: AdPlacement; plantId?: string } }>('/v1/ads/start', {
    schema: { body: { type: 'object', required: ['placement'], additionalProperties: false, properties: {
      placement: { enum: ACTIVE_AD_PLACEMENTS }, plantId: identifier,
    } } },
  }, async (request, reply) => {
    const account = requireAuth(request);
    const key = request.headers['idempotency-key'] === undefined ? undefined : idempotencyKey(request);
    const result = await startAd(deps, account.id, request.body, key);
    return reply.code(result.status).send(result.body);
  });

  app.post<{ Body: { attempt_id: string } }>('/v1/ads/client-complete', {
    schema: { body: { type: 'object', required: ['attempt_id'], additionalProperties: false, properties: { attempt_id: identifier } } },
  }, request => completeAd(deps, requireAuth(request).id, request.body.attempt_id));

  app.post<{ Body: { attemptIds: string[] } }>('/v1/ads/compensations/ack', {
    schema: { body: { type: 'object', required: ['attemptIds'], additionalProperties: false, properties: {
      attemptIds: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: identifier },
    } } },
  }, request => acknowledgeAdCompensations(deps, requireAuth(request).id, request.body.attemptIds));

  const verify = admobCallbackVerifier(deps);
  app.route({
    method: ['GET', 'POST'], url: '/v1/webhooks/admob-ssv', exposeHeadRoute: false,
    config: { externalAuthorization: true, admobSsvWebhook: true },
    async handler(request) {
      const header = request.headers['x-admob-ssv-secret'];
      const receipt = await verify(request.raw.url ?? '', request.body, typeof header === 'string' ? header : undefined);
      return receipt ? receiveAdSsv(deps, receipt) : { status: 'ignored' };
    },
  });

  app.get<{ Params: { userId: string } }>('/v1/admin/ad-rewards/:userId', {
    config: { externalAuthorization: true },
    schema: { params: { type: 'object', required: ['userId'], properties: { userId: identifier } } },
    onRequest: async request => {
      const header = request.headers['x-admin-api-key'];
      if (!matchesSecret(typeof header === 'string' ? header : undefined, deps.config.adminApiKey)) {
        throw new HttpError(401, 'ADMIN_AUTH_REQUIRED', 'Admin authorization is required.');
      }
    },
  }, request => deps.store.read(tx => adRewardHistory(tx, request.params.userId)));
};
