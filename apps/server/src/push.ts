import { createPrivateKey, sign, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { raidBeacon } from '@bloomshock/engine';
import type { Clock } from './runtime.js';
import type { Json } from './store/index.js';
import type { PushChannel } from './store/tables/definition.js';

export const pushPriorities = {
  prismatic_drops: 'P1', bell_jar_catchup: 'P1', weather_storms: 'P2', guild_totems: 'P2', raids_revenge: 'P3',
} as const satisfies Record<PushChannel, string>;
export const pushChannels = Object.keys(pushPriorities) as PushChannel[];
export const pushDayMs = 86_400_000;
export const ignoreWindowMs = pushDayMs;
export const throttleMs = 2 * pushDayMs;
export const maxBatchTokens = 500;

export type PushMicroPayload = { shop_epoch_id: number; seed_id: string; price: number; expires_at_ms: number };

export function signPushPayload(payload: Json, privateKey: KeyObject): string {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('An Ed25519 private key is required');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return body + '.' + sign(null, Buffer.from(body), privateKey).toString('base64url');
}

export function verifyPushPayload(token: string, publicKey: KeyObject): unknown {
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('An Ed25519 public key is required');
  const parts = token.split('.');
  const [body, signature] = parts;
  if (parts.length !== 2 || !body || !signature || !/^[A-Za-z0-9_-]+$/.test(body) ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      !verify(null, Buffer.from(body), publicKey, Buffer.from(signature, 'base64url'))) return undefined;
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
}

export function pushSigningKey(raw: string): KeyObject {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw)) {
    throw new Error('PUSH_SIGNING_KEY must be base64 PKCS8 DER');
  }
  try {
    const key = createPrivateKey({ key: Buffer.from(raw, 'base64'), format: 'der', type: 'pkcs8' });
    if (key.asymmetricKeyType === 'ed25519') return key;
  } catch {
    // Keep parser error details out of configuration logs.
  }
  throw new Error('PUSH_SIGNING_KEY must contain an Ed25519 private key');
}

export interface PushCandidate {
  deviceId: string;
  accountId: string;
  token: string;
  offsetMinutes: number;
  quietOffsetMinutes?: number;
  quiet: { startMinute: number; durationMinutes: number };
  channels: Readonly<Partial<Record<PushChannel, boolean>>>;
  osMuted: boolean;
  mutedChannels: readonly string[];
  hardcore: boolean;
  throttledUntil: number | null;
  deliveries: readonly number[];
}

export interface PushBatch {
  segment: string;
  channel: PushChannel;
  priority: typeof pushPriorities[PushChannel];
  recipients: readonly Pick<PushCandidate, 'deviceId' | 'accountId' | 'token'>[];
}

export function planPush(channel: PushChannel, candidates: readonly PushCandidate[], now: number): PushBatch[] {
  const priority = pushPriorities[channel];
  const segments = new Map<string, Pick<PushCandidate, 'deviceId' | 'accountId' | 'token'>[]>();
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.osMuted || candidate.channels[channel] === false || candidate.mutedChannels.includes(channel)) continue;
    const quiet = raidBeacon({ balance: 0, charges: 0, shields: 0, voluntaryHold: false },
      { owner: candidate.accountId, bedId: '', stacks: 0, suncoins: 0, releasedTransfers: 0 },
      { quiet: candidate.quiet, offsetMinutes: candidate.quietOffsetMinutes ?? candidate.offsetMinutes }, now).overnightWindow !== null;
    if (quiet) continue;
    const throttled = candidate.throttledUntil !== null && candidate.throttledUntil > now;
    const cap = candidate.hardcore ? 8 : 5;
    const recent = candidate.deliveries.filter(at => at > now - pushDayMs && at <= now);
    if (priority !== 'P3' && (recent.length >= cap ||
      (throttled && recent.some(at => now - at < 2 * pushDayMs / cap)))) continue;
    if (seen.has(candidate.token)) continue;
    seen.add(candidate.token);
    const segment = JSON.stringify([Math.floor(candidate.offsetMinutes / 60),
      pushChannels.map(kind => candidate.channels[kind] !== false), throttled, candidate.hardcore]);
    const members = segments.get(segment) ?? [];
    members.push({ deviceId: candidate.deviceId, accountId: candidate.accountId, token: candidate.token });
    segments.set(segment, members);
  }
  const batches: PushBatch[] = [];
  for (const [segment, recipients] of segments) {
    for (let offset = 0; offset < recipients.length; offset += maxBatchTokens) {
      batches.push({ segment, channel, priority, recipients: recipients.slice(offset, offset + maxBatchTokens) });
    }
  }
  return batches;
}

export interface PushMessage {
  tokens: readonly string[];
  channel: PushChannel;
  data: Readonly<Record<string, string>>;
  notification: { title: string; body: string };
}

export interface PushTransport {
  sendEachForMulticast(message: PushMessage): Promise<{
    responses: readonly ({ success: true } | { success: false; error: { code: string } })[];
  }>;
}

interface FcmAccount { project_id: string; client_email: string; private_key: string }
function serviceAccount(raw: string): FcmAccount {
  let input: unknown;
  try { input = JSON.parse(raw); } catch { throw new Error('Invalid FCM_SERVICE_ACCOUNT_JSON'); }
  if (!input || typeof input !== 'object' || !('project_id' in input) || !('client_email' in input) || !('private_key' in input) ||
    typeof input.project_id !== 'string' || !/^[a-z0-9-]{1,63}$/.test(input.project_id) ||
    typeof input.client_email !== 'string' || !input.client_email.includes('@') || typeof input.private_key !== 'string') {
    throw new Error('Invalid FCM_SERVICE_ACCOUNT_JSON');
  }
  return { project_id: input.project_id, client_email: input.client_email, private_key: input.private_key };
}

const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const fcmScope = 'https://www.googleapis.com/auth/firebase.messaging';
const base64Json = (value: Json) => Buffer.from(JSON.stringify(value)).toString('base64url');

function unregistered(value: unknown): boolean {
  if (!value || typeof value !== 'object' || !('error' in value) || !value.error ||
    typeof value.error !== 'object' || !('details' in value.error) || !Array.isArray(value.error.details)) return false;
  return value.error.details.some((detail: unknown) => !!detail && typeof detail === 'object' && 'errorCode' in detail &&
    detail.errorCode === 'UNREGISTERED');
}

export function createFcmTransport(raw: string, clock: Clock, request: typeof fetch = fetch): PushTransport {
  const account = serviceAccount(raw);
  let key: KeyObject;
  try { key = createPrivateKey(account.private_key); } catch { throw new Error('Invalid FCM service account private key'); }
  if (key.asymmetricKeyType !== 'rsa') throw new Error('FCM requires an RSA service account private key');
  const endpoint = 'https://fcm.googleapis.com/v1/projects/' + account.project_id + '/messages:send';
  let cached: { token: string; expiresAt: number } | undefined;
  let refreshing: Promise<string> | undefined;
  async function refresh() {
    const now = clock.now();
    const iat = Math.floor(now / 1_000);
    const jwt = base64Json({ alg: 'RS256', typ: 'JWT' }) + '.' +
      base64Json({ iss: account.client_email, scope: fcmScope, aud: tokenEndpoint, iat, exp: iat + 3_600 });
    const assertion = jwt + '.' + sign('RSA-SHA256', Buffer.from(jwt), key).toString('base64url');
    const response = await request(tokenEndpoint, {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    if (!response.ok) throw new Error('FCM OAuth token exchange failed');
    const value: unknown = await response.json();
    if (!value || typeof value !== 'object' || !('access_token' in value) || typeof value.access_token !== 'string' ||
      !('expires_in' in value) || typeof value.expires_in !== 'number' || !Number.isFinite(value.expires_in) || value.expires_in <= 0) {
      throw new Error('FCM OAuth response was invalid');
    }
    cached = { token: value.access_token, expiresAt: now + value.expires_in * 1_000 };
    return cached.token;
  }
  return {
    async sendEachForMulticast(message) {
      if (message.tokens.length > maxBatchTokens) throw new Error('FCM multicast batch exceeds 500 tokens');
      const access = cached && cached.expiresAt > clock.now() + 60_000 ? cached.token :
        await (refreshing ??= refresh().finally(() => { refreshing = undefined; }));
      const responses: Awaited<ReturnType<PushTransport['sendEachForMulticast']>>['responses'][number][] = [];
      for (let offset = 0; offset < message.tokens.length; offset += 20) {
        const slice = message.tokens.slice(offset, offset + 20);
        responses.push(...await Promise.all(slice.map(async token => {
          try {
            const response = await request(endpoint, {
              method: 'POST', signal: AbortSignal.timeout(10_000),
              headers: { authorization: 'Bearer ' + access, 'content-type': 'application/json' },
              body: JSON.stringify({ message: { token, data: message.data, notification: message.notification,
                android: { notification: { channel_id: message.channel }, priority: message.channel === 'raids_revenge' ? 'high' : 'normal' } } }),
            });
            if (response.ok) return { success: true } as const;
            const value: unknown = await response.json().catch(() => undefined);
            return { success: false, error: { code: unregistered(value) ? 'messaging/registration-token-not-registered' : 'fcm/' + response.status } } as const;
          } catch {
            return { success: false, error: { code: 'fcm/network' } } as const;
          }
        })));
      }
      return { responses };
    },
  };
}
