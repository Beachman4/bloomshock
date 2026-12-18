import type { IncomingMessage } from 'node:http';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { EngineError } from '@bloomshock/engine';
import { Redis } from 'ioredis';
import { registerAuth, sessionAccountId } from './auth.js';
import { HttpError } from './errors.js';
import { MemoryRateLimiter, RedisRateLimiter } from './rate-limit.js';
import { accountRoutes } from './routes/accounts.js';
import { gardenRoutes } from './routes/garden.js';
import { shopRoutes } from './routes/shop.js';
import { weatherRoutes } from './routes/weather.js';
import { eventsRoutes } from './routes/events.js';
import { raidRoutes } from './routes/raid.js';
import { auctionRoutes } from './routes/auction.js';
import { guildRoutes } from './routes/guild.js';
import { dailyStormRoutes } from './routes/daily-storm.js';
import { competitiveModeRoutes } from './routes/competitive-modes.js';
import { gachaRoutes } from './routes/gacha.js';
import { webhooksRoutes } from './routes/webhooks.js';
import { moderationRoutes } from './routes/moderation.js';
import { publicRoutes } from './routes/public.js';
import { pushRoutes } from './routes/push.js';
import { replayExportRoutes } from './routes/replay-exports.js';
import { adsRoutes } from './routes/ads.js';
import { metaRewardsRoutes } from './routes/meta-rewards.js';
import type { AppDeps } from './runtime.js';
import { StoreError } from './store/index.js';
import { matchesSecret } from './services/moderation.js';
import { createOAuthVerifier } from './services/oauth-verify.js';
import { replayNotFound } from './services/replay-exports.js';
import { bindPostHog, createPostHogClient } from './services/posthog.js';

export type { AppDeps } from './runtime.js';

export function buildApp(runtime: AppDeps) {
  const { config, clock } = runtime;
  const redis = config.redisUrl && !runtime.limiter ? new Redis(config.redisUrl, {
    lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2_000, commandTimeout: 2_000,
  }) : undefined;
  const limiter = runtime.limiter ?? (redis ? new RedisRateLimiter(redis) : new MemoryRateLimiter());
  const oauthVerifier = runtime.oauthVerifier ?? createOAuthVerifier(config, clock);
  const posthog = runtime.posthog ?? createPostHogClient(config, clock);
  const deps = { ...runtime, limiter, oauthVerifier, posthog };
  bindPostHog(deps.store, posthog);
  if (config.environment === 'production' &&
    (deps.store.kind === 'memory' || !config.databaseUrl || !config.jwtSecret || !config.serverSecret || !config.revenueCatWebhookAuth)) {
    throw new Error('Production requires Postgres and configured authentication secrets.');
  }
  const requestTimes = new WeakMap<IncomingMessage, string>();
  const app = Fastify({
    trustProxy: config.trustProxy === 1 ? (_address, hop) => hop === 0 : false,
    bodyLimit: config.bodyLimit,
    logger: config.environment !== 'test',
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false } },
    frameworkErrors(error, request, reply) {
      let status = error.statusCode ?? 400;
      let body;
      if ((request.method === 'GET' || request.method === 'HEAD') &&
        /^(?:\/v1\/replays\/(?:export|media)|\/media\/replays)\/[^/?#]+(?:[?#]|$)/.test(request.url)) {
        const replayError = replayNotFound();
        status = replayError.status;
        body = JSON.stringify({ error: { code: replayError.code, message: replayError.message } });
      } else {
        body = JSON.stringify({ error: 'Bad Request', code: error.code, message: error.message, statusCode: status });
      }
      reply.raw.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
      reply.raw.end(body);
    },
  });
  if (redis) app.addHook('onClose', async () => { redis.disconnect(); });
  app.addHook('onClose', async () => { await posthog.close(); });

  app.addHook('onRequest', async (request, reply) => {
    const time = String(clock.now());
    requestTimes.set(request.raw, time);
    reply.raw.setHeader('X-Server-Time-Ms', time);
    reply.header('X-Server-Time-Ms', time);
  });
  app.register(cors, {
    origin: [...config.corsOrigins],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'Last-Event-ID', 'X-Device-Attestation', 'X-Bloomshock-Tester-Build'],
    exposedHeaders: ['X-Server-Time-Ms'],
  });
  app.register(websocket);
  app.addHook('onReady', async () => {
    app.websocketServer.on('headers', (headers: string[], request: IncomingMessage) => {
      headers.push('X-Server-Time-Ms: ' + (requestTimes.get(request) ?? String(clock.now())));
    });
  });
  app.addHook('onRequest', async request => {
    const route = request.routeOptions.config;
    if (route.rateLimitExempt) return;
    const now = clock.now();
    const authorization = request.headers.authorization;
    const webhook = route.revenueCatWebhook && matchesSecret(authorization, config.revenueCatWebhookAuth);
    const accountId = route.externalAuthorization ? null : sessionAccountId(authorization, config.jwtSecret, now);
    const key = route.admobSsvWebhook ? 'admob-ssv-ip:' + request.ip
      : webhook ? 'revenuecat' : accountId ? 'auth-ip:' + request.ip : 'public-ip:' + request.ip;
    const limit = route.admobSsvWebhook ? config.admobSsvRateLimit
      : webhook ? config.revenueCatRateLimit : accountId ? config.authenticatedIpRateLimit : config.rateLimit;
    const limited = async (bucket: string, maximum: number) => {
      let allowed: boolean;
      try {
        allowed = await limiter.allow(bucket, now, maximum, 60_000);
      } catch (error) {
        request.log.warn({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Rate limiter unavailable');
        throw new HttpError(503, 'RATE_LIMIT_UNAVAILABLE', 'Something went wrong. Try again in a moment.');
      }
      if (!allowed) throw new HttpError(429, 'RATE_LIMITED', 'Slow down a little. Try again in a minute.');
    };
    if (accountId) await limited('account:' + accountId, config.rateLimit);
    await limited(key, limit);
    if (route.strictRateLimit) {
      const maximum = route.strictRateLimit === 'guest' ? config.guestIssuanceRateLimit : config.accountDeletionRequestRateLimit;
      await limited(route.strictRateLimit + ':' + request.ip, maximum);
    }
  });
  registerAuth(app, deps);

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'We couldn’t find that.' } });
  });
  app.setErrorHandler((error, request, reply) => {
    const send = (status: number, code: string, message: string) => reply.code(status).send({ error: { code, message } });
    if (error instanceof HttpError) return send(error.status, error.code, error.message);
    if (error instanceof EngineError) {
      const status = error.code.startsWith('INVALID_') && !error.code.endsWith('_TRANSITION') ? 422 : 409;
      return send(status, error.code, error.message);
    }
    if (error instanceof StoreError) {
      if (error.code === 'unique') return send(409, 'CONFLICT', 'That’s already done.');
      if (error.code === 'missing') return send(404, 'NOT_FOUND', 'We couldn’t find that.');
      if (error.code === 'constraint' || error.code === 'foreign_key') return send(409, 'CONSTRAINT', 'That didn’t save. Try again.');
    }
    if (typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number') {
      if (error.statusCode === 413) return send(413, 'BODY_TOO_LARGE', 'That’s too long. Shorten it and try again.');
      if (error.statusCode === 415) return send(415, 'UNSUPPORTED_MEDIA_TYPE', 'Something went wrong. Update the app and try again.');
      if (error.statusCode === 400) return send(400, 'INVALID_REQUEST', 'That didn’t work. Check it and try again.');
    }
    request.log.error({ errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Unhandled request error');
    return send(500, 'INTERNAL_ERROR', 'Something went wrong. Try again in a moment.');
  });
  for (const plugin of [
    accountRoutes, gardenRoutes, shopRoutes, weatherRoutes, eventsRoutes, raidRoutes, auctionRoutes, guildRoutes,
    dailyStormRoutes, competitiveModeRoutes, gachaRoutes, webhooksRoutes, moderationRoutes, publicRoutes, pushRoutes, adsRoutes, metaRewardsRoutes, replayExportRoutes,
  ]) app.register(plugin, { deps });
  return app;
}
