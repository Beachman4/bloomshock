import { REACTIONS, WEATHER, type RaidSosPage, type ReactionId, type SeedKey, type StrikeWeather } from '@bloomshock/engine';

export interface SosView {
  page: RaidSosPage;
  serverNowMs: number;
  expiresAtMs: number;
  commitAtMs?: number;
  defenderName?: string;
  specimenName?: string;
  guardArmed?: boolean;
  revengeAssist?: boolean;
}

export interface ReplayView {
  code: string;
  speciesId: string;
  speciesName: string;
  ownerName?: string;
  outcome: 'harvest' | 'shatter' | 'trap' | 'raid';
  appraisal: number;
  weightGrams: number;
  strikes: StrikeWeather[];
  reactions: ReactionId[];
  rank?: { position: number; entrants: number; scope: string };
  videoUrl?: string;
  posterUrl?: string;
}

export interface AccountDeletionRequest {
  email: string;
  accountId?: string;
  handle?: string;
  reason?: string;
}

export interface AccountDeletionReceipt {
  requestId: string;
  status: string;
  receivedAtMs: number;
  retentionWindowDays: number;
}

export type ApiResult<T> = { kind: 'ok'; data: T } | { kind: 'error'; error: string } | { kind: 'offline' };
type Fields = Record<string, unknown>;
const record = (v: unknown): v is Fields => v !== null && typeof v === 'object' && !Array.isArray(v);
const string = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const number = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const boolean = (v: unknown): v is boolean => typeof v === 'boolean';
const optional = (v: unknown, check: (v: unknown) => boolean) => v === undefined || check(v);
export const validCode = (value: string) => /^[A-Za-z0-9_-]{1,64}$/.test(value);
const pages = new Set<RaidSosPage>(['armed', 'live', 'saved', 'raided', 'expired']);
const outcomes = new Set<ReplayView['outcome']>(['harvest', 'shatter', 'trap', 'raid']);
const reactions = new Set<ReactionId>(Object.keys(REACTIONS) as ReactionId[]);

const sos = (v: unknown): v is SosView => record(v) && pages.has(v.page as RaidSosPage) &&
  number(v.serverNowMs) && number(v.expiresAtMs) && optional(v.commitAtMs, number) &&
  (v.page !== 'live' || number(v.commitAtMs)) &&
  optional(v.defenderName, string) && optional(v.specimenName, string) &&
  optional(v.guardArmed, boolean) && optional(v.revengeAssist, boolean);

function replay(v: unknown): ReplayView | undefined {
  if (!record(v) || !string(v.code) || !validCode(v.code) || !string(v.speciesId) || !string(v.speciesName) ||
      !outcomes.has(v.outcome as ReplayView['outcome']) || !number(v.appraisal) || !number(v.weightGrams) ||
      !Array.isArray(v.strikes) || !v.strikes.every((s: unknown) => string(s) && s !== 'clear' && Object.hasOwn(WEATHER.odds, s)) ||
      !Array.isArray(v.reactions) || !v.reactions.every((r: unknown) => reactions.has(r as ReactionId)) ||
      !optional(v.ownerName, string) || !optional(v.videoUrl, string) || !optional(v.posterUrl, string)) return;
  const data = v as unknown as ReplayView;
  const r = v.rank;
  if (record(r) && number(r.position) && Number.isSafeInteger(r.position) && r.position > 0 &&
      number(r.entrants) && Number.isSafeInteger(r.entrants) && r.entrants >= r.position && string(r.scope)) return data;
  const { rank: ignored, ...unranked } = data;
  return unranked;
}

export const apiUrl = (path: string) => (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '') + path;

async function request<T>(path: string, parse: (v: unknown) => T | undefined, options?: RequestInit): Promise<ApiResult<T>> {
  try {
    const response = await fetch(apiUrl(path), { ...options, credentials: 'include' });
    if (response.status >= 500) return { kind: 'offline' };
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status >= 400 && response.status < 500) {
      const error = record(body) ? body.error : undefined;
      const code = record(error) ? error.code : error;
      return { kind: 'error', error: string(code) ? code : 'HTTP_' + response.status };
    }
    const data = response.ok ? parse(body) : undefined;
    return data === undefined ? { kind: 'offline' } : { kind: 'ok', data };
  } catch {
    return { kind: 'offline' };
  }
}
export const getSos = (token: string, signal: AbortSignal) =>
  request('/v1/raid/sos/' + encodeURIComponent(token), v => sos(v) ? v : undefined, { signal });
export const beginSosHold = (token: string, signal: AbortSignal) =>
  request('/v1/raid/sos/tap', v => record(v) && string(v.nonce) && number(v.startedAtMs)
    ? { nonce: v.nonce, startedAtMs: v.startedAtMs } : undefined, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, phase: 'start' }), signal,
  });
export const tapSos = (token: string, nonce: string, signal: AbortSignal) =>
  request('/v1/raid/sos/tap', v => sos(v) && 'verified' in v && boolean(v.verified)
    ? { ...v, verified: v.verified } : undefined, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, phase: 'finish', nonce }), signal,
  });

const seedKey = (v: unknown): v is Extract<SeedKey, string | number> =>
  typeof v === 'string' || (typeof v === 'number' && Number.isSafeInteger(v));

export const getYesterdayStorm = (expectedDay: number, signal: AbortSignal) =>
  request('/v1/daily-storm/yesterday', v => {
    if (!record(v) || v.day !== expectedDay || !seedKey(v.seed)) return;
    const dayNumber = number(v.dayNumber) && v.dayNumber > 0 && Number.isSafeInteger(v.dayNumber) ? v.dayNumber : undefined;
    return { day: expectedDay, seed: v.seed, dayNumber };
  }, { signal });
export const getReplay = (code: string, signal: AbortSignal) =>
  request('/v1/replays/' + encodeURIComponent(code), v => {
    const data = replay(v);
    return data?.code === code ? data : undefined;
  }, { signal });

export function requestAccountDeletion(data: AccountDeletionRequest) {
  return request<AccountDeletionReceipt>('/v1/public/account-deletion-request', v => {
    if (!record(v) || !string(v.requestId) || !string(v.status) || !number(v.receivedAtMs) ||
        !Number.isSafeInteger(v.receivedAtMs) || !Number.isFinite(new Date(v.receivedAtMs).getTime()) ||
        !number(v.retentionWindowDays) || !Number.isSafeInteger(v.retentionWindowDays)) return;
    return { requestId: v.requestId, status: v.status, receivedAtMs: v.receivedAtMs, retentionWindowDays: v.retentionWindowDays };
  }, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
}

export function safeMediaUrl(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value, location.origin);
    const api = new URL(apiUrl('/'), location.origin);
    return ['http:', 'https:'].includes(url.protocol) && [location.origin, api.origin].includes(url.origin)
      ? url.href : undefined;
  } catch {
    return undefined;
  }
}
