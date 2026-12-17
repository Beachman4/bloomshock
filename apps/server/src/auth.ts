import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from './errors.js';
import type { AppDeps } from './runtime.js';
import { sosNetworkRecorder } from './services/sos-networks.js';
import type { AccountsRow } from './store/index.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    externalAuthorization?: boolean;
    rateLimitExempt?: boolean;
    revenueCatWebhook?: boolean;
    admobSsvWebhook?: boolean;
    strictRateLimit?: 'guest' | 'account-deletion';
  }
  interface FastifyRequest {
    account: AccountsRow | null;
  }
}

const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

function signature(secret: string, message: string): Buffer {
  return createHmac('sha256', secret).update(message).digest();
}

export function issueSession(secret: string, accountId: string, nowMs: number, ttlMs: number): string {
  const payload = Buffer.from(JSON.stringify({ sub: accountId, iat: nowMs / 1_000, exp: (nowMs + ttlMs) / 1_000 }))
    .toString('base64url');
  const message = header + '.' + payload;
  return message + '.' + signature(secret, message).toString('base64url');
}

export function verifySession(secret: string, token: string, nowMs: number): string | null {
  if (token.length > 4_096) return null;
  const parts = token.split('.');
  const [alg, body, mac] = parts;
  if (parts.length !== 3 || alg !== header || !body || !mac || !/^[\w-]{43}$/.test(mac)) return null;
  const provided = Buffer.from(mac, 'base64url');
  const expected = signature(secret, alg + '.' + body);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
  try {
    const payload: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof payload !== 'object' || payload === null || !('sub' in payload) || !('iat' in payload) || !('exp' in payload) ||
        typeof payload.sub !== 'string' || !payload.sub || typeof payload.iat !== 'number' || typeof payload.exp !== 'number' ||
        !Number.isFinite(payload.iat) || !Number.isFinite(payload.exp) ||
        nowMs / 1_000 < payload.iat || nowMs / 1_000 >= payload.exp) return null;
    return payload.sub;
  } catch {
    return null;
  }
}

export function assertAccountActive(account: AccountsRow): void {
  if (account.deleted_at !== null) throw new HttpError(401, 'INVALID_SESSION', 'Your session expired. Restart the app to sign back in.');
  if (account.ejected_at !== null) throw new HttpError(403, 'ACCOUNT_EJECTED', 'This account has been banned.');
}

export function sessionAccountId(authorization: string | undefined, secret: string, nowMs: number): string | null {
  const bearer = /^Bearer ([^\s]+)$/i.exec(authorization ?? '')?.[1];
  return bearer ? verifySession(secret, bearer, nowMs) : null;
}

export function registerAuth(app: FastifyInstance, deps: AppDeps): void {
  const networks = sosNetworkRecorder(deps);
  app.addHook('onClose', async () => { await networks.close(); });
  app.decorateRequest('account', null);
  app.addHook('preValidation', async request => {
    if (request.routeOptions.config.externalAuthorization) return;
    const authorization = request.headers.authorization;
    if (!authorization) return;
    const id = sessionAccountId(authorization, deps.config.jwtSecret, deps.clock.now());
    if (!id) throw new HttpError(401, 'INVALID_SESSION', 'Your session expired. Restart the app to sign back in.');
    const account = await deps.store.read(reader => reader.get('accounts', id));
    if (!account) throw new HttpError(401, 'INVALID_SESSION', 'Your session expired. Restart the app to sign back in.');
    assertAccountActive(account);
    request.account = account;
    const observation = request.ip ? networks.record(id, request.ip) : undefined;
    if (observation) await observation;
  });
}

export function requireAuth(request: FastifyRequest): AccountsRow {
  if (!request.account) throw new HttpError(401, 'AUTH_REQUIRED', 'Sign in to continue.');
  return request.account;
}

export function requireHandle(account: AccountsRow): string {
  if (!account.handle) throw new HttpError(409, 'HANDLE_REQUIRED', 'Choose a handle before continuing.');
  return account.handle;
}
