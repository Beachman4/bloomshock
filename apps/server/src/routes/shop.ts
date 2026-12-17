import { requireAuth } from '../auth.js';
import { buyBellJar, buyShop, getBellJar, getShop } from '../services/shop.js';
import type { RoutePlugin } from './types.js';

export const shopRoutes: RoutePlugin = async (app, { deps }) => {
  app.get('/v1/shop/current', async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=5, stale-while-revalidate=10');
    return getShop(deps);
  });
  app.post<{ Body: { shopEpochId: number; slot: number } }>('/v1/shop/buy', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['shopEpochId', 'slot'], properties: {
      shopEpochId: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      slot: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    } } },
  }, async request => buyShop(deps, requireAuth(request).id, request.body.shopEpochId, request.body.slot));
  app.get('/v1/belljar', async request => getBellJar(deps, requireAuth(request).id));
  app.post<{ Body: { reservationId: string; useVoucher?: boolean } }>('/v1/belljar/buy', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['reservationId'], properties: {
      reservationId: { type: 'string', minLength: 1, maxLength: 128 }, useVoucher: { type: 'boolean' },
    } } },
  }, async request => buyBellJar(deps, requireAuth(request).id, request.body.reservationId, request.body.useVoucher ?? false));
};
