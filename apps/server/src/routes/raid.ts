import { requireAuth } from '../auth.js';
import { idempotencyKey } from '../idempotency.js';
import {
  beginSosHold, configureDefense, createSosToken, pact, playRaid, queueRaid,
  raidInbox, raidTargets, sosCookie, tapSos,
} from '../services/raid.js';
import { referralProgress } from '../services/referrals.js';
import { networkEvidence } from '../services/sos-networks.js';
import type { RoutePlugin } from './types.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const nonce = { type: 'string', minLength: 1, maxLength: 600 };
const cutSlot = { type: 'integer', minimum: 0, maximum: 5 };
const body = (properties: Record<string, object>, required: readonly string[] = []) => ({
  schema: { body: { type: 'object', additionalProperties: false, required, properties } },
});

type Keyed = { idempotencyKey?: string };
type Id = { raidId: string };
type Sos = { token: string };
type SosTap = Sos & ({ phase: 'start' | 'app' } | { phase: 'finish'; nonce: string });

export const raidRoutes: RoutePlugin = async (app, { deps }) => {
  function cookie(header: string | undefined) {
    const name = deps.config.environment === 'production' ? '__Host-bloomshock-sos' : 'bloomshock-sos';
    return header?.split(';').map(value => value.trim()).find(value => value.startsWith(name + '='))?.slice(name.length + 1);
  }

  app.post<{ Body: Keyed & { plantId?: string } }>('/v1/raid/lock',
    body({ plantId: id, idempotencyKey: id }), async (request, reply) => {
      const { idempotencyKey: key, ...input } = request.body;
      const result = await queueRaid(deps, requireAuth(request), input, idempotencyKey(request, key));
      return reply.code(result.status).send(result.body);
    });

  for (const operation of ['commit', 'resolve', 'shield'] as const) {
    app.post<{ Body: Id }>('/v1/raid/' + operation, body({ raidId: id }, ['raidId']),
      async request => playRaid(deps, requireAuth(request), request.body.raidId, operation));
  }

  app.post<{ Body: Id & { slot: number } }>('/v1/raid/cut', body({ raidId: id, slot: cutSlot }, ['raidId', 'slot']),
    async (request, reply) => reply.type('application/json').send(
      await playRaid(deps, requireAuth(request), request.body.raidId, 'cut', request.body.slot)));

  app.post<{ Body: Keyed & { plantId: string; receiptId: string } }>('/v1/raid/revenge',
    body({ plantId: id, receiptId: id, idempotencyKey: id }, ['plantId', 'receiptId']), async (request, reply) => {
      const { idempotencyKey: key, ...input } = request.body;
      const result = await queueRaid(deps, requireAuth(request), input, idempotencyKey(request, key));
      return reply.code(result.status).send(result.body);
    });

  type Pact = Keyed & (({ action: 'create' } & ({ accountId: string } | { handle: string })) | { action: 'break'; plantId: string });
  app.post<{ Body: Pact }>('/v1/raid/pact', { schema: { body: { oneOf: [
    body({ action: { const: 'create' }, accountId: id, idempotencyKey: id }, ['action', 'accountId']).schema.body,
    body({ action: { const: 'create' }, handle: id, idempotencyKey: id }, ['action', 'handle']).schema.body,
    body({ action: { const: 'break' }, plantId: id, idempotencyKey: id }, ['action', 'plantId']).schema.body,
  ] } } }, async (request, reply) => {
    const { idempotencyKey: key } = request.body;
    const payload = request.body;
    const input = payload.action === 'break' ? { action: payload.action, plantId: payload.plantId } :
      'accountId' in payload ? { action: payload.action, accountId: payload.accountId } : { action: payload.action, handle: payload.handle };
    const result = await pact(deps, requireAuth(request), input, idempotencyKey(request, key));
    return reply.code(result.status).send(result.body);
  });

  app.post<{ Body: { bedId: string; trapSlot: number } }>(
    '/v1/raid/defense', body({ bedId: id, trapSlot: cutSlot }, ['bedId', 'trapSlot']),
    async request => configureDefense(deps, requireAuth(request), request.body));

  app.get('/v1/raid/targets', async request => raidTargets(deps, requireAuth(request)));
  app.get('/v1/raid/inbound', async request => raidInbox(deps, requireAuth(request)));
  app.get('/v1/referral/progress', async request => {
    const account = requireAuth(request);
    return deps.store.read(tx => referralProgress(tx, account.id, deps.clock.now()));
  });

  app.post<{ Body: Keyed & { raidId?: string } }>('/v1/raid/sos/token',
    body({ raidId: id, idempotencyKey: id }), async (request, reply) => {
      const result = await createSosToken(deps, requireAuth(request), request.body.raidId,
        idempotencyKey(request, request.body.idempotencyKey), await networkEvidence(deps, request.ip));
      return reply.code(result.status).send(result.body);
    });

  for (const arm of [false, true]) {
    const url = arm ? '/v1/raid/standing-guard/arm' : '/v1/raid/sos/tap';
    app.post<{ Body: SosTap }>(url, { schema: { body: { oneOf: [
      body({ token: id, phase: { enum: ['start', 'app'] } }, ['token', 'phase']).schema.body,
      body({ token: id, phase: { const: 'finish' }, nonce }, ['token', 'phase', 'nonce']).schema.body,
    ] } } }, async (request, reply) => {
      const input = request.body;
      if (input.phase === 'app') return tapSos(deps, input.token, { account: requireAuth(request) }, arm);
      const existing = cookie(request.headers.cookie);
      const network = await networkEvidence(deps, request.ip);
      if (input.phase === 'start') {
        const issued = sosCookie(deps, existing);
        const response = await beginSosHold(deps, input.token, issued.value, network);
        reply.header('Set-Cookie', issued.header);
        return response;
      }
      if (input.phase === 'finish') {
        return tapSos(deps, input.token, { ...(existing ? { cookie: existing } : {}), nonce: input.nonce, network }, arm);
      }
    });
  }
};

