import { describe, expect, it, vi } from 'vitest';
import { redirectSystemPath } from '../app/+native-intent';
import { decodeMe } from '../src/game/server-sync';
import { createGardenStore } from '../src/game/store';
import { ApiClient, ApiError, ApiProtocolError, type HttpFetch } from '../src/net/api';
import { ServerClock } from '../src/net/clock';
import {
  googleClientIdForPlatform,
  googleRedirectUri,
  googleReversedScheme,
  isMatchingGoogleRedirectUrl,
} from '../src/platform/oauth-helpers';
import { memoryStorage } from '../src/platform/storage';

const at = 1_800_000_000_000;
const makeApi = (fetcher: HttpFetch) => new ApiClient(new ServerClock(() => at), 'https://api.test', fetcher);
const pathOf = (url: string) => new URL(url).pathname;

function sampleProfile(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    createdAtMs: at,
    ftueClaimed: true,
    inviteCode: `invite-${id}`,
    quietHours: { startMinute: 1380, durationMinutes: 510, utcOffsetMinutes: 0, editedAtMs: null },
    balances: { suncoins: 500, purchasedDewdrops: 0, promoDewdrops: 0, legacy: 0, essence: 0, dust: 0, hatchTickets: 0 },
    ...extra,
  };
}

const sampleDelta = (suncoins: number) => ({
  cursor: 1,
  hasMore: false,
  suncoins,
  events: [],
  garden: {
    rows: 2,
    columns: 2,
    beds: [{ bedId: 'bed-1', cell: 0, number: 1, overnightRiskHold: false }],
    plants: [],
    lanternBedId: null,
  },
});

describe('OAuth helpers', () => {
  it('extracts and validates reversed Google client ID schemes', () => {
    expect(googleReversedScheme('1234567890-abc123def.apps.googleusercontent.com'))
      .toBe('com.googleusercontent.apps.1234567890-abc123def');
    expect(googleReversedScheme('  987-xyz.apps.googleusercontent.com  '))
      .toBe('com.googleusercontent.apps.987-xyz');
    expect(googleReversedScheme('a.apps.googleusercontent.com'))
      .toBe('com.googleusercontent.apps.a');

    expect(googleReversedScheme(undefined)).toBeUndefined();
    expect(googleReversedScheme('')).toBeUndefined();
    expect(googleReversedScheme('   ')).toBeUndefined();
    expect(googleReversedScheme('.apps.googleusercontent.com')).toBeUndefined();
    expect(googleReversedScheme('-bad.apps.googleusercontent.com')).toBeUndefined();
    expect(googleReversedScheme('bad-.apps.googleusercontent.com')).toBeUndefined();
    expect(googleReversedScheme('a.b.apps.googleusercontent.com')).toBeUndefined();
    expect(googleReversedScheme('bad_char.apps.googleusercontent.com')).toBeUndefined();
    expect(googleReversedScheme('https://123-abc.apps.googleusercontent.com')).toBeUndefined();
    expect(googleReversedScheme('123-abc.example.com')).toBeUndefined();
  });

  it('builds Google native redirect URIs only for valid client IDs', () => {
    expect(googleRedirectUri('12345-client.apps.googleusercontent.com'))
      .toBe('com.googleusercontent.apps.12345-client:/oauth2redirect/google');
    expect(googleRedirectUri('not-valid')).toBeUndefined();
    expect(googleRedirectUri(undefined)).toBeUndefined();
  });

  it('selects the platform-specific Google client ID and ignores invalid entries', () => {
    const env = {
      EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: '111-ios.apps.googleusercontent.com',
      EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID: '222-android.apps.googleusercontent.com',
    };
    expect(googleClientIdForPlatform('ios', env)).toBe('111-ios.apps.googleusercontent.com');
    expect(googleClientIdForPlatform('android', env)).toBe('222-android.apps.googleusercontent.com');
    expect(googleClientIdForPlatform('web', env)).toBeUndefined();
    expect(googleClientIdForPlatform('ios', { EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: 'invalid' })).toBeUndefined();
    expect(googleClientIdForPlatform('android', {})).toBeUndefined();
  });
});

describe('decodeMe linkedProviders', () => {
  it('decodes linkedProviders when present and defaults to [] when omitted', () => {
    expect(decodeMe(sampleProfile('acct-1', { linkedProviders: ['google', 'apple'] })).linkedProviders)
      .toEqual(['google', 'apple']);
    expect(decodeMe(sampleProfile('acct-2')).linkedProviders).toEqual([]);
  });

  it('rejects malformed linkedProviders payloads', () => {
    expect(() => decodeMe(sampleProfile('acct-3', { linkedProviders: ['unknown'] }))).toThrow(ApiProtocolError);
    expect(() => decodeMe(sampleProfile('acct-4', { linkedProviders: 'google' }))).toThrow(ApiProtocolError);
  });
});

describe('ApiClient OAuth methods', () => {
  it('links and unlinks OAuth providers with bearer auth and rejects unauthenticated calls', async () => {
    const calls = vi.fn<HttpFetch>(async (url, init) => {
      const path = pathOf(url);
      if (path === '/v1/auth/guest') return Response.json({ accountId: 'guest-1', token: 'tok-guest' });
      if (path === '/v1/auth/oauth/link') {
        expect(init.method).toBe('POST');
        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tok-guest');
        expect(JSON.parse(String(init.body))).toEqual({ provider: 'apple', idToken: 'apple-jwt', nonce: 'raw-nonce' });
        return Response.json({ linked: true, providers: ['apple'] });
      }
      if (path === '/v1/auth/oauth/apple') {
        expect(init.method).toBe('DELETE');
        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tok-guest');
        return Response.json({ unlinked: true, providers: [] });
      }
      return Response.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status: 404 });
    });

    const api = makeApi(calls);
    await expect(api.linkOAuth('google', 'jwt')).rejects.toMatchObject({ status: 401, code: 'AUTH_REQUIRED' });
    await expect(api.unlinkOAuth('google')).rejects.toMatchObject({ status: 401, code: 'AUTH_REQUIRED' });
    expect(calls).not.toHaveBeenCalled();

    await api.guest('dev-1');
    await expect(api.linkOAuth('apple', 'apple-jwt', 'raw-nonce')).resolves.toEqual({ linked: true, providers: ['apple'] });
    await expect(api.unlinkOAuth('apple')).resolves.toEqual({ unlinked: true, providers: [] });
  });

  it('signs in with OAuth, updates session credentials, and enforces tester build guards', async () => {
    const calls = vi.fn<HttpFetch>(async (url, init) => {
      expect(pathOf(url)).toBe('/v1/auth/oauth/signin');
      expect(init.method).toBe('POST');
      const headers = new Headers(init.headers);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      if (headers.get('X-Bloomshock-Tester-Build') === 'valid-marker') {
        expect(body).toEqual({
          provider: 'google', idToken: 'g-jwt', nonce: 'n1', deviceKey: 'tester:dev-key', utcOffsetMinutes: -300,
        });
        return Response.json({ accountId: 'tester-acct', token: 'tok-tester', internalTest: true, providers: ['google'] });
      }
      if (headers.get('X-Bloomshock-Tester-Build') === 'unrecognized') {
        return Response.json({ accountId: 'prod-acct', token: 'tok-prod', providers: ['google'] });
      }
      expect(headers.get('X-Bloomshock-Tester-Build')).toBeNull();
      expect(body).toEqual({
        provider: 'apple', idToken: 'a-jwt', deviceKey: 'dev-key', utcOffsetMinutes: 60,
      });
      return Response.json({ accountId: 'restored-acct', token: 'tok-restored', providers: ['apple'] });
    });

    const api = makeApi(calls);
    const regular = await api.signInOAuth('apple', 'a-jwt', undefined, 'dev-key', 60);
    expect(regular).toEqual({ accountId: 'restored-acct', token: 'tok-restored', providers: ['apple'] });
    expect(api.authenticatedAccountId).toBe('restored-acct');

    // Tester build without marker fails locally without hitting the network.
    calls.mockClear();
    await expect(api.signInOAuth('google', 'g-jwt', 'n1', 'dev-key', -300, {})).rejects.toMatchObject({
      status: 403, code: 'TESTER_IDENTITY_REQUIRED',
    });
    expect(calls).not.toHaveBeenCalled();
    expect(api.authenticatedAccountId).toBe('restored-acct');

    // Tester build whose API doesn't confirm internalTest is rejected without overwriting token.
    await expect(api.signInOAuth('google', 'g-jwt', 'n1', 'dev-key', -300, { marker: 'unrecognized' })).rejects.toMatchObject({
      status: 403, code: 'TESTER_IDENTITY_REQUIRED',
    });
    expect(api.authenticatedAccountId).toBe('restored-acct');

    // Valid tester build prefixes deviceKey and sends X-Bloomshock-Tester-Build header.
    const tester = await api.signInOAuth('google', 'g-jwt', 'n1', 'dev-key', -300, { marker: 'valid-marker' });
    expect(tester).toEqual({ accountId: 'tester-acct', token: 'tok-tester', internalTest: true, providers: ['google'] });
    expect(api.authenticatedAccountId).toBe('tester-acct');
  });

  it('preserves existing session credentials when OAuth sign-in returns 404', async () => {
    const api = makeApi(async url => {
      const path = pathOf(url);
      if (path === '/v1/auth/guest') return Response.json({ accountId: 'guest-1', token: 'tok-guest' });
      if (path === '/v1/auth/oauth/signin') {
        return Response.json({ error: { code: 'OAUTH_ACCOUNT_NOT_FOUND', message: 'No garden linked.' } }, { status: 404 });
      }
      return Response.json({}, { status: 404 });
    });

    await api.guest('dev-1');
    await expect(api.signInOAuth('google', 'jwt')).rejects.toBeInstanceOf(ApiError);
    await expect(api.signInOAuth('google', 'jwt')).rejects.toMatchObject({ status: 404, code: 'OAUTH_ACCOUNT_NOT_FOUND' });
    expect(api.authenticatedAccountId).toBe('guest-1');
  });
});

describe('GardenStore.signInWithOAuth', () => {
  it('switches from an existing guest session to a restored account, stops old SSE, and marks FTUE complete', async () => {
    let guestCalls = 0;
    let activeAccount = 'guest-1';
    const calls = vi.fn<HttpFetch>(async (url, init) => {
      const path = pathOf(url);
      if (path === '/v1/auth/guest') {
        guestCalls++;
        return Response.json({ accountId: 'guest-1', token: 'tok-guest' });
      }
      if (path === '/v1/auth/oauth/signin') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        expect(body).toMatchObject({ provider: 'google', idToken: 'id-tok', nonce: 'n-1', deviceKey: 'device-key' });
        activeAccount = 'restored-1';
        return Response.json({ accountId: 'restored-1', token: 'tok-restored', providers: ['google'] });
      }
      if (path === '/v1/me') {
        const auth = new Headers(init.headers).get('Authorization');
        if (auth === 'Bearer tok-restored') {
          return Response.json(sampleProfile('restored-1', { linkedProviders: ['google'] }));
        }
        return Response.json(sampleProfile('guest-1'));
      }
      if (path === '/v1/sync/delta') {
        return Response.json(sampleDelta(activeAccount === 'restored-1' ? 2_400 : 500));
      }
      return Response.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status: 404 });
    });

    const storage = memoryStorage();
    const stopFirst = vi.fn();
    const stopSecond = vi.fn();
    let eventStreams = 0;
    const deps = { now: () => at, random: () => 0.25, id: () => 'id-1', utcOffsetMinutes: () => -300 };
    const store = createGardenStore({
      deps,
      storage,
      api: makeApi(calls),
      guestKey: async () => 'device-key',
      openEvents: () => (++eventStreams === 1 ? stopFirst : stopSecond),
    });

    store.getState().setForeground(true);
    await store.getState().sync();
    expect(store.getState().server?.accountId).toBe('guest-1');
    expect(store.getState().server?.snapshot.suncoins).toBe(500);
    expect(store.getState().demo.ftue.step).toBe('plant');
    expect(guestCalls).toBe(1);

    await store.getState().signInWithOAuth('google', 'id-tok', 'n-1');
    expect(stopFirst).toHaveBeenCalledOnce();
    expect(eventStreams).toBe(2);
    expect(guestCalls).toBe(1);
    expect(store.getState().mode).toBe('server');
    expect(store.getState().server?.accountId).toBe('restored-1');
    expect(store.getState().server?.profile.linkedProviders).toEqual(['google']);
    expect(store.getState().server?.snapshot.suncoins).toBe(2_400);
    expect(store.getState().demo.ftue.step).toBe('complete');
  });

  it('clears deletedSessionKey after account deletion and restores an OAuth garden cleanly', async () => {
    const clearGuestKey = vi.fn(async () => undefined);
    const calls = vi.fn<HttpFetch>(async (url, init) => {
      const path = pathOf(url);
      if (path === '/v1/auth/guest') return Response.json({ accountId: 'old-guest', token: 'tok-old' });
      if (path === '/v1/accounts/me') return Response.json({ deleted: true, accountId: 'old-guest' });
      if (path === '/v1/auth/oauth/signin') {
        expect(JSON.parse(String(init.body))).toMatchObject({ provider: 'apple', idToken: 'apple-tok', nonce: 'apple-nonce' });
        return Response.json({ accountId: 'backed-up', token: 'tok-backed-up', providers: ['apple'] });
      }
      if (path === '/v1/me') {
        const auth = new Headers(init.headers).get('Authorization');
        return Response.json(sampleProfile(auth === 'Bearer tok-backed-up' ? 'backed-up' : 'old-guest',
          auth === 'Bearer tok-backed-up' ? { linkedProviders: ['apple'] } : {}));
      }
      if (path === '/v1/sync/delta') return Response.json(sampleDelta(1_500));
      return Response.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status: 404 });
    });

    const storage = memoryStorage();
    const deps = { now: () => at, random: () => 0.25, id: () => 'id-1', utcOffsetMinutes: () => 0 };
    const store = createGardenStore({
      deps,
      storage,
      api: makeApi(calls),
      guestKey: async () => 'device-key',
      clearGuestKey,
    });

    await store.getState().sync();
    await store.getState().deleteAccount();
    expect(storage.getString('auth.deleted-session.v1')).toBe('1');
    expect(store.getState().mode).toBe('demo');
    expect(clearGuestKey).toHaveBeenCalledTimes(1);

    await store.getState().signInWithOAuth('apple', 'apple-tok', 'apple-nonce');
    expect(storage.getString('auth.deleted-session.v1')).toBeUndefined();
    expect(clearGuestKey).toHaveBeenCalledTimes(1);
    expect(store.getState().mode).toBe('server');
    expect(store.getState().server?.accountId).toBe('backed-up');
    expect(store.getState().server?.profile.linkedProviders).toEqual(['apple']);
    expect(store.getState().demo.ftue.step).toBe('complete');
  });

  it('intercepts Google OAuth custom-scheme redirects in +native-intent instead of navigating to unmatched route', () => {
    const uri = 'com.googleusercontent.apps.779647585748-jacipp1facpia48pk6692nn8tm3gs59g:/oauth2redirect/google?code=abc';
    expect(redirectSystemPath({ path: uri, initial: false })).toBeNull();
    expect(redirectSystemPath({ path: '/oauth2redirect/google?code=abc', initial: false })).toBeNull();
    expect(redirectSystemPath({ path: uri, initial: true })).toBe('/');
    expect(redirectSystemPath({ path: '/r/replay123', initial: false })).toBe('/r/replay123');
    expect(redirectSystemPath({ path: '/s/sos-token', initial: true })).toBe('/s/sos-token');
  });

  it('matches Android Google OAuth return URLs regardless of slash count or scheme casing', () => {
    const redirectUri = 'com.googleusercontent.apps.779647585748-jacipp1facpia48pk6692nn8tm3gs59g:/oauth2redirect/google';
    expect(isMatchingGoogleRedirectUrl(`${redirectUri}?code=abc&state=123`, redirectUri)).toBe(true);
    expect(isMatchingGoogleRedirectUrl(
      'COM.GOOGLEUSERCONTENT.APPS.779647585748-jacipp1facpia48pk6692nn8tm3gs59g:///oauth2redirect/google?code=abc',
      redirectUri,
    )).toBe(true);
    expect(isMatchingGoogleRedirectUrl('bloomshock://invite/abc', redirectUri)).toBe(false);
    expect(isMatchingGoogleRedirectUrl(null, redirectUri)).toBe(false);
  });
});
