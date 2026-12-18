import {
  DAILY_STORM, dailyStormBoard, dailyStormTray, isGenePattern, isGeneVariant, REACTIONS, WEATHER,
  type GenePattern, type GeneVariant, type RaidSosPage, type ReactionId, type SeedKey, type StormDecision, type StrikeWeather,
  type TrayPlacement, type Wind,
} from '@bloomshock/engine';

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
  appraisal?: number;
  weightGrams?: number;
  strikes: StrikeWeather[];
  reactions: ReactionId[];
  rank?: { position: number; entrants: number; scope: string };
  videoUrl?: string;
  posterUrl?: string;
  gene?: GeneVariant;
  genePattern?: GenePattern;
}

export type Prediction = 'survive' | 'shatter';

/** A zero-stake community guess. Nothing is spent or won. */
export interface PollView {
  code: string;
  source: 'dare' | 'replay';
  artId: string;
  plantName: string;
  shatterPercent: number | null;
  gene?: GeneVariant;
  genePattern?: GenePattern;
  surviveCount: number;
  shatterCount: number;
  totalVotes: number;
  survivePct: number;
  shatterPct: number;
}

export interface PollResult extends PollView {
  prediction: Prediction;
  outcome: Prediction;
  correct: boolean;
  sameGuessPct: number;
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
  number(v.serverNowMs) && number(v.expiresAtMs) &&
  (v.commitAtMs === undefined || v.commitAtMs === null || number(v.commitAtMs)) &&
  (v.page !== 'live' || number(v.commitAtMs)) &&
  optional(v.defenderName, string) && optional(v.specimenName, string) &&
  optional(v.guardArmed, boolean) && optional(v.revengeAssist, boolean);

function parseSos(v: unknown): SosView | undefined {
  if (!sos(v)) return undefined;
  const { commitAtMs, ...rest } = v as SosView & { commitAtMs?: number | null };
  return number(commitAtMs) ? { ...rest, commitAtMs } : rest;
}

function replay(v: unknown): ReplayView | undefined {
  if (!record(v) || !string(v.code) || !validCode(v.code) || !string(v.speciesId) || !string(v.speciesName) ||
      !outcomes.has(v.outcome as ReplayView['outcome']) ||
      (v.source === 'garden_storm' ? !optional(v.appraisal, number) || !optional(v.weightGrams, number)
        : !number(v.appraisal) || !number(v.weightGrams)) ||
      !Array.isArray(v.strikes) || !v.strikes.every((s: unknown) => string(s) && s !== 'clear' && Object.hasOwn(WEATHER.odds, s)) ||
      !Array.isArray(v.reactions) || !v.reactions.every((r: unknown) => reactions.has(r as ReactionId)) ||
      !optional(v.ownerName, string) || !optional(v.videoUrl, string) || !optional(v.posterUrl, string)) return;
  const data = withGene(v as unknown as ReplayView, v);
  const r = v.rank;
  if (record(r) && number(r.position) && Number.isSafeInteger(r.position) && r.position > 0 &&
      number(r.entrants) && Number.isSafeInteger(r.entrants) && r.entrants >= r.position && string(r.scope)) return data;
  const { rank: ignored, ...unranked } = data;
  return unranked;
}

function withGene<T extends object>(data: T, v: Record<string, unknown>): T & { gene?: GeneVariant; genePattern?: GenePattern } {
  const { gene: _gene, genePattern: _pattern, ...rest } = data as T & { gene?: unknown; genePattern?: unknown };
  if (!isGeneVariant(v.gene)) return rest as T;
  return { ...rest, gene: v.gene, ...(v.gene === 'half_moon' ? { genePattern: isGenePattern(v.genePattern) ? v.genePattern : 0 } : {}) } as T;
}

const count = (v: unknown): v is number => number(v) && Number.isSafeInteger(v) && v >= 0;
const percent = (v: unknown): v is number => count(v) && v <= 100;

function poll(v: unknown, code: string): PollView | undefined {
  if (!record(v) || v.code !== code || (v.source !== 'dare' && v.source !== 'replay') || !string(v.artId) || !string(v.plantName) ||
      !(v.shatterPercent === null || percent(v.shatterPercent)) || !count(v.surviveCount) || !count(v.shatterCount) ||
      !count(v.totalVotes) || !percent(v.survivePct) || !percent(v.shatterPct)) return;
  // Whitelist the preview: a guess must never see the outcome before it is locked in.
  return withGene({ code, source: v.source as PollView['source'], artId: v.artId, plantName: v.plantName, shatterPercent: v.shatterPercent,
    surviveCount: v.surviveCount, shatterCount: v.shatterCount, totalVotes: v.totalVotes, survivePct: v.survivePct,
    shatterPct: v.shatterPct }, v);
}

const pollPath = (code: string) => '/v1/public/poll/' + encodeURIComponent(code);
export const getPoll = (code: string, signal: AbortSignal) => request<PollView>(pollPath(code), v => poll(v, code), { signal });
export const votePoll = (code: string, predict: Prediction, anonWebId: string | undefined, signal: AbortSignal) =>
  request<PollResult>(pollPath(code) + '/vote', v => {
    const view = poll(v, code);
    if (!view || !record(v) || v.prediction !== predict || (v.outcome !== 'survive' && v.outcome !== 'shatter') ||
        typeof v.correct !== 'boolean' || !percent(v.sameGuessPct)) return;
    return { ...view, prediction: predict, outcome: v.outcome, correct: v.correct, sameGuessPct: v.sameGuessPct };
  }, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ predict, anonWebId }), signal });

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
  request('/v1/raid/sos/' + encodeURIComponent(token), parseSos, { signal });
export const beginSosHold = (token: string, signal: AbortSignal) =>
  request('/v1/raid/sos/tap', v => record(v) && string(v.nonce) && number(v.startedAtMs)
    ? { nonce: v.nonce, startedAtMs: v.startedAtMs } : undefined, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, phase: 'start' }), signal,
  });
export const tapSos = (token: string, nonce: string, signal: AbortSignal) =>
  request('/v1/raid/sos/tap', v => {
    const parsed = parseSos(v);
    return parsed && record(v) && boolean(v.verified) ? { ...parsed, verified: v.verified } : undefined;
  }, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, phase: 'finish', nonce }), signal,
  });

const seedKey = (v: unknown): v is Extract<SeedKey, string | number> =>
  typeof v === 'string' || (typeof v === 'number' && Number.isSafeInteger(v));

export interface DarePreview {
  code: string;
  artId: string;
  plantName: string;
  weather: StrikeWeather;
  appraisal: number;
  bankSuncoins: number;
  shatterPercent: number;
}

export interface DareResult {
  outcome: 'accepted' | 'shattered';
  netSuncoins: number;
  choiceSuncoins: number;
  crowd?: { heldCount: number; cashedCount: number };
}

const darePath = (code: string) => '/v1/public/dare/' + encodeURIComponent(code);
export const getDare = (code: string, signal: AbortSignal) =>
  request<DarePreview>(darePath(code), v => {
    if (!record(v) || v.code !== code || v.kind !== 'hold' || !string(v.artId) || !string(v.plantName) ||
        !string(v.weather) || v.weather === 'clear' || !Object.hasOwn(WEATHER.odds, v.weather) ||
        !number(v.appraisal) || !number(v.bankSuncoins) || !number(v.shatterPercent) || v.shatterPercent > 100) return;
    // Whitelist preview fields. Even a malformed GET containing results must never reveal the strike.
    return { code, artId: v.artId, plantName: v.plantName, weather: v.weather as StrikeWeather,
      appraisal: v.appraisal, bankSuncoins: v.bankSuncoins, shatterPercent: v.shatterPercent };
  }, { signal });

export const chooseDare = (code: string, choice: StormDecision, anonWebId: string | undefined, signal: AbortSignal) =>
  request<DareResult>(darePath(code), v => {
    if (!record(v) || v.code !== code || v.choice !== choice || (v.outcome !== 'shattered' && v.outcome !== 'accepted') ||
        !number(v.netSuncoins) || !number(v.choiceSuncoins)) return;
    const result: DareResult = { outcome: v.outcome, netSuncoins: v.netSuncoins, choiceSuncoins: v.choiceSuncoins };
    const { heldCount, cashedCount } = record(v.crowd) ? v.crowd : v;
    if (number(heldCount) && Number.isSafeInteger(heldCount) && number(cashedCount) && Number.isSafeInteger(cashedCount) &&
        heldCount + cashedCount >= 50) result.crowd = { heldCount, cashedCount };
    return result;
  }, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ choice, anonWebId }), signal });

// Rebuild the shared layout from the standard tray. Never import a remote plant's stats into scoring.
function ghostBoard(value: unknown) {
  if (!record(value) || value.rows !== DAILY_STORM.rows || value.columns !== DAILY_STORM.columns ||
      !Array.isArray(value.pieces) || value.pieces.length > value.rows * value.columns) return;
  const tray = [...dailyStormTray()];
  const placements: TrayPlacement[] = [];
  for (const piece of value.pieces) {
    if (!record(piece)) return;
    const index = tray.findIndex(item => item.kind === piece.kind);
    const item = tray[index];
    if (!item) return;
    tray.splice(index, 1);
    let cell = piece.cell;
    if (item.kind === 'flora' || item.kind === 'titan') {
      if (!Array.isArray(piece.cells) || piece.cells.length !== (item.kind === 'titan' ? 4 : 1) ||
          !piece.cells.every(number)) return;
      cell = Math.min(...piece.cells);
    }
    if (!number(cell)) return;
    placements.push({ pieceId: item.id, cell, ...(item.kind === 'copper_reed' ? { redirect: piece.redirect as Wind } : {}) });
  }
  return dailyStormBoard(placements);
}

export const getDailyGhost = (code: string, linkDay: number, today: number, signal: AbortSignal) =>
  request('/v1/public/daily/' + encodeURIComponent(code), v => {
    if (!record(v) || v.ranked !== false || !number(v.day) || !Number.isSafeInteger(v.day) || v.day < 1 || v.day >= today ||
        (v.utcDay !== undefined && v.utcDay !== v.day) || (v.code !== undefined && v.code !== code) ||
        (v.day !== linkDay && v.dayNumber !== linkDay) || !seedKey(v.seed) || !number(v.score)) return;
    const placement = ghostBoard(v.placement);
    if (!placement) return;
    const handle = v.handle ?? v.ownerName;
    const name = string(handle) ? '@' + handle.replace(/^@/, '') : 'your friend';
    const dayNumber = number(v.dayNumber) && Number.isSafeInteger(v.dayNumber) && v.dayNumber > 0 ? v.dayNumber : v.day;
    return { day: v.day, seed: v.seed, dayNumber, placement, name, score: v.score };
  }, { signal });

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

function trustedOrigin(raw: string | undefined) {
  const value = raw?.trim();
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export function safeMediaUrl(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value, location.origin);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return undefined;
    const api = new URL(apiUrl('/'), location.origin);
    const replayMedia = trustedOrigin(import.meta.env.VITE_REPLAY_MEDIA_BASE_URL);
    const allowed = [location.origin, api.origin, ...(replayMedia ? [replayMedia] : [])];
    return allowed.includes(url.origin) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
