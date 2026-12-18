import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createOAuthVerifier } from '../src/services/oauth-verify.js';
import type { OAuthVerifier } from '../src/services/oauth-verify.js';
import type { OAuthProvider } from '../src/store/index.js';
import { createHarness, TestClock } from './support.js';

interface TestKey {
  readonly kid: string;
  readonly privateKey: KeyObject;
  readonly jwk: Record<string, unknown>;
}

function makeRsaKey(kid: string): TestKey {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const exported = publicKey.export({ format: 'jwk' });
  return {
    kid,
    privateKey,
    jwk: { ...exported, kid, use: 'sig', alg: 'RS256' },
  };
}

function signJwt(
  key: TestKey,
  payload: Record<string, unknown>,
  headerOverrides: Record<string, unknown> = {},
): string {
  const header = { alg: 'RS256', typ: 'JWT', kid: key.kid, ...headerOverrides };
  const encodedHeader = Buffer.from(JSON.stringify(header)).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = encodedHeader + '.' + encodedPayload;
  const sig = sign('RSA-SHA256', Buffer.from(signingInput, 'ascii'), key.privateKey).toString('base64url');
  return signingInput + '.' + sig;
}

function jwksResponse(keys: readonly TestKey[], cacheControl?: string): Response {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cacheControl) headers['cache-control'] = cacheControl;
  return new Response(JSON.stringify({ keys: keys.map(k => k.jwk) }), { status: 200, headers });
}

describe('OAuth config validation', () => {
  it('parses valid comma-separated client IDs and rejects invalid values', () => {
    const cfg = loadConfig({
      NODE_ENV: 'test',
      OAUTH_GOOGLE_CLIENT_IDS: ' client-a.apps.googleusercontent.com , client-b.apps.googleusercontent.com , client-a.apps.googleusercontent.com ',
      OAUTH_APPLE_CLIENT_IDS: 'com.the9grounds.bloomshock',
    });
    expect(cfg.oauthGoogleClientIds).toEqual([
      'client-a.apps.googleusercontent.com',
      'client-b.apps.googleusercontent.com',
    ]);
    expect(cfg.oauthAppleClientIds).toEqual(['com.the9grounds.bloomshock']);

    expect(() => loadConfig({ NODE_ENV: 'test', OAUTH_GOOGLE_CLIENT_IDS: 'bad client id' }))
      .toThrow('Invalid OAUTH_GOOGLE_CLIENT_IDS');
    expect(() => loadConfig({ NODE_ENV: 'test', OAUTH_APPLE_CLIENT_IDS: 'a'.repeat(257) }))
      .toThrow('Invalid OAUTH_APPLE_CLIENT_IDS');
  });
});

describe('createOAuthVerifier (cryptographic OIDC verification)', () => {
  const googleKey1 = makeRsaKey('google-k1');
  const googleKey2 = makeRsaKey('google-k2');
  const appleKey1 = makeRsaKey('apple-k1');
  const rogueKey = makeRsaKey('google-k1');

  it('verifies valid Google and Apple ID tokens including SHA-256 Apple nonces', async () => {
    const clock = new TestClock(1_800_000_000_000);
    const nowSec = Math.floor(clock.now() / 1_000);
    const fetchMock = vi.fn<typeof fetch>(async input => {
      const url = String(input);
      if (url === 'https://www.googleapis.com/oauth2/v3/certs') return jwksResponse([googleKey1], 'public, max-age=1800');
      if (url === 'https://appleid.apple.com/auth/keys') return jwksResponse([appleKey1], 'max-age=3600');
      return new Response('not found', { status: 404 });
    });

    const verifier = createOAuthVerifier({
      oauthGoogleClientIds: ['google-ios-client', 'google-android-client'],
      oauthAppleClientIds: ['com.the9grounds.bloomshock'],
    }, clock, fetchMock);

    const googleToken = signJwt(googleKey1, {
      iss: 'https://accounts.google.com',
      aud: 'google-android-client',
      sub: 'google-sub-12345',
      iat: nowSec - 10,
      exp: nowSec + 3600,
      nonce: 'raw-nonce-abc',
      email: 'ignored@example.com',
    });
    expect(await verifier('google', googleToken, 'raw-nonce-abc')).toEqual({ sub: 'google-sub-12345' });

    const googleAltIss = signJwt(googleKey1, {
      iss: 'accounts.google.com',
      aud: ['other-aud', 'google-ios-client'],
      sub: 'google-sub-67890',
      iat: nowSec,
      exp: nowSec + 300,
    });
    expect(await verifier('google', googleAltIss)).toEqual({ sub: 'google-sub-67890' });

    const rawNonce = 'apple-random-nonce-999';
    const hashedNonce = createHash('sha256').update(rawNonce, 'utf8').digest('hex');
    const appleToken = signJwt(appleKey1, {
      iss: 'https://appleid.apple.com',
      aud: 'com.the9grounds.bloomshock',
      sub: '001234.abcdef123456.0123',
      iat: nowSec - 5,
      exp: nowSec + 600,
      nonce: hashedNonce,
    });
    expect(await verifier('apple', appleToken, rawNonce)).toEqual({ sub: '001234.abcdef123456.0123' });

    // Cached JWKS: only 1 fetch per provider
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects bad signature, expired token, future iat, wrong aud, wrong iss, wrong nonce, and bad sub', async () => {
    const clock = new TestClock(1_800_000_000_000);
    const nowSec = Math.floor(clock.now() / 1_000);
    const fetchMock = vi.fn<typeof fetch>(async input => {
      const url = String(input);
      if (url.includes('googleapis')) return jwksResponse([googleKey1], 'max-age=3600');
      return jwksResponse([appleKey1], 'max-age=3600');
    });

    const verifier = createOAuthVerifier({
      oauthGoogleClientIds: ['google-client'],
      oauthAppleClientIds: ['apple-client'],
    }, clock, fetchMock);

    const base = {
      iss: 'https://accounts.google.com',
      aud: 'google-client',
      sub: 'user-1',
      iat: nowSec - 10,
      exp: nowSec + 300,
      nonce: 'expected-nonce',
    };

    // Bad signature (signed by rogue key with same kid)
    await expect(verifier('google', signJwt(rogueKey, base))).rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });

    // Expired beyond 60s skew
    await expect(verifier('google', signJwt(googleKey1, { ...base, exp: nowSec - 61 })))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });

    // Within 60s skew passes
    expect(await verifier('google', signJwt(googleKey1, { ...base, exp: nowSec - 30 }))).toEqual({ sub: 'user-1' });

    // Future iat beyond 300s skew
    await expect(verifier('google', signJwt(googleKey1, { ...base, iat: nowSec + 301 })))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });

    // Wrong aud
    await expect(verifier('google', signJwt(googleKey1, { ...base, aud: 'wrong-client' })))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });

    // Wrong iss
    await expect(verifier('google', signJwt(googleKey1, { ...base, iss: 'https://evil.example' })))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });
    await expect(verifier('apple', signJwt(appleKey1, { ...base, iss: 'https://accounts.google.com', aud: 'apple-client' })))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });

    // Nonce mismatch or missing
    await expect(verifier('google', signJwt(googleKey1, base), 'different-nonce'))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });
    await expect(verifier('google', signJwt(googleKey1, { ...base, nonce: undefined }), 'required-nonce'))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });

    // Invalid sub (whitespace)
    await expect(verifier('google', signJwt(googleKey1, { ...base, sub: 'bad sub' })))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });

    // Non-RS256 alg
    await expect(verifier('google', signJwt(googleKey1, base, { alg: 'HS256' })))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });

    // Malformed token
    await expect(verifier('google', 'not-a-jwt'))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });
  });

  it('refetches JWKS once on unknown kid with 30s cooldown and deduplicates concurrent fetches', async () => {
    const clock = new TestClock(1_800_000_000_000);
    const nowSec = () => Math.floor(clock.now() / 1_000);
    let activeKeys: readonly TestKey[] = [googleKey1];
    const fetchMock = vi.fn<typeof fetch>(async () => jwksResponse(activeKeys, 'max-age=60'));

    const verifier = createOAuthVerifier({
      oauthGoogleClientIds: ['google-client'],
      oauthAppleClientIds: [],
    }, clock, fetchMock);

    const makeToken = (key: TestKey, kidOverride?: string) => signJwt(key, {
      iss: 'https://accounts.google.com',
      aud: 'google-client',
      sub: 'sub-rotate',
      iat: nowSec(),
      exp: nowSec() + 600,
    }, kidOverride ? { kid: kidOverride } : {});

    // Deduplicate concurrent cold fetches
    const [r1, r2] = await Promise.all([
      verifier('google', makeToken(googleKey1)),
      verifier('google', makeToken(googleKey1)),
    ]);
    expect(r1).toEqual({ sub: 'sub-rotate' });
    expect(r2).toEqual({ sub: 'sub-rotate' });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Rotate key on provider: unknown kid triggers 1 forced refetch
    activeKeys = [googleKey1, googleKey2];
    expect(await verifier('google', makeToken(googleKey2))).toEqual({ sub: 'sub-rotate' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Another unknown kid within 30s cooldown does NOT refetch
    await expect(verifier('google', makeToken(googleKey2, 'bogus-kid')))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // After 30s cooldown, an unknown kid triggers a refetch
    clock.advance(30_000);
    await expect(verifier('google', makeToken(googleKey2, 'still-bogus-kid')))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_OAUTH_TOKEN' });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Cache-Control: max-age=60 was clamped to 5min minimum (300s): still cached at +240s, expires at +300s
    clock.advance(240_000);
    expect(await verifier('google', makeToken(googleKey2))).toEqual({ sub: 'sub-rotate' });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    clock.advance(60_000);
    expect(await verifier('google', makeToken(googleKey2))).toEqual({ sub: 'sub-rotate' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('returns 503 OAUTH_UNAVAILABLE when provider client IDs are not configured', async () => {
    const clock = new TestClock(1_800_000_000_000);
    const fetchMock = vi.fn<typeof fetch>();
    const verifier = createOAuthVerifier({
      oauthGoogleClientIds: [],
      oauthAppleClientIds: [],
    }, clock, fetchMock);

    await expect(verifier('google', 'a.b.c')).rejects.toMatchObject({ status: 503, code: 'OAUTH_UNAVAILABLE' });
    await expect(verifier('apple', 'a.b.c')).rejects.toMatchObject({ status: 503, code: 'OAUTH_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe.each(['memory', 'pglite'] as const)('%s OAuth routes and account lifecycle', store => {
  const tokenMap = new Map<string, { readonly provider: OAuthProvider; readonly sub: string; readonly nonce?: string }>();
  const mockVerifier: OAuthVerifier = async (provider, idToken, nonce) => {
    const entry = tokenMap.get(idToken);
    if (!entry || entry.provider !== provider || (nonce !== undefined && entry.nonce !== nonce)) {
      const { HttpError } = await import('../src/errors.js');
      throw new HttpError(401, 'INVALID_OAUTH_TOKEN', 'Could not verify your sign-in. Try again.');
    }
    return { sub: entry.sub };
  };

  let harness: Awaited<ReturnType<typeof createHarness>>;

  beforeAll(async () => {
    const testerToken = 't'.repeat(32);
    harness = await createHarness({
      store,
      overrides: {
        config: loadConfig({ NODE_ENV: 'test', TESTER_BUILD_TOKEN: testerToken }),
        oauthVerifier: mockVerifier,
      },
    });
  }, 20_000);

  afterAll(async () => {
    await harness?.close();
  });

  it('links, idempotently re-links, enforces conflicts, exposes /v1/me linkedProviders, restores and rebinds device, unlinks, and clears on deletion', async () => {
    tokenMap.set('tok-google-a', { provider: 'google', sub: 'g-sub-alpha' });
    tokenMap.set('tok-google-b', { provider: 'google', sub: 'g-sub-beta' });
    tokenMap.set('tok-apple-a', { provider: 'apple', sub: 'a-sub-alpha', nonce: 'nonce-1' });

    const device1 = 'oauth-device-one'.padEnd(32, '1');
    const device2 = 'oauth-device-two'.padEnd(32, '2');

    const accountA = await harness.guest(device1);
    const accountB = await harness.guest(device2);

    // Initially no linked providers
    const initialMe = await harness.authed(accountA, { method: 'GET', url: '/v1/me' });
    expect(initialMe.statusCode).toBe(200);
    expect(initialMe.json()).toMatchObject({ linkedProviders: [] });

    // Unauthenticated link fails with 401
    expect((await harness.app.inject({
      method: 'POST', url: '/v1/auth/oauth/link', payload: { provider: 'google', idToken: 'tok-google-a' },
    })).statusCode).toBe(401);

    // Link Google to accountA
    const linkGoogle = await harness.authed(accountA, {
      method: 'POST', url: '/v1/auth/oauth/link', payload: { provider: 'google', idToken: 'tok-google-a' },
    });
    expect(linkGoogle.statusCode).toBe(200);
    expect(linkGoogle.json()).toEqual({ linked: true, providers: ['google'] });

    // Idempotent re-link same (provider, sub) on accountA
    const relinkGoogle = await harness.authed(accountA, {
      method: 'POST', url: '/v1/auth/oauth/link', payload: { provider: 'google', idToken: 'tok-google-a' },
    });
    expect(relinkGoogle.statusCode).toBe(200);
    expect(relinkGoogle.json()).toEqual({ linked: true, providers: ['google'] });

    // Conflict: second account cannot link the same (provider, sub)
    const conflictOtherAccount = await harness.authed(accountB, {
      method: 'POST', url: '/v1/auth/oauth/link', payload: { provider: 'google', idToken: 'tok-google-a' },
    });
    expect(conflictOtherAccount.statusCode).toBe(409);
    expect(conflictOtherAccount.json()).toMatchObject({ error: { code: 'OAUTH_ALREADY_LINKED' } });

    // Conflict: same account cannot link a different sub for an already-linked provider
    const conflictSecondSub = await harness.authed(accountA, {
      method: 'POST', url: '/v1/auth/oauth/link', payload: { provider: 'google', idToken: 'tok-google-b' },
    });
    expect(conflictSecondSub.statusCode).toBe(409);
    expect(conflictSecondSub.json()).toMatchObject({ error: { code: 'PROVIDER_ALREADY_LINKED' } });

    // Link Apple with nonce to accountA as well
    const linkApple = await harness.authed(accountA, {
      method: 'POST', url: '/v1/auth/oauth/link', payload: { provider: 'apple', idToken: 'tok-apple-a', nonce: 'nonce-1' },
    });
    expect(linkApple.statusCode).toBe(200);
    expect(linkApple.json()).toEqual({ linked: true, providers: ['apple', 'google'] });

    // GET /v1/me exposes sorted linkedProviders and zero PII stored
    const linkedMe = await harness.authed(accountA, { method: 'GET', url: '/v1/me' });
    expect(linkedMe.statusCode).toBe(200);
    expect(linkedMe.json()).toMatchObject({ linkedProviders: ['apple', 'google'] });
    await harness.store.read(async reader => {
      const rows = await reader.find('oauth_identities', { account_id: accountA.accountId });
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(Object.keys(row).sort()).toEqual(['account_id', 'linked_at', 'provider', 'provider_sub']);
      }
    });

    // Sign-in on device2 (currently held by accountB) restores accountA, rebinds device2, and unbinds accountB
    const signIn = await harness.app.inject({
      method: 'POST',
      url: '/v1/auth/oauth/signin',
      payload: { provider: 'google', idToken: 'tok-google-a', deviceKey: device2, utcOffsetMinutes: -300 },
    });
    expect(signIn.statusCode).toBe(200);
    const restored = signIn.json<{ accountId: string; token: string; internalTest: boolean; providers: string[] }>();
    expect(restored).toEqual({
      accountId: accountA.accountId,
      token: expect.any(String),
      internalTest: false,
      providers: ['apple', 'google'],
    });

    // Old guest accountB no longer owns device2; guest auth with device2 now restores accountA
    await harness.store.read(async reader => {
      expect((await reader.get('accounts', accountB.accountId))?.device_key_hash).toBeNull();
      expect((await reader.get('accounts', accountA.accountId))?.utc_offset_minutes).toBe(-300);
    });
    const guestOnDevice2 = await harness.guest(device2);
    expect(guestOnDevice2.accountId).toBe(accountA.accountId);

    // Sign-in with tester proof mismatch is rejected with 403
    const mismatchSignIn = await harness.app.inject({
      method: 'POST',
      url: '/v1/auth/oauth/signin',
      headers: { 'x-bloomshock-tester-build': 't'.repeat(32) },
      payload: { provider: 'google', idToken: 'tok-google-a' },
    });
    expect(mismatchSignIn.statusCode).toBe(403);
    expect(mismatchSignIn.json()).toMatchObject({ error: { code: 'TESTER_BUILD_UNVERIFIED' } });

    // Unlink Google
    const unlinkGoogle = await harness.authed(accountA, { method: 'DELETE', url: '/v1/auth/oauth/google' });
    expect(unlinkGoogle.statusCode).toBe(200);
    expect(unlinkGoogle.json()).toEqual({ unlinked: true, providers: ['apple'] });

    // Idempotent second unlink
    const unlinkGoogleAgain = await harness.authed(accountA, { method: 'DELETE', url: '/v1/auth/oauth/google' });
    expect(unlinkGoogleAgain.statusCode).toBe(200);
    expect(unlinkGoogleAgain.json()).toEqual({ unlinked: true, providers: ['apple'] });

    // Unlinked provider sign-in returns 404
    const signInUnlinked = await harness.app.inject({
      method: 'POST', url: '/v1/auth/oauth/signin', payload: { provider: 'google', idToken: 'tok-google-a' },
    });
    expect(signInUnlinked.statusCode).toBe(404);
    expect(signInUnlinked.json()).toMatchObject({ error: { code: 'OAUTH_ACCOUNT_NOT_FOUND' } });

    // Deleting accountA immediately removes remaining Apple oauth_identities row
    const deleted = await harness.authed(accountA, {
      method: 'DELETE', url: '/v1/accounts/me', payload: { confirm: true },
    });
    expect(deleted.statusCode).toBe(200);

    await harness.store.read(async reader => {
      expect(await reader.find('oauth_identities', { account_id: accountA.accountId })).toEqual([]);
    });

    const signInAfterDelete = await harness.app.inject({
      method: 'POST', url: '/v1/auth/oauth/signin', payload: { provider: 'apple', idToken: 'tok-apple-a', nonce: 'nonce-1' },
    });
    expect(signInAfterDelete.statusCode).toBe(404);
    expect(signInAfterDelete.json()).toMatchObject({ error: { code: 'OAUTH_ACCOUNT_NOT_FOUND' } });

    // Freed Apple identity can now be linked to accountB
    const relinkOnB = await harness.authed(accountB, {
      method: 'POST', url: '/v1/auth/oauth/link', payload: { provider: 'apple', idToken: 'tok-apple-a', nonce: 'nonce-1' },
    });
    expect(relinkOnB.statusCode).toBe(200);
    expect(relinkOnB.json()).toEqual({ linked: true, providers: ['apple'] });
  });
});
