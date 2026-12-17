import { DAILY_STORM } from '@bloomshock/engine';
import { requireAuth } from '../auth.js';
import { provisional } from '../game-config.js';
import { idempotencyKey } from '../idempotency.js';
import {
  championshipAttempt, championshipLeaderboard, championshipLimit, championshipStatus,
} from '../services/championship.js';
import type { CompetitiveRequest } from '../services/competitive-modes.js';
import { contributeGuildCup, guildCupLeaderboard, guildCupStatus } from '../services/guild-cup.js';
import type { RoutePlugin } from './types.js';

const cells = DAILY_STORM.rows * DAILY_STORM.columns;
const cell = { type: 'integer', minimum: 0, maximum: cells - 1 };
const emptyQuery = { querystring: { type: 'object', additionalProperties: false, properties: {} } };

function attemptSchema(limit: number) {
  return { body: {
    type: 'object', additionalProperties: false, required: ['day', 'attemptNumber', 'placements'],
    properties: {
      day: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      attemptNumber: { type: 'integer', minimum: 1, maximum: limit },
      placements: { type: 'array', minItems: 1, maxItems: cells, items: {
        type: 'object', additionalProperties: false, required: ['pieceId', 'cell'],
        properties: { pieceId: { type: 'string', minLength: 1, maxLength: 40 }, cell, redirect: { enum: ['N', 'S', 'E', 'W'] } },
      } },
      decisions: { type: 'array', maxItems: DAILY_STORM.stormCount, items: {
        type: 'array', maxItems: cells, items: {
          type: 'object', additionalProperties: false, required: ['cell', 'choice'],
          properties: { cell, choice: { enum: ['harvest', 'hold'] } },
        },
      } },
    },
  } };
}

export const competitiveModeRoutes: RoutePlugin = async (app, { deps }) => {
  app.get('/v1/championship/status', { schema: emptyQuery },
    request => championshipStatus(deps, requireAuth(request).id));
  app.get('/v1/championship/leaderboard', { schema: emptyQuery },
    request => championshipLeaderboard(deps, requireAuth(request).id));
  app.post<{ Body: CompetitiveRequest }>('/v1/championship/attempt', { schema: attemptSchema(championshipLimit) },
    async (request, reply) => {
      const account = requireAuth(request);
      const result = await championshipAttempt(deps, account.id, idempotencyKey(request), request.body);
      return reply.code(result.status).send(result.body);
    });

  app.get('/v1/guild-cup/status', { schema: emptyQuery },
    request => guildCupStatus(deps, requireAuth(request).id));
  app.get('/v1/guild-cup/leaderboard', { schema: emptyQuery },
    request => guildCupLeaderboard(deps, requireAuth(request).id));
  app.post<{ Body: CompetitiveRequest }>('/v1/guild-cup/contribute', { schema: attemptSchema(provisional.guildCup.attemptsPerUtcDay) },
    async (request, reply) => {
      const account = requireAuth(request);
      const result = await contributeGuildCup(deps, account.id, idempotencyKey(request), request.body);
      return reply.code(result.status).send(result.body);
    });
};
