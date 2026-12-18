import { AD_PLACEMENTS } from '@bloomshock/telemetry';
import type { AdPlacement } from '@bloomshock/telemetry';
import { isIP } from 'node:net';

export const defaultPublicBaseUrl = 'https://bloomshock.the9grounds.com';
export const defaultPosthogHost = 'https://us.i.posthog.com';
const defaultModerationEmail = 'support@the9grounds.com';

export function adUnitId(value: string) {
  return value.slice(value.lastIndexOf('/') + 1);
}

function adUnitMap(raw: string, production: boolean): ReadonlyMap<AdPlacement, readonly string[]> {
  const invalid = () => new Error('Invalid ADMOB_AD_UNIT_MAP');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw invalid(); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      Object.keys(parsed).length !== AD_PLACEMENTS.length) throw invalid();
  const map = new Map<AdPlacement, readonly string[]>();
  const seen = new Set<string>();
  for (const placement of AD_PLACEMENTS) {
    const value: unknown = Object.getOwnPropertyDescriptor(parsed, placement)?.value;
    const units = Array.isArray(value) ? value : [value];
    if (!units.length) throw invalid();
    const normalized = new Set<string>();
    for (const unit of units) {
      if (typeof unit !== 'string' || /\s/.test(unit) || !adUnitId(unit)) throw invalid();
      if (production) {
        const [, publisher, slot] = /^ca-app-pub-(\d{16})\/(\d{10})$/.exec(unit) ?? [];
        if (!publisher || !slot || ['3940256099942544', '1234567890123456', '0123456789012345'].includes(publisher) ||
            /^(\d)\1+$/.test(publisher) || /^(\d)\1+$/.test(slot)) {
          throw new Error('ADMOB_AD_UNIT_MAP requires live AdMob ad unit IDs in production');
        }
      }
      const id = adUnitId(unit);
      if (seen.has(id)) throw invalid();
      normalized.add(id);
    }
    for (const id of normalized) seen.add(id);
    map.set(placement, [...normalized]);
  }
  return map;
}

export interface ReplayR2Config {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly publicBaseUrl: string;
  readonly prefix: string;
  readonly region: string;
}

export interface Config {
  readonly environment: 'development' | 'test' | 'production';
  readonly host: string;
  readonly port: number;
  readonly databaseUrl?: string;
  readonly redisUrl?: string;
  readonly jwtSecret: string;
  readonly serverSecret: string;
  readonly revenueCatWebhookAuth: string;
  readonly revenueCatAllowSandbox: boolean;
  readonly admobSsvVerifySignature: boolean;
  readonly admobAdUnitMap?: ReadonlyMap<AdPlacement, readonly string[]>;
  readonly admobSsvSecret: string;
  readonly adminApiKey: string;
  readonly moderationOperatorSecret: string;
  readonly dailyStormAttestationSecret?: string;
  readonly dailyStormAttestationGatewayUrl?: string;
  readonly testerBuildToken?: string;
  readonly testerOnlyGuests?: boolean;
  readonly dailyStormRequireAttestation: boolean;
  readonly seasonOneStartMs?: number;
  readonly asnDbPath?: string;
  readonly gachaRegions: readonly string[];
  readonly gachaLaunchRegion?: string;
  readonly gachaCountryHeader: string;
  readonly gachaTrustedProxyIps: readonly string[];
  readonly gachaDailyPurchasedLimit?: number;
  readonly pushSigningKey?: string;
  readonly fcmServiceAccountJson?: string;
  readonly corsOrigins: readonly string[];
  readonly trustProxy: false | 1;
  readonly bodyLimit: number;
  readonly rateLimit: number;
  readonly guestIssuanceRateLimit: number;
  readonly accountDeletionRequestRateLimit: number;
  readonly authenticatedIpRateLimit: number;
  readonly revenueCatRateLimit: number;
  readonly admobSsvRateLimit: number;
  readonly sessionTtlMs: number;
  readonly pgPoolMax: number;
  readonly eventReplicaLimit: number;
  readonly configVersion: string;
  readonly publicBaseUrl: string;
  readonly moderationEmail: string;
  readonly replayStorageDir: string;
  readonly replayStorageMaxBytes: number;
  readonly replayRetentionMs: number;
  readonly replayFontPath?: string;
  readonly replayR2?: ReplayR2Config;
  readonly oauthGoogleClientIds: readonly string[];
  readonly oauthAppleClientIds: readonly string[];
  readonly posthogApiKey?: string;
  readonly posthogHost: string;
}

export const seasonDurationMs = 30 * 86_400_000;

function flag(env: NodeJS.ProcessEnv, key: string): boolean {
  const value = env[key];
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('Invalid ' + key);
}

function integer(env: NodeJS.ProcessEnv, key: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = env[key];
  if (raw === undefined) return fallback;
  const number = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new Error('Invalid ' + key);
  }
  return number;
}

function connection(env: NodeJS.ProcessEnv, key: string, protocols: readonly string[]): string | undefined {
  const raw = env[key];
  if (!raw) return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Invalid ' + key); }
  if (!protocols.includes(url.protocol) || !url.hostname) throw new Error('Invalid ' + key);
  return raw;
}

function parseList(value: string | undefined): string[] {
  return value?.split(',').map(item => item.trim()).filter(Boolean) ?? [];
}

function parseReplayR2(env: NodeJS.ProcessEnv): ReplayR2Config | undefined {
  const endpoint = env.REPLAY_R2_ENDPOINT?.trim() || '';
  const bucket = env.REPLAY_R2_BUCKET?.trim() || '';
  const accessKeyId = env.REPLAY_R2_ACCESS_KEY_ID?.trim() || '';
  const secretAccessKey = env.REPLAY_R2_SECRET_ACCESS_KEY?.trim() || '';
  const rawPublicBase = env.REPLAY_R2_PUBLIC_BASE_URL?.trim() || '';
  const present = [endpoint, bucket, accessKeyId, secretAccessKey, rawPublicBase].filter(Boolean).length;
  if (present === 0) return undefined;
  if (present < 5) {
    throw new Error('Incomplete REPLAY_R2_* configuration: set REPLAY_R2_ENDPOINT, REPLAY_R2_BUCKET, REPLAY_R2_ACCESS_KEY_ID, REPLAY_R2_SECRET_ACCESS_KEY, and REPLAY_R2_PUBLIC_BASE_URL.');
  }
  const parsedEndpoint = new URL(endpoint);
  if (parsedEndpoint.protocol !== 'https:' || parsedEndpoint.username || parsedEndpoint.password) {
    throw new Error('Invalid REPLAY_R2_ENDPOINT');
  }
  const parsedPublic = new URL(rawPublicBase);
  if (parsedPublic.protocol !== 'https:' || parsedPublic.username || parsedPublic.password) {
    throw new Error('Invalid REPLAY_R2_PUBLIC_BASE_URL');
  }
  const prefix = (env.REPLAY_R2_PREFIX ?? 'replays').trim().replace(/^\/+|\/+$/g, '');
  const region = env.REPLAY_R2_REGION?.trim() || 'auto';
  return {
    endpoint: parsedEndpoint.origin,
    bucket,
    accessKeyId,
    secretAccessKey,
    publicBaseUrl: parsedPublic.href.replace(/\/+$/, ''),
    prefix,
    region,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const environment = env.NODE_ENV ?? 'development';
  if (environment !== 'development' && environment !== 'test' && environment !== 'production') {
    throw new Error('Invalid NODE_ENV');
  }
  const databaseUrl = connection(env, 'DATABASE_URL', ['postgres:', 'postgresql:']);
  const redisUrl = connection(env, 'REDIS_URL', ['redis:', 'rediss:']);
  if (environment === 'production') {
    for (const key of ['DATABASE_URL', 'JWT_SECRET', 'SERVER_SECRET', 'REVENUECAT_WEBHOOK_AUTH']) {
      if (!env[key]?.trim()) throw new Error(key + ' is required in production');
    }
    if ((env.JWT_SECRET?.length ?? 0) < 32 || (env.SERVER_SECRET?.length ?? 0) < 32) {
      throw new Error('JWT_SECRET and SERVER_SECRET require at least 32 characters in production');
    }
  }
  const corsOrigins = parseList(env.CORS_ORIGIN);
  for (const origin of corsOrigins) {
    let url: URL;
    try { url = new URL(origin); } catch { throw new Error('Invalid CORS_ORIGIN entry'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) throw new Error('Invalid CORS_ORIGIN entry');
  }
  if (env.TRUST_PROXY && env.TRUST_PROXY !== '1' && env.TRUST_PROXY !== 'false') {
    throw new Error('TRUST_PROXY must be false or 1 (the immediate proxy hop)');
  }
  const trustProxy = env.TRUST_PROXY === '1' ? 1 : false;
  const gachaRegions = parseList(env.GACHA_ALLOWED_REGIONS).map(region => region.toUpperCase());
  if (gachaRegions.some(region => !/^[A-Z]{2}$/.test(region))) throw new Error('Invalid GACHA_ALLOWED_REGIONS');
  const gachaLaunchRegion = env.GACHA_LAUNCH_REGION?.trim().toUpperCase();
  if (gachaLaunchRegion && !/^[A-Z]{2}$/.test(gachaLaunchRegion)) throw new Error('Invalid GACHA_LAUNCH_REGION');
  const gachaCountryHeader = (env.GACHA_COUNTRY_HEADER ?? 'cf-ipcountry').toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(gachaCountryHeader)) throw new Error('Invalid GACHA_COUNTRY_HEADER');
  const gachaTrustedProxyIps = parseList(env.GACHA_TRUSTED_PROXY_IPS);
  if (gachaTrustedProxyIps.some(ip => !isIP(ip)) || (gachaTrustedProxyIps.length && !trustProxy)) {
    throw new Error('GACHA_TRUSTED_PROXY_IPS requires valid IPs and TRUST_PROXY=1');
  }
  const moderationOperatorSecret = env.MODERATION_OPERATOR_SECRET ?? '';
  if (moderationOperatorSecret && [env.JWT_SECRET, env.SERVER_SECRET, env.REVENUECAT_WEBHOOK_AUTH].includes(moderationOperatorSecret)) {
    throw new Error('MODERATION_OPERATOR_SECRET must be distinct');
  }
  if (env.DAILY_STORM_ATTESTATION_SECRET && env.DAILY_STORM_ATTESTATION_SECRET.length < 32) {
    throw new Error('DAILY_STORM_ATTESTATION_SECRET requires at least 32 characters');
  }
  const dailyStormAttestationGatewayUrl = connection(env, 'DAILY_STORM_ATTESTATION_GATEWAY_URL',
    environment === 'production' ? ['https:'] : ['http:', 'https:']);
  if (dailyStormAttestationGatewayUrl && (!env.DAILY_STORM_ATTESTATION_SECRET ||
      new URL(dailyStormAttestationGatewayUrl).origin !== dailyStormAttestationGatewayUrl.replace(/\/$/, ''))) {
    throw new Error('DAILY_STORM_ATTESTATION_GATEWAY_URL requires a gateway origin and DAILY_STORM_ATTESTATION_SECRET');
  }
  const jwtSecret = env.JWT_SECRET ?? 'bloomshock-development-jwt-secret';
  const serverSecret = env.SERVER_SECRET ?? 'bloomshock-development-server-secret';
  const revenueCatWebhookAuth = env.REVENUECAT_WEBHOOK_AUTH ?? '';
  const admobSsvSecret = env.ADMOB_SSV_SECRET ?? '';
  const adminApiKey = env.ADMIN_API_KEY ?? '';
  const testerBuildToken = env.TESTER_BUILD_TOKEN || undefined;
  const testerOnlyGuests = flag(env, 'TESTER_ONLY_GUESTS');
  if ((testerOnlyGuests || testerBuildToken !== undefined) &&
      (!testerBuildToken || !/^[A-Za-z0-9_-]{32,256}$/.test(testerBuildToken))) {
    throw new Error('TESTER_BUILD_TOKEN requires 32 to 256 URL-safe characters');
  }
  if (adminApiKey && [jwtSecret, serverSecret, revenueCatWebhookAuth, moderationOperatorSecret, admobSsvSecret,
    env.DAILY_STORM_ATTESTATION_SECRET, env.PUSH_SIGNING_KEY].includes(adminApiKey)) {
    throw new Error('ADMIN_API_KEY must be distinct');
  }
  if (adminApiKey && environment === 'production' && adminApiKey.trim().length < 32) {
    throw new Error('ADMIN_API_KEY requires at least 32 characters in production');
  }
  const rawAdUnitMap = env.ADMOB_AD_UNIT_MAP?.trim();
  if (!rawAdUnitMap && environment === 'production') throw new Error('ADMOB_AD_UNIT_MAP is required in production');
  const admobAdUnitMap = rawAdUnitMap ? adUnitMap(rawAdUnitMap, environment === 'production') : undefined;
  const admobSsvVerifySignature = flag(env, 'ADMOB_SSV_VERIFY_SIGNATURE');
  if (environment === 'production' && !admobSsvVerifySignature) {
    throw new Error('ADMOB_SSV_VERIFY_SIGNATURE must be true in production');
  }
  const publicBaseUrl = connection(env, 'PUBLIC_BASE_URL', environment === 'production' ? ['https:'] : ['http:', 'https:']);
  if (publicBaseUrl && new URL(publicBaseUrl).origin !== publicBaseUrl) throw new Error('Invalid PUBLIC_BASE_URL');
  const oauthClientIdPattern = /^[\x21-\x7E]{1,256}$/;
  const oauthGoogleClientIds = [...new Set(parseList(env.OAUTH_GOOGLE_CLIENT_IDS))];
  if (oauthGoogleClientIds.some(id => !oauthClientIdPattern.test(id))) throw new Error('Invalid OAUTH_GOOGLE_CLIENT_IDS');
  const oauthAppleClientIds = [...new Set(parseList(env.OAUTH_APPLE_CLIENT_IDS))];
  if (oauthAppleClientIds.some(id => !oauthClientIdPattern.test(id))) throw new Error('Invalid OAUTH_APPLE_CLIENT_IDS');
  const posthogApiKey = env.POSTHOG_API_KEY?.trim() || undefined;
  const rawPosthogHost = env.POSTHOG_HOST?.trim();
  let posthogHost = defaultPosthogHost;
  if (rawPosthogHost) {
    let parsedPosthogHost: URL;
    try { parsedPosthogHost = new URL(rawPosthogHost); } catch { throw new Error('Invalid POSTHOG_HOST'); }
    const allowedProtocols = environment === 'production' ? ['https:'] : ['http:', 'https:'];
    const normalizedPosthogHost = rawPosthogHost.replace(/\/$/, '');
    if (!allowedProtocols.includes(parsedPosthogHost.protocol) || !parsedPosthogHost.hostname ||
        parsedPosthogHost.username || parsedPosthogHost.password || parsedPosthogHost.origin !== normalizedPosthogHost) {
      throw new Error('Invalid POSTHOG_HOST');
    }
    posthogHost = parsedPosthogHost.origin;
  }
  const rateLimit = integer(env, 'REQUESTS_PER_MINUTE', 120);
  return {
    environment, host: env.HOST ?? '0.0.0.0', port: integer(env, 'PORT', 4000, 65_535),
    ...(databaseUrl ? { databaseUrl } : {}), ...(redisUrl ? { redisUrl } : {}),
    jwtSecret, serverSecret, revenueCatWebhookAuth, admobSsvSecret, adminApiKey,
    ...(admobAdUnitMap ? { admobAdUnitMap } : {}),
    admobSsvVerifySignature,
    publicBaseUrl: publicBaseUrl ?? defaultPublicBaseUrl,
    moderationEmail: env.MODERATION_EMAIL?.trim() || defaultModerationEmail,
    replayStorageDir: env.REPLAY_STORAGE_DIR?.trim() || '/data/replays',
    replayStorageMaxBytes: integer(env, 'REPLAY_STORAGE_MAX_BYTES', 1024 ** 3),
    replayRetentionMs: integer(env, 'REPLAY_RETENTION_MS', seasonDurationMs),
    ...(env.REPLAY_FONT_PATH?.trim() ? { replayFontPath: env.REPLAY_FONT_PATH } : {}),
    ...(parseReplayR2(env) ? { replayR2: parseReplayR2(env)! } : {}),
    revenueCatAllowSandbox: flag(env, 'REVENUECAT_ALLOW_SANDBOX'), moderationOperatorSecret, gachaRegions,
    gachaCountryHeader, gachaTrustedProxyIps, ...(gachaLaunchRegion ? { gachaLaunchRegion } : {}),
    dailyStormRequireAttestation: flag(env, 'DAILY_STORM_REQUIRE_ATTESTATION'),
    ...(dailyStormAttestationGatewayUrl ? { dailyStormAttestationGatewayUrl } : {}),
    ...(testerBuildToken ? { testerBuildToken, testerOnlyGuests } : {}),
    ...(env.DAILY_STORM_ATTESTATION_SECRET ? { dailyStormAttestationSecret: env.DAILY_STORM_ATTESTATION_SECRET } : {}),
    ...(env.SEASON_ONE_START_MS ? {
      seasonOneStartMs: integer(env, 'SEASON_ONE_START_MS', 0, 8_640_000_000_000_000 - seasonDurationMs),
    } : {}),
    ...(env.ASN_DB_PATH?.trim() ? { asnDbPath: env.ASN_DB_PATH } : {}),
    ...(!env.GACHA_DAILY_PURCHASED_LIMIT ? {} : {
      gachaDailyPurchasedLimit: integer(env, 'GACHA_DAILY_PURCHASED_LIMIT', 0),
    }),
    ...(env.PUSH_SIGNING_KEY ? { pushSigningKey: env.PUSH_SIGNING_KEY } : {}),
    ...(env.FCM_SERVICE_ACCOUNT_JSON ? { fcmServiceAccountJson: env.FCM_SERVICE_ACCOUNT_JSON } : {}),
    corsOrigins, trustProxy, bodyLimit: integer(env, 'BODY_LIMIT_BYTES', 65_536),
    rateLimit,
    guestIssuanceRateLimit: integer(env, 'GUEST_ISSUANCE_REQUESTS_PER_MINUTE', 20),
    accountDeletionRequestRateLimit: integer(env, 'ACCOUNT_DELETION_REQUESTS_PER_MINUTE', 5),
    authenticatedIpRateLimit: integer(env, 'AUTHENTICATED_IP_REQUESTS_PER_MINUTE', Math.max(rateLimit, 1_200)),
    revenueCatRateLimit: integer(env, 'REVENUECAT_REQUESTS_PER_MINUTE', 1_200),
    admobSsvRateLimit: integer(env, 'ADMOB_SSV_REQUESTS_PER_MINUTE', 1_200),
    sessionTtlMs: integer(env, 'SESSION_TTL_MS', 30 * 86_400_000),
    pgPoolMax: integer(env, 'PG_POOL_MAX', 20, 100),
    eventReplicaLimit: integer(env, 'EVENT_REPLICA_LIMIT', 5_000, 50_000),
    configVersion: env.CONFIG_VERSION ?? 'm3-v1',
    oauthGoogleClientIds,
    oauthAppleClientIds,
    ...(posthogApiKey ? { posthogApiKey } : {}),
    posthogHost,
  };
}
