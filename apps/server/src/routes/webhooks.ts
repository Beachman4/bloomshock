import { requireAuth } from '../auth.js';
import { HttpError } from '../errors.js';
import { matchesSecret } from '../services/moderation.js';
import { claimGreenhouseDewdrops, epicChoices, receiveRevenueCat, redeemEpicSelector } from '../services/webhooks.js';
import type { RevenueCatEvent } from '../services/webhooks.js';
import type { Json } from '../store/index.js';
import type { RoutePlugin } from './types.js';

const text = { type: 'string', minLength: 1, maxLength: 256, pattern: '^\\S+$' };
const timestamp = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };

export const webhooksRoutes: RoutePlugin = async (app, { deps }) => {
  app.post<{ Body: { event: RevenueCatEvent; api_version?: string } }>('/v1/webhooks/revenuecat', {
    config: { externalAuthorization: true, revenueCatWebhook: true },
    onRequest: async request => {
      if (!matchesSecret(request.headers.authorization, deps.config.revenueCatWebhookAuth)) {
        throw new HttpError(401, 'WEBHOOK_AUTH_REQUIRED', 'Webhook authorization is required.');
      }
    },
    schema: { body: { type: 'object', required: ['event'], properties: {
      api_version: { type: 'string', maxLength: 16 },
      event: { type: 'object', required: ['id', 'type'], properties: {
        id: text, type: { ...text, pattern: '^[A-Z][A-Z0-9_]*$' }, app_user_id: text, product_id: text, store: text,
        transaction_id: text, environment: { enum: ['PRODUCTION', 'SANDBOX'] },
        purchased_at_ms: timestamp, event_timestamp_ms: timestamp, expiration_at_ms: { anyOf: [timestamp, { type: 'null' }] },
        cancel_reason: { anyOf: [text, { type: 'null' }] }, quantity: { type: 'integer', minimum: 1, maximum: 1_000 },
        transferred_from: { type: 'array', minItems: 1, maxItems: 100, items: text },
        transferred_to: { type: 'array', minItems: 1, maxItems: 100, items: text },
      } },
    } } },
  }, async request => {
    const payload: Json = JSON.parse(JSON.stringify(request.body));
    return receiveRevenueCat(deps, request.body.event, payload);
  });
  app.post<{ Body: { inventoryId: string; speciesId: string } }>('/v1/commerce/epic-selector/redeem', {
    schema: { body: { type: 'object', required: ['inventoryId', 'speciesId'], additionalProperties: false,
      properties: { inventoryId: text, speciesId: { enum: epicChoices } } } },
  }, request => redeemEpicSelector(deps, requireAuth(request).id, request.body));
  app.post('/v1/commerce/greenhouse-pass/claim', async (request, reply) => {
    const result = await claimGreenhouseDewdrops(deps, requireAuth(request).id);
    return reply.code(result.status).send(result.body);
  });
};
