import type { FastifyRequest } from 'fastify';
import { requireAuth } from '../auth.js';
import { HttpError } from '../errors.js';
import { MemoryRateLimiter } from '../rate-limit.js';
import { listAccountDeletionRequests, rejectedResolutions, resolveAccountDeletionRequest } from '../services/account-deletion.js';
import type { DeletionDecision, DeletionRequestStatus } from '../services/account-deletion.js';
import { listOpenReports, matchesSecret, report, resolveReport, setBlock, setPrivacy } from '../services/moderation.js';
import type { BlockTarget, ReportInput } from '../services/moderation.js';
import type { RoutePlugin } from './types.js';

const id = { type: 'string', minLength: 1, maxLength: 128 };
const blockSchema = { type: 'object', additionalProperties: false, oneOf: [
  { required: ['targetAccountId'] }, { required: ['targetHandle'] }, { required: ['replayCode'] },
], properties: { targetAccountId: id, targetHandle: { type: 'string', pattern: '^[A-Za-z0-9_]{3,20}$' },
  replayCode: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' } } };

export const moderationRoutes: RoutePlugin = async (app, { deps }) => {
  const limiter = deps.limiter ?? new MemoryRateLimiter();
  async function requireOperator(request: FastifyRequest) {
    const auth = request.headers['x-moderation-authorization'];
    if (!matchesSecret(typeof auth === 'string' ? auth : undefined, deps.config.moderationOperatorSecret)) {
      throw new HttpError(401, 'OPERATOR_AUTH_REQUIRED', 'Operator authorization is required.');
    }
  }
  app.get('/v1/moderation/contact', async () => ({ email: deps.config.moderationEmail }));
  app.post<{ Body: ReportInput }>('/v1/moderation/report', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['targetType', 'targetId', 'reason'], properties: {
      targetType: { enum: ['handle', 'replay', 'wanted_poster', 'discovery_name', 'world_record'] },
      targetId: id, targetAccountId: id, reason: { type: 'string', minLength: 1, maxLength: 500 },
    } } },
  }, async request => {
    if (!request.account && !(await limiter.allow('anonymous-report:' + request.ip, deps.clock.now(), 5, 60_000))) {
      throw new HttpError(429, 'RATE_LIMITED', 'That’s a lot of reports. Try again in a minute.');
    }
    return report(deps, request.body, request.account?.id ?? null, request.ip);
  });
  app.post<{ Body: BlockTarget }>('/v1/moderation/block', { schema: { body: blockSchema } },
    async request => setBlock(deps, requireAuth(request).id, request.body, true));
  app.post<{ Body: BlockTarget }>('/v1/moderation/unblock', { schema: { body: blockSchema } },
    async request => setBlock(deps, requireAuth(request).id, request.body, false));
  app.post<{ Body: { enabled: boolean } }>('/v1/moderation/privacy', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['enabled'], properties: { enabled: { type: 'boolean' } } } },
  }, async request => setPrivacy(deps, requireAuth(request).id, request.body.enabled));
  app.get<{ Querystring: { limit?: string; offset?: string } }>('/v1/moderation/reports', {
    onRequest: requireOperator,
    schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      limit: { type: 'string', pattern: '^(100|[1-9][0-9]?)$' },
      offset: { type: 'string', pattern: '^(0|[1-9][0-9]{0,8})$' },
    } } },
  }, async request => listOpenReports(deps, Number(request.query.limit ?? 100), Number(request.query.offset ?? 0)));
  app.post<{ Body: { reportId: string; decision: 'uphold' | 'dismiss'; resolution: string } }>('/v1/moderation/action', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['reportId', 'decision', 'resolution'],
      properties: { reportId: id, decision: { enum: ['uphold', 'dismiss'] }, resolution: { type: 'string', minLength: 1, maxLength: 500 } } } },
    onRequest: requireOperator,
  }, async request => resolveReport(deps, request.body.reportId, request.body.decision, request.body.resolution));
  app.get<{ Querystring: { status?: DeletionRequestStatus; offset?: string } }>('/v1/moderation/account-deletion-requests', {
    onRequest: requireOperator,
    schema: { querystring: { type: 'object', additionalProperties: false, properties: {
      status: { enum: ['received', 'verified', 'completed', 'rejected'] }, offset: { type: 'string', pattern: '^(0|[1-9][0-9]{0,8})$' },
    } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return listAccountDeletionRequests(deps, request.query.status ?? 'received', Number(request.query.offset ?? 0));
  });
  app.post<{ Params: { requestId: string }; Body: DeletionDecision }>('/v1/moderation/account-deletion-requests/:requestId/resolve', {
    onRequest: requireOperator,
    schema: { params: { type: 'object', required: ['requestId'], properties: { requestId: id } }, body: {
      type: 'object', additionalProperties: false, oneOf: [{ required: ['accountId'] }, { required: ['resolution'] }],
      properties: { accountId: id, resolution: { enum: rejectedResolutions } },
    } },
  }, async request => resolveAccountDeletionRequest(deps, request.params.requestId, request.body));
};
