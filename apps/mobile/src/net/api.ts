import { isOAuthProvider, type OAuthProvider } from '../platform/oauth-helpers';
import { ServerClock } from './clock';
import { definitiveStatus, durableMutation, type IntentJournal, type PendingIntent } from './intents';

export const DEFAULT_API_URL = 'https://bloomshock.the9grounds.com';
export type ApiPath = `/v1/${string}` | '/health';
export type Decoder<T> = (value: unknown) => T;

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApiError';
  }
}

export class ApiUnavailableError extends Error {
  constructor(cause: unknown) {
    super('Can’t reach Bloomshock. Check your connection.', { cause });
    this.name = 'ApiUnavailableError';
  }
}

export class ApiProtocolError extends Error {
  constructor(message = 'Something went wrong on our end. Try again.', options?: ErrorOptions) {
    super(message, options);
    this.name = 'ApiProtocolError';
  }
}

export interface ApiRequest {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  readonly body?: unknown;
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface GuestSession { readonly accountId: string; readonly token: string; readonly internalTest?: boolean }
export interface OAuthLinkResponse { readonly linked: boolean; readonly providers: readonly OAuthProvider[] }
export interface OAuthUnlinkResponse { readonly unlinked: boolean; readonly providers: readonly OAuthProvider[] }
export interface OAuthSession extends GuestSession { readonly providers: readonly OAuthProvider[] }

function decodeOAuthProviders(value: unknown): OAuthProvider[] {
  if (!Array.isArray(value) || !value.every(isOAuthProvider)) {
    throw new ApiProtocolError('Couldn’t read linked accounts. Try again.');
  }
  return [...value];
}

export const decodeGuest: Decoder<GuestSession> = value => {
  const data = record(value);
  if (typeof data?.accountId !== 'string' || !data.accountId || typeof data.token !== 'string' || !data.token) {
    throw new ApiProtocolError('Couldn’t sign you in. Try again.');
  }
  return { accountId: data.accountId, token: data.token,
    ...(typeof data.internalTest === 'boolean' ? { internalTest: data.internalTest } : {}) };
};

export const decodeOAuthLink: Decoder<OAuthLinkResponse> = value => {
  const data = record(value);
  if (typeof data?.linked !== 'boolean') throw new ApiProtocolError('Couldn’t link your account. Try again.');
  return { linked: data.linked, providers: decodeOAuthProviders(data.providers) };
};

export const decodeOAuthUnlink: Decoder<OAuthUnlinkResponse> = value => {
  const data = record(value);
  if (typeof data?.unlinked !== 'boolean') throw new ApiProtocolError('Couldn’t unlink your account. Try again.');
  return { unlinked: data.unlinked, providers: decodeOAuthProviders(data.providers) };
};

export const decodeOAuthSession: Decoder<OAuthSession> = value => {
  const session = decodeGuest(value);
  const data = record(value);
  return { ...session, providers: decodeOAuthProviders(data?.providers) };
};

type HeaderSource = Pick<Headers, 'get'>;
export type HttpResponse = Pick<Response, 'status' | 'ok' | 'json'> & { headers: HeaderSource };
export type HttpFetch = (url: string, init: RequestInit) => Promise<HttpResponse>;

export class ApiClient {
  private token: string | undefined;
  private accountId: string | undefined;
  private journal: IntentJournal | undefined;
  private readonly sending = new Map<string, Promise<unknown>>();
  private readonly base: string;

  constructor(
    readonly clock: ServerClock,
    baseUrl = process.env.EXPO_PUBLIC_API_URL || DEFAULT_API_URL,
    private readonly fetcher: HttpFetch = fetch,
    private readonly timeoutMs = 5_000,
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  setToken(token: string | undefined) {
    this.token = token;
    this.accountId = undefined;
  }

  trackIntents(journal: IntentJournal) { this.journal = journal; }
  get authenticated() { return this.token !== undefined; }
  get authenticatedAccountId() { return this.accountId; }

  assertDurableActions() {
    if (!this.journal || !this.accountId) throw new Error('Connect to Bloomshock before you buy.');
    this.journal.list(this.accountId);
  }

  prepare(path: ApiPath, request: ApiRequest = {}, accept = 'application/json') {
    const headers = new Headers(request.headers);
    headers.set('Accept', accept);
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    if (request.idempotencyKey) headers.set('Idempotency-Key', request.idempotencyKey);
    if (request.body !== undefined) headers.set('Content-Type', 'application/json');
    const init: RequestInit = { headers, method: request.method ?? 'GET' };
    if (request.body !== undefined) init.body = JSON.stringify(request.body);
    return { url: this.base + path, headers, init };
  }

  async request<T>(path: ApiPath, decode: Decoder<T>, request: ApiRequest = {}): Promise<T> {
    if (this.journal && request.method === 'POST' && durableMutation(path)) {
      const account = this.accountId;
      if (!account) throw new ApiError(401, 'AUTH_REQUIRED', 'Connect to Bloomshock first.');
      const intent = this.journal.enqueue(account, path, JSON.stringify(request.body ?? {}), request.idempotencyKey);
      return decode(await this.sendIntent(account, intent, request.signal));
    }
    return this.send(path, decode, request);
  }

  private sendIntent(account: string, intent: PendingIntent, signal?: AbortSignal): Promise<unknown> {
    const journal = this.journal;
    if (!journal || account !== this.accountId) throw new ApiError(401, 'ACCOUNT_CHANGED', 'Reconnect to finish that.');
    const flightKey = JSON.stringify([account, intent.path, intent.key]);
    const sending = this.sending.get(flightKey);
    if (sending) return sending;
    const flight = this.send(intent.path, value => value, { method: 'POST', body: JSON.parse(intent.body),
      idempotencyKey: intent.key, ...(signal ? { signal } : {}) }).then(value => {
      journal.finish(account, intent, value);
      return value;
    }, error => {
      if (error instanceof ApiError && definitiveStatus(error.status) &&
          !(intent.path === '/v1/guild/storm/activate' && error.code === 'GUILD_STORM_PURCHASE_REQUIRED')) {
        journal.finish(account, intent);
      }
      throw error;
    }).finally(() => { this.sending.delete(flightKey); });
    this.sending.set(flightKey, flight);
    return flight;
  }

  async reconcileIntents() {
    const account = this.accountId;
    if (!this.journal || !account) return;
    for (const intent of this.journal.list(account)) {
      try { await this.sendIntent(account, intent); }
      catch (error) {
        if (!(error instanceof ApiError) || error.status === 401) throw error;
      }
    }
  }

  async deleteAccount() {
    const token = this.token;
    if (!token) throw new ApiError(401, 'AUTH_REQUIRED', 'Connect to delete your account.');
    await this.request('/v1/accounts/me', value => {
      if (value !== undefined && record(value)?.deleted !== true) throw new ApiProtocolError('We couldn’t confirm your account was deleted. Try again.');
    }, { method: 'DELETE', body: { confirm: true } });
    if (this.token === token) this.setToken(undefined);
  }

  private async send<T>(path: ApiPath, decode: Decoder<T>, request: ApiRequest): Promise<T> {
    const { url, init } = this.prepare(path, request);
    const abort = new AbortController();
    const cancel = () => abort.abort();
    request.signal?.addEventListener('abort', cancel, { once: true });
    if (request.signal?.aborted) cancel();
    const timeout = setTimeout(cancel, this.timeoutMs);
    try {
      const sentAt = this.clock.wallTime();
      let response: HttpResponse;
      try {
        response = await this.fetcher(url, { ...init, signal: abort.signal });
      } catch (error) {
        if (request.signal?.aborted) throw error;
        throw new ApiUnavailableError(error);
      }
      this.clock.observe(response.headers.get('X-Server-Time-Ms'), sentAt, this.clock.wallTime());
      let body: unknown;
      if (response.status !== 204) {
        try { body = await response.json(); } catch (error) {
          if (response.ok) throw new ApiProtocolError('Something went wrong on our end. Try again.', { cause: error });
        }
      }
      if (!response.ok) {
        const detail = record(record(body)?.error);
        throw new ApiError(response.status, typeof detail?.code === 'string' ? detail.code : 'HTTP_ERROR',
          typeof detail?.message === 'string' ? detail.message : `Something went wrong (${response.status}). Try again.`);
      }
      return decode(body);
    } finally {
      clearTimeout(timeout);
      request.signal?.removeEventListener('abort', cancel);
    }
  }

  async guest(deviceKey: string, signal?: AbortSignal, utcOffsetMinutes = -new Date(this.clock.wallTime()).getTimezoneOffset(),
    testerBuild?: { readonly marker?: string }) {
    const marker = testerBuild?.marker?.trim();
    const testerUnavailable = () => new ApiError(403, 'TESTER_IDENTITY_REQUIRED',
      'Online play needs an API that recognizes this tester build.');
    if (testerBuild && !marker) throw testerUnavailable();
    const session = await this.request('/v1/auth/guest', decodeGuest, {
      method: 'POST', body: { deviceKey: testerBuild ? 'tester:' + deviceKey : deviceKey, utcOffsetMinutes },
      ...(marker ? { headers: { 'X-Bloomshock-Tester-Build': marker } } : {}),
      ...(signal ? { signal } : {}),
    });
    if (testerBuild && session.internalTest !== true) throw testerUnavailable();
    this.token = session.token;
    this.accountId = session.accountId;
    return session;
  }

  async linkOAuth(provider: OAuthProvider, idToken: string, nonce?: string): Promise<OAuthLinkResponse> {
    if (!this.token) throw new ApiError(401, 'AUTH_REQUIRED', 'Connect to link your account.');
    return this.request('/v1/auth/oauth/link', decodeOAuthLink, {
      method: 'POST',
      body: { provider, idToken, ...(nonce ? { nonce } : {}) },
    });
  }

  async unlinkOAuth(provider: OAuthProvider): Promise<OAuthUnlinkResponse> {
    if (!this.token) throw new ApiError(401, 'AUTH_REQUIRED', 'Connect to unlink your account.');
    return this.request(`/v1/auth/oauth/${provider}`, decodeOAuthUnlink, { method: 'DELETE' });
  }

  async signInOAuth(
    provider: OAuthProvider,
    idToken: string,
    nonce?: string,
    deviceKey?: string,
    utcOffsetMinutes = -new Date(this.clock.wallTime()).getTimezoneOffset(),
    testerBuild?: { readonly marker?: string },
  ): Promise<OAuthSession> {
    const marker = testerBuild?.marker?.trim();
    const testerUnavailable = () => new ApiError(403, 'TESTER_IDENTITY_REQUIRED',
      'Online play needs an API that recognizes this tester build.');
    if (testerBuild && !marker) throw testerUnavailable();
    const session = await this.request('/v1/auth/oauth/signin', decodeOAuthSession, {
      method: 'POST',
      body: {
        provider,
        idToken,
        ...(nonce ? { nonce } : {}),
        ...(deviceKey ? { deviceKey: testerBuild ? 'tester:' + deviceKey : deviceKey } : {}),
        utcOffsetMinutes,
      },
      ...(marker ? { headers: { 'X-Bloomshock-Tester-Build': marker } } : {}),
    });
    if (testerBuild && session.internalTest !== true) throw testerUnavailable();
    this.token = session.token;
    this.accountId = session.accountId;
    return session;
  }
}
