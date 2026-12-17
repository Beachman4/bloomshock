import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { HttpError } from './errors.js';
import type { Json, Transaction } from './store/index.js';

export interface StoredResponse {
  readonly status: number;
  readonly body: Json;
}

export function canonical(value: Json): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const fields = Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return '{' + fields.map(([key, child]: [string, Json]) => JSON.stringify(key) + ':' + canonical(child)).join(',') + '}';
}

export function idempotencyKey(request: FastifyRequest, bodyKey?: string): string {
  const header = request.headers['idempotency-key'];
  if ((header !== undefined && typeof header !== 'string') || (header && bodyKey && header !== bodyKey)) {
    throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Supply one idempotency key.');
  }
  const key = header ?? bodyKey;
  if (!key || !/^[\x21-\x7e]{1,128}$/.test(key) || key.includes(',')) {
    throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Supply a valid idempotency key.');
  }
  return key;
}

/** Run in the same transaction as the mutation. Pass the validated body without its idempotency key. */
export async function withIdempotency(tx: Transaction, options: {
  accountId: string;
  scope: string;
  key: string;
  body: Json;
  nowMs: number;
}, run: () => Promise<StoredResponse>): Promise<StoredResponse> {
  const { scope, key } = options;
  const pk = { account_id: options.accountId, scope, key };
  const request_hash = createHash('sha256').update(canonical(options.body)).digest('hex');
  const created = await tx.insertIfAbsent('idempotency_keys', { ...pk, request_hash, created_at: options.nowMs });
  if (!created) {
    const prior = await tx.get('idempotency_keys', pk, { forUpdate: true });
    if (!prior || prior.request_hash !== request_hash) {
      throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used for a different request.');
    }
    const payload = prior.response;
    if (prior.status_code === null || payload === null || typeof payload !== 'object' || !('body' in payload)) {
      throw new Error('Incomplete idempotency receipt');
    }
    return { status: prior.status_code, body: payload.body };
  }
  const response = await run();
  await tx.update('idempotency_keys', pk, { status_code: response.status, response: { body: response.body } });
  return response;
}
