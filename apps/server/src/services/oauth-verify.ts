import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { Config } from '../config.js';
import { HttpError } from '../errors.js';
import type { Clock } from '../runtime.js';
import type { OAuthProvider } from '../store/index.js';

export type OAuthVerifier = (
  provider: OAuthProvider,
  idToken: string,
  nonce?: string,
) => Promise<{ readonly sub: string }>;

const JWKS_URLS: Readonly<Record<OAuthProvider, string>> = {
  google: 'https://www.googleapis.com/oauth2/v3/certs',
  apple: 'https://appleid.apple.com/auth/keys',
};

const MIN_JWKS_TTL_MS = 5 * 60_000;
const DEFAULT_JWKS_TTL_MS = 60 * 60_000;
const MAX_JWKS_TTL_MS = 6 * 60 * 60_000;
const FORCED_REFRESH_COOLDOWN_MS = 30_000;
const MAX_TOKEN_LENGTH = 8_192;
const EXP_CLOCK_SKEW_SEC = 60;
const IAT_CLOCK_SKEW_SEC = 300;
const BASE64URL_PART = /^[A-Za-z0-9_-]+$/;

interface JwksCacheEntry {
  keys: ReadonlyMap<string, KeyObject> | undefined;
  expiresAtMs: number;
  lastForcedRefreshAtMs: number;
  inFlight: Promise<ReadonlyMap<string, KeyObject>> | undefined;
}

function invalidToken(): HttpError {
  return new HttpError(401, 'INVALID_OAUTH_TOKEN', 'Could not verify your sign-in. Try again.');
}

function unavailable(): HttpError {
  return new HttpError(503, 'OAUTH_UNAVAILABLE', 'Sign-in with this provider isn’t configured right now.');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeJsonSegment(segment: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  } catch {
    throw invalidToken();
  }
  if (!isPlainObject(parsed)) throw invalidToken();
  return parsed;
}

function parseMaxAgeMs(cacheControl: string | null): number {
  if (!cacheControl) return DEFAULT_JWKS_TTL_MS;
  const match = /(?:^|,)\s*max-age=(\d+)\b/i.exec(cacheControl);
  if (!match?.[1]) return DEFAULT_JWKS_TTL_MS;
  const seconds = Number(match[1]);
  if (!Number.isSafeInteger(seconds)) return MAX_JWKS_TTL_MS;
  const ms = seconds * 1_000;
  return Math.min(Math.max(ms, MIN_JWKS_TTL_MS), MAX_JWKS_TTL_MS);
}

function safeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function validIssuer(provider: OAuthProvider, iss: unknown): boolean {
  if (provider === 'google') {
    return iss === 'https://accounts.google.com' || iss === 'accounts.google.com';
  }
  return iss === 'https://appleid.apple.com';
}

function validAudience(aud: unknown, allowed: readonly string[]): boolean {
  if (typeof aud === 'string') return allowed.includes(aud);
  if (Array.isArray(aud)) {
    return aud.every(item => typeof item === 'string') && aud.some(item => allowed.includes(item));
  }
  return false;
}

function emptyEntry(): JwksCacheEntry {
  return {
    keys: undefined,
    expiresAtMs: -Infinity,
    lastForcedRefreshAtMs: -Infinity,
    inFlight: undefined,
  };
}

export function createOAuthVerifier(
  config: Pick<Config, 'oauthGoogleClientIds' | 'oauthAppleClientIds'>,
  clock: Clock,
  fetchImpl: typeof fetch = fetch,
): OAuthVerifier {
  const cache: Record<OAuthProvider, JwksCacheEntry> = {
    google: emptyEntry(),
    apple: emptyEntry(),
  };

  async function fetchJwks(provider: OAuthProvider, entry: JwksCacheEntry): Promise<ReadonlyMap<string, KeyObject>> {
    if (entry.inFlight) return entry.inFlight;
    const promise = (async () => {
      const response = await fetchImpl(JWKS_URLS[provider], {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw invalidToken();
      const body: unknown = await response.json();
      if (!isPlainObject(body) || !Array.isArray(body.keys)) throw invalidToken();
      const keys = new Map<string, KeyObject>();
      for (const raw of body.keys) {
        if (!isPlainObject(raw)) continue;
        const { kty, kid, n, e, use, alg } = raw;
        if (kty !== 'RSA' || typeof kid !== 'string' || !kid || typeof n !== 'string' || !n || typeof e !== 'string' || !e) {
          continue;
        }
        if (use !== undefined && use !== 'sig') continue;
        if (alg !== undefined && alg !== 'RS256') continue;
        try {
          keys.set(kid, createPublicKey({ key: { kty: 'RSA', n, e }, format: 'jwk' }));
        } catch {
          // Ignore malformed key entries in JWKS document.
        }
      }
      if (keys.size === 0) throw invalidToken();
      const ttlMs = parseMaxAgeMs(response.headers.get('cache-control'));
      entry.keys = keys;
      entry.expiresAtMs = clock.now() + ttlMs;
      return keys;
    })();
    entry.inFlight = promise;
    try {
      return await promise;
    } finally {
      if (entry.inFlight === promise) entry.inFlight = undefined;
    }
  }

  async function resolveKey(provider: OAuthProvider, kid: string): Promise<KeyObject> {
    const entry = cache[provider];
    const now = clock.now();
    const hadFreshCache = entry.keys !== undefined && now < entry.expiresAtMs;
    const keys = hadFreshCache ? entry.keys! : await fetchJwks(provider, entry);
    const existing = keys.get(kid);
    if (existing) return existing;
    if (!hadFreshCache) throw invalidToken();
    if (entry.inFlight) {
      const refreshed = await entry.inFlight;
      const found = refreshed.get(kid);
      if (!found) throw invalidToken();
      return found;
    }
    const refreshNow = clock.now();
    if (refreshNow - entry.lastForcedRefreshAtMs < FORCED_REFRESH_COOLDOWN_MS) {
      throw invalidToken();
    }
    entry.lastForcedRefreshAtMs = refreshNow;
    const refreshed = await fetchJwks(provider, entry);
    const found = refreshed.get(kid);
    if (!found) throw invalidToken();
    return found;
  }

  return async (provider, idToken, nonce) => {
    const allowedAudiences = provider === 'google' ? config.oauthGoogleClientIds : config.oauthAppleClientIds;
    if (allowedAudiences.length === 0) throw unavailable();

    try {
      if (typeof idToken !== 'string' || idToken.length === 0 || idToken.length > MAX_TOKEN_LENGTH) {
        throw invalidToken();
      }
      const parts = idToken.split('.');
      if (parts.length !== 3) throw invalidToken();
      const [encodedHeader, encodedPayload, encodedSignature] = parts;
      if (!encodedHeader || !encodedPayload || !encodedSignature ||
          !BASE64URL_PART.test(encodedHeader) || !BASE64URL_PART.test(encodedPayload) || !BASE64URL_PART.test(encodedSignature)) {
        throw invalidToken();
      }

      const header = decodeJsonSegment(encodedHeader);
      if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length === 0 || header.kid.length > 256) {
        throw invalidToken();
      }

      const publicKey = await resolveKey(provider, header.kid);
      const signingInput = Buffer.from(encodedHeader + '.' + encodedPayload, 'ascii');
      const signatureBytes = Buffer.from(encodedSignature, 'base64url');
      if (!verify('RSA-SHA256', signingInput, publicKey, signatureBytes)) {
        throw invalidToken();
      }

      const payload = decodeJsonSegment(encodedPayload);
      if (!validIssuer(provider, payload.iss)) throw invalidToken();
      if (!validAudience(payload.aud, allowedAudiences)) throw invalidToken();

      const nowSec = clock.now() / 1_000;
      if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSec - EXP_CLOCK_SKEW_SEC) {
        throw invalidToken();
      }
      if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat > nowSec + IAT_CLOCK_SKEW_SEC) {
        throw invalidToken();
      }

      if (typeof payload.sub !== 'string' || payload.sub.length < 1 || payload.sub.length > 255 || /[\s\0]/.test(payload.sub)) {
        throw invalidToken();
      }

      if (nonce !== undefined) {
        if (typeof payload.nonce !== 'string' || payload.nonce.length === 0) throw invalidToken();
        if (!safeStringEqual(payload.nonce, nonce) && !safeStringEqual(payload.nonce, sha256Hex(nonce))) {
          throw invalidToken();
        }
      }

      return { sub: payload.sub };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw invalidToken();
    }
  };
}
