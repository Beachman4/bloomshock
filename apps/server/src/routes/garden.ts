import { WEATHER } from '@bloomshock/engine';
import type { Wind } from '@bloomshock/engine';
import { requireAuth } from '../auth.js';
import { idempotencyKey } from '../idempotency.js';
import { eventCursor } from '../services/events.js';
import { mutateGarden, resolveQueuedStrike, syncDelta } from '../services/garden.js';
import type { RoutePlugin } from './types.js';

const id = { type: 'string', minLength: 1, maxLength: 512 };
const wind = { type: 'string', enum: WEATHER.winds };
const keySchema = { type: 'string', minLength: 1, maxLength: 128 };
type WithKey = { idempotencyKey?: string };

function body(properties: object, required: readonly string[]) {
  return { body: { type: 'object', additionalProperties: false, properties, required } };
}

function economicalBody(properties: object, required: readonly string[]) {
  return body({ ...properties, idempotencyKey: keySchema }, required);
}

export const gardenRoutes: RoutePlugin = async (app, { deps }) => {
  app.get<{ Querystring: { cursor?: string } }>('/v1/sync/delta', async request =>
    syncDelta(deps, requireAuth(request).id, eventCursor(request.query.cursor)));
  app.post<{ Body: { promptId: string; choice: 'harvest' | 'hold' } }>('/v1/garden/queued-strike/resolve', {
    schema: body({ promptId: id, choice: { type: 'string', enum: ['harvest', 'hold'] } }, ['promptId', 'choice']),
  }, async (request, reply) => {
    const result = await resolveQueuedStrike(deps, requireAuth(request).id, request.body);
    return reply.code(result.status).send(result.body);
  });
  app.post<{ Body: WithKey & { seedId: string; bedId: string; redirect?: Wind; fertilizerId?: string } }>('/v1/garden/plant', {
    schema: economicalBody({ seedId: id, bedId: id, redirect: wind, fertilizerId: id }, ['seedId', 'bedId']),
  }, async (request, reply) => {
    const { idempotencyKey: key, ...input } = request.body;
    const result = await mutateGarden(deps, requireAuth(request).id, idempotencyKey(request, key), { kind: 'plant', input });
    return reply.code(result.status).send(result.body);
  });
  app.post<{ Body: WithKey & { plantId: string; targetBedId: string } }>('/v1/garden/move', {
    schema: economicalBody({ plantId: id, targetBedId: id }, ['plantId', 'targetBedId']),
  }, async (request, reply) => {
    const { idempotencyKey: key, ...input } = request.body;
    const result = await mutateGarden(deps, requireAuth(request).id, idempotencyKey(request, key), { kind: 'move', input });
    return reply.code(result.status).send(result.body);
  });
  for (const kind of ['harvest', 'preserve'] as const) {
    app.post<{ Body: WithKey & { plantId: string } }>('/v1/garden/' + kind, {
      schema: economicalBody({ plantId: id }, ['plantId']),
    }, async (request, reply) => {
      const { idempotencyKey: key, ...input } = request.body;
      const result = await mutateGarden(deps, requireAuth(request).id, idempotencyKey(request, key), { kind, input });
      return reply.code(result.status).send(result.body);
    });
  }
  app.post<{ Body: WithKey & { plantId: string; partnerPlantId: string } }>('/v1/garden/graft', {
    schema: economicalBody({ plantId: id, partnerPlantId: id }, ['plantId', 'partnerPlantId']),
  }, async (request, reply) => {
    const { idempotencyKey: key, ...input } = request.body;
    const result = await mutateGarden(deps, requireAuth(request).id, idempotencyKey(request, key), { kind: 'graft', input });
    return reply.code(result.status).send(result.body);
  });
  app.post<{ Body: WithKey & ({ action: 'capture' } | { action: 'unleash'; wind: Wind }) }>('/v1/garden/bottle-storm', {
    schema: { body: { oneOf: [
      economicalBody({ action: { const: 'capture' } }, ['action']).body,
      economicalBody({ action: { const: 'unleash' }, wind }, ['action', 'wind']).body,
    ] } },
  }, async (request, reply) => {
    const { idempotencyKey: key, ...input } = request.body;
    const result = await mutateGarden(deps, requireAuth(request).id, idempotencyKey(request, key), { kind: 'bottle-storm', input });
    return reply.code(result.status).send(result.body);
  });
  for (const kind of ['black-lantern', 'overnight-risk-hold'] as const) {
    app.post<{ Body: WithKey & { bedId: string; enabled: boolean } }>('/v1/garden/' + kind, {
      schema: economicalBody({ bedId: id, enabled: { type: 'boolean' } }, ['bedId', 'enabled']),
    }, async (request, reply) => {
      const { idempotencyKey: key, ...input } = request.body;
      const result = await mutateGarden(deps, requireAuth(request).id, idempotencyKey(request, key), { kind, input });
      return reply.code(result.status).send(result.body);
    });
  }
};
