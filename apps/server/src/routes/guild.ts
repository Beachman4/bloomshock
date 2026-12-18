import { requireAuth } from '../auth.js';
import { idempotencyKey } from '../idempotency.js';
import { activateGuildStorm, guildMembership, reserveGuildStorm, rowMembership } from '../services/guild.js';
import type { TotemSku } from '../services/guild.js';
import { neighborProfiles } from '../services/genetics.js';
import type { RoutePlugin } from './types.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const sku = { type: 'string', enum: ['bs_totem_1999', 'bs_totem_4999', 'bs_totem_9999'] };
const body = (properties: Record<string, object>, required: string[] = []) => ({
  schema: { body: { type: 'object', additionalProperties: false, required, properties } },
});

export const guildRoutes: RoutePlugin = async (app, { deps }) => {
  app.get('/v1/social/neighbors', async request => neighborProfiles(deps, requireAuth(request)));
  app.post<{ Body: { sku: TotemSku; idempotencyKey?: string } }>('/v1/guild/storm/reserve',
    body({ sku, idempotencyKey: id }, ['sku']), async (request, reply) => {
      const result = await reserveGuildStorm(deps, requireAuth(request), request.body.sku,
        idempotencyKey(request, request.body.idempotencyKey));
      return reply.code(result.status).send(result.body);
    });

  app.post<{ Body: { sku: TotemSku; transactionId: string; reservationId: string } }>('/v1/guild/storm/activate',
    body({ sku, transactionId: id, reservationId: id }, ['sku', 'transactionId', 'reservationId']),
    async request => activateGuildStorm(deps, requireAuth(request), request.body));

  app.post('/v1/row/create', async request => rowMembership(deps, requireAuth(request), 'create'));
  app.post<{ Body: { rowId?: string } }>('/v1/row/join', body({ rowId: id }),
    async request => rowMembership(deps, requireAuth(request), 'join', request.body.rowId));
  app.post('/v1/row/leave', async request => rowMembership(deps, requireAuth(request), 'leave'));

  app.post<{ Body: { name: string } }>('/v1/guild/create',
    body({ name: { type: 'string', minLength: 1, maxLength: 48, pattern: '\\S' } }, ['name']),
    async request => guildMembership(deps, requireAuth(request), { action: 'create', name: request.body.name.trim() }));
  app.post<{ Body: { guildId: string } }>('/v1/guild/join', body({ guildId: id }, ['guildId']),
    async request => guildMembership(deps, requireAuth(request), { action: 'join', guildId: request.body.guildId }));
  app.post('/v1/guild/leave', async request => guildMembership(deps, requireAuth(request), { action: 'leave' }));
};

