import { requireAuth } from '../auth.js';
import { idempotencyKey } from '../idempotency.js';
import { craftHatchMythic, getDisclosures, pullHatch, trustedGachaCountry } from '../services/gacha.js';
import type { PullInput } from '../services/gacha.js';
import type { RoutePlugin } from './types.js';

const target = { type: 'string', pattern: '^pet_m_[0-9]{2}$' };
const key = { type: 'string', minLength: 1, maxLength: 128 };

export const gachaRoutes: RoutePlugin = async (app, { deps }) => {
  const country = trustedGachaCountry(deps.config);
  app.get<{ Querystring: { target?: string } }>('/v1/gacha/disclosures', {
    schema: { querystring: { type: 'object', additionalProperties: false, properties: { target } } },
  }, async request => getDisclosures(deps, requireAuth(request).id, request.ip, request.query.target, request.headers['accept-language'],
    country(request.socket.remoteAddress, request.headers[deps.config.gachaCountryHeader])));
  app.post<{ Body: PullInput & { idempotencyKey?: string } }>('/v1/gacha/pull', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['target', 'count', 'probTableVersion', 'rosterVersion'],
      properties: { target, count: { type: 'integer', minimum: 1, maximum: 1_000 }, probTableVersion: key,
        rosterVersion: { enum: ['launch', 'season2', 'season3', 'season4', 'year1'] }, idempotencyKey: key } } },
  }, async (request, reply) => {
    const { idempotencyKey: bodyKey, ...input } = request.body;
    const result = await pullHatch(deps, requireAuth(request).id, idempotencyKey(request, bodyKey), input, request.ip,
      country(request.socket.remoteAddress, request.headers[deps.config.gachaCountryHeader]));
    return reply.code(result.status).send(result.body);
  });
  app.post<{ Body: { target: string; idempotencyKey?: string } }>('/v1/gacha/craft', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['target'],
      properties: { target, idempotencyKey: key } } },
  }, async (request, reply) => {
    const result = await craftHatchMythic(deps, requireAuth(request).id,
      idempotencyKey(request, request.body.idempotencyKey), request.body.target);
    return reply.code(result.status).send(result.body);
  });
};
