import { requireAuth, requireHandle } from '../auth.js';
import { idempotencyKey } from '../idempotency.js';
import { auctionDetail, browseAuctions, offerAuction, placeAuctionBid, settleDueListing } from '../services/auction.js';
import type { RoutePlugin } from './types.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const money = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const body = (properties: Record<string, object>, required: string[]) => ({
  schema: { body: { type: 'object', additionalProperties: false, required, properties } },
});

export const auctionRoutes: RoutePlugin = async (app, { deps }) => {
  app.post<{ Body: { trophyId: string; reserve: number; durationMs: number; idempotencyKey?: string } }>(
    '/v1/auction/list', body({ trophyId: id, reserve: money, durationMs: money, idempotencyKey: id }, ['trophyId', 'reserve', 'durationMs']),
    async (request, reply) => {
      const { idempotencyKey: key, ...input } = request.body;
      const result = await offerAuction(deps, requireAuth(request), input, idempotencyKey(request, key));
      return reply.code(result.status).send(result.body);
    });
  app.post<{ Body: { auctionId: string; maxBid: number; idempotencyKey?: string } }>(
    '/v1/auction/bid', body({ auctionId: id, maxBid: money, idempotencyKey: id }, ['auctionId', 'maxBid']),
    async (request, reply) => {
      const { auctionId, maxBid, idempotencyKey: key } = request.body;
      const result = await placeAuctionBid(deps, requireAuth(request), auctionId, maxBid, idempotencyKey(request, key));
      return reply.code(result.status).send(result.body);
    });
  app.post<{ Body: { auctionId: string } }>('/v1/auction/settle', body({ auctionId: id }, ['auctionId']), async request => {
    const account = requireAuth(request);
    requireHandle(account);
    return settleDueListing(deps, request.body.auctionId, account.id);
  });
  app.get<{ Querystring: { gene?: 'half_moon' | 'ghost' } }>('/v1/auction', { schema: {
    querystring: { type: 'object', additionalProperties: false, properties: { gene: { enum: ['half_moon', 'ghost'] } } },
  } }, async request => browseAuctions(deps, requireAuth(request), request.query.gene));
  app.get<{ Params: { id: string } }>('/v1/auction/:id', { schema: {
    params: { type: 'object', additionalProperties: false, required: ['id'], properties: { id } },
  } }, async request => auctionDetail(deps, requireAuth(request), request.params.id));
};

