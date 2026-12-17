import { DAILY_STORM } from '@bloomshock/engine';
import type { StormDecision, TrayPlacement } from '@bloomshock/engine';
import { requireAuth } from '../auth.js';
import { forwardAttestation, type AttestationEvidence } from '../services/attestation.js';
import { rankedDevice, revealStorm, shareStorm, stormAttempt, stormLeaderboard, yesterdayStorm } from '../services/daily-storm.js';
import type { RoutePlugin } from './types.js';

const maxCell = DAILY_STORM.rows * DAILY_STORM.columns - 1;
const cell = { type: 'integer', minimum: 0, maximum: maxCell };
const attemptId = { type: 'string', minLength: 1, maxLength: 128 };
const day = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
const queryDay = { type: 'string', pattern: '^(0|[1-9][0-9]{0,9})$' };

export const dailyStormRoutes: RoutePlugin = async (app, { deps }) => {
  for (const url of ['/v1/attestation/challenge', '/v1/daily-storm/attestation/challenge']) {
    app.post(url, async (request, reply) => {
      requireAuth(request);
      reply.header('Cache-Control', 'private, no-store');
      return { challenge: await forwardAttestation(deps, request.headers.authorization!) };
    });
  }
  for (const url of ['/v1/attestation/exchange', '/v1/daily-storm/attestation']) {
    app.post<{ Body: AttestationEvidence }>(url, {
      schema: { body: { type: 'object', additionalProperties: false, required: ['platform', 'challenge', 'integrityToken'],
        properties: { platform: { const: 'android' }, challenge: { type: 'string', minLength: 1, maxLength: 512 },
          integrityToken: { type: 'string', minLength: 1, maxLength: 32_768 } } } },
    }, async (request, reply) => {
      const account = requireAuth(request);
      const attestation = await forwardAttestation(deps, request.headers.authorization!, request.body);
      await rankedDevice(deps, account.id, attestation);
      reply.header('Cache-Control', 'private, no-store');
      return { attestation };
    });
  }
  app.post<{ Body: { mode?: 'ranked' | 'practice'; day?: number; attestation?: string; entryTicket?: string } }>('/v1/daily-storm/reveal', {
    preValidation: async request => { if (request.body === undefined) request.body = {}; },
    schema: { body: { type: 'object', additionalProperties: false, properties: { mode: { enum: ['ranked', 'practice'] }, day,
      attestation: { type: 'string', maxLength: 16_384 }, entryTicket: { type: 'string', maxLength: 100 } } } },
  }, async request => {
    const account = requireAuth(request);
    const mode = request.body.mode ?? 'ranked';
    const header = request.headers['x-device-attestation'];
    const proof = request.body.attestation ?? (typeof header === 'string' ? header : header?.join(','));
    const device = mode === 'ranked' ? await rankedDevice(deps, account.id, proof) : null;
    return revealStorm(deps, account.id, mode, request.body.day, device, request.body.entryTicket);
  });
  app.post<{ Body: { attemptId?: string; placements: readonly TrayPlacement[] } }>('/v1/daily-storm/placement', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['placements'], properties: {
      attemptId, placements: { type: 'array', maxItems: maxCell + 1, items: {
        type: 'object', additionalProperties: false, required: ['pieceId', 'cell'],
        properties: { pieceId: { type: 'string', minLength: 1, maxLength: 40 }, cell, redirect: { enum: ['N', 'S', 'E', 'W'] } },
      } },
    } } },
  }, async request => stormAttempt(deps, requireAuth(request).id, request.body.attemptId,
    { kind: 'placement', placements: request.body.placements }));
  app.post<{ Body: { attemptId?: string; cell: number; choice: StormDecision } }>('/v1/daily-storm/decide', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['cell', 'choice'],
      properties: { attemptId, cell, choice: { enum: ['harvest', 'hold'] } } } },
  }, async request => stormAttempt(deps, requireAuth(request).id, request.body.attemptId,
    { kind: 'decide', cell: request.body.cell, choice: request.body.choice }));
  app.post<{ Body: { attemptId?: string } }>('/v1/daily-storm/submit', {
    preValidation: async request => { if (request.body === undefined) request.body = {}; },
    schema: { body: { type: 'object', additionalProperties: false, properties: { attemptId } } },
  }, async request => stormAttempt(deps, requireAuth(request).id, request.body.attemptId, { kind: 'submit' }));
  app.get<{ Querystring: { attemptId?: string } }>('/v1/daily-storm/attempt', {
    schema: { querystring: { type: 'object', additionalProperties: false, properties: { attemptId } } },
  }, async request => stormAttempt(deps, requireAuth(request).id, request.query.attemptId, { kind: 'read' }));
  app.get('/v1/daily-storm/yesterday', async () => yesterdayStorm(deps));
  app.post<{ Body: { attemptId: string } }>('/v1/daily-storm/share', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['attemptId'], properties: { attemptId } } },
  }, async request => shareStorm(deps, requireAuth(request).id, request.body.attemptId));
  app.get<{ Querystring: { day?: string } }>('/v1/daily-storm/leaderboard', {
    schema: { querystring: { type: 'object', additionalProperties: false, properties: { day: queryDay } } },
  }, async request => stormLeaderboard(deps, request.account?.id, request.query.day === undefined ? undefined : Number(request.query.day)));
};
