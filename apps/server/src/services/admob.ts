import { createPublicKey, verify } from 'node:crypto';
import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';
import type { AdSsvReceipt } from '../store/index.js';
import { matchesSecret } from './moderation.js';

const keyUrl = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
const keyTtlMs = 24 * 3_600_000;
const receiptFields = ['ad_network', 'ad_unit', 'key_id', 'reward_amount', 'reward_item', 'timestamp', 'user_id'] as const;
const callbackFields = new Set<string>([...receiptFields, 'custom_data', 'transaction_id', 'signature']);
const numericFields = ['ad_network', 'key_id', 'reward_amount', 'timestamp'];
const signatureTail = /&signature=([^&]*)&key_id=([^&]+)$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function fetchGoogleKeys() {
  const response = await fetch(keyUrl, { signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error('AdMob key request failed');
  const document: unknown = await response.json();
  if (!record(document) || !Array.isArray(document.keys) || document.keys.length === 0) {
    throw new Error('Invalid AdMob key set');
  }
  return new Map(document.keys.map((entry: unknown) => {
    if (!record(entry) || !Number.isSafeInteger(entry.keyId) || typeof entry.pem !== 'string') {
      throw new Error('Invalid AdMob key');
    }
    return [String(entry.keyId), createPublicKey(entry.pem)] as const;
  }));
}

function invalidCallback(): never {
  throw new HttpError(400, 'INVALID_ADMOB_CALLBACK', 'The AdMob callback parameters are invalid.');
}

function parseQuery(raw: string) {
  const entries = new Map<string, string>();
  for (const [name, value] of new URLSearchParams(raw)) {
    if (entries.has(name)) invalidCallback();
    entries.set(name, value);
  }
  if (entries.has('signature') && !signatureTail.exec(raw)?.index) invalidCallback();
  return Object.fromEntries(entries);
}

function decodeQuery(raw: string) {
  try { return decodeURIComponent(raw); } catch { return invalidCallback(); }
}

function parseSignedQuery(raw: string) {
  const tail = signatureTail.exec(raw);
  if (!tail || tail.index === 0) {
    decodeQuery(raw);
    if (new URLSearchParams(raw).has('signature')) invalidCallback();
    return undefined;
  }

  const [, rawSignature = '', rawKeyId = ''] = tail;
  const signature = decodeQuery(rawSignature);
  const keyId = decodeQuery(rawKeyId);
  const content = decodeQuery(raw.slice(0, tail.index));
  const fields = new Map([['signature', signature], ['key_id', keyId]]);
  // Interpret the exact decoded text that AdMob signed so moving escaped delimiters cannot change the receipt.
  for (const fragment of content.split('&')) {
    const delimiter = fragment.indexOf('=');
    const name = delimiter === -1 ? fragment : fragment.slice(0, delimiter);
    if (!callbackFields.has(name)) continue;
    if (delimiter === -1 || fields.has(name)) invalidCallback();
    fields.set(name, fragment.slice(delimiter + 1));
  }
  return { content, signature, keyId, fields: Object.fromEntries(fields) };
}

function field(fields: Record<string, unknown>, name: string): string | undefined {
  if (!Object.hasOwn(fields, name)) return undefined;
  const value = fields[name];
  if (typeof value === 'string' && value.length <= (name === 'custom_data' ? 2_048 : 256) && !value.includes('\0')) return value;
  if (numericFields.includes(name) && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return invalidCallback();
}

function parseReceipt(fields: Record<string, unknown>): AdSsvReceipt | undefined {
  const custom = field(fields, 'custom_data');
  if (!custom) return undefined;
  let data: unknown;
  try { data = JSON.parse(custom); } catch { return invalidCallback(); }
  if (!record(data) || typeof data.attempt_id !== 'string' || typeof data.user_id !== 'string' ||
      !/^\S{1,256}$/.test(data.attempt_id) || !/^\S{1,256}$/.test(data.user_id) ||
      data.attempt_id.includes('\0') || data.user_id.includes('\0')) return invalidCallback();
  const transactionId = field(fields, 'transaction_id');
  if (!transactionId || !/^\S+$/.test(transactionId)) return invalidCallback();
  const receipt: AdSsvReceipt = {
    transaction_id: transactionId, custom_data: { attempt_id: data.attempt_id, user_id: data.user_id },
  };
  for (const name of receiptFields) {
    const value = field(fields, name);
    if (value !== undefined) receipt[name] = value;
  }
  return receipt;
}

export function admobCallbackVerifier(deps: AppDeps) {
  const provider = deps.admobKeyProvider ?? fetchGoogleKeys;
  let cached: { keys: Awaited<ReturnType<typeof provider>>; expiresAt: number } | undefined;
  let inFlight: ReturnType<typeof provider> | undefined;

  function refresh() {
    inFlight ??= Promise.resolve().then(provider).then(keys => {
      cached = { keys, expiresAt: deps.clock.now() + keyTtlMs };
      return keys;
    }).catch(() => {
      throw new HttpError(503, 'ADMOB_KEYS_UNAVAILABLE', 'AdMob public keys are temporarily unavailable.');
    }).finally(() => { inFlight = undefined; });
    return inFlight;
  }

  async function verifySignature(signed: NonNullable<ReturnType<typeof parseSignedQuery>>) {
    if (!/^\d{1,16}$/.test(signed.keyId) || !/^[A-Za-z0-9_-]{1,100}={0,2}$/.test(signed.signature)) return false;
    const now = deps.clock.now();
    const keys = cached && now < cached.expiresAt ? cached.keys : await refresh();
    const key = keys.get(signed.keyId) ?? (await refresh()).get(signed.keyId);
    return key?.type === 'public' && key.asymmetricKeyType === 'ec' &&
      key.asymmetricKeyDetails?.namedCurve === 'prime256v1' &&
      verify('sha256', Buffer.from(signed.content), key, Buffer.from(signed.signature, 'base64url'));
  }

  return async (url: string, body: unknown, secret: string | undefined): Promise<AdSsvReceipt | undefined> => {
    const { admobSsvSecret, admobSsvVerifySignature, environment } = deps.config;
    if (!admobSsvSecret && !admobSsvVerifySignature && environment === 'production') {
      throw new HttpError(503, 'ADMOB_VERIFICATION_UNCONFIGURED', 'AdMob verification is unavailable.');
    }
    const queryStart = url.indexOf('?');
    const raw = queryStart === -1 ? '' : url.slice(queryStart + 1);
    if (body !== undefined && (!record(body) || raw)) invalidCallback();
    const unrestricted = !admobSsvSecret && !admobSsvVerifySignature;
    if (unrestricted || matchesSecret(secret, admobSsvSecret)) {
      return parseReceipt(body ?? parseQuery(raw));
    }
    if (admobSsvVerifySignature) {
      const signed = parseSignedQuery(raw);
      if (signed && await verifySignature(signed)) return parseReceipt(signed.fields);
    }
    throw new HttpError(401, 'ADMOB_VERIFICATION_FAILED', 'AdMob callback verification failed.');
  };
}
