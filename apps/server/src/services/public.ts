import { REACTIONS, utcDay, WEATHER } from '@bloomshock/engine';
import { validateAnonymousWebEvent } from '@bloomshock/telemetry';
import { HttpError } from '../errors.js';
import { containsProfanity } from '../moderation/filter.js';
import type { AppDeps } from '../runtime.js';
import { writeTelemetry } from '../telemetry.js';
import { accountDeletionRetentionDays } from './accounts.js';
import { stormCalendarDay, stormLink } from './daily-storm.js';
import { isBlocked, publicHandle } from './moderation.js';
import { getSosPage } from './raid.js';
import { replayExpired } from './replay-exports.js';

const safeNumber = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export interface AccountDeletionRequest {
  email: string;
  accountId?: string;
  handle?: string;
  reason?: string;
}

export async function recordAccountDeletionRequest(deps: AppDeps, input: AccountDeletionRequest) {
  const email = input.email.trim();
  const accountId = input.accountId?.trim() || null;
  const handle = input.handle?.trim() || null;
  const [local, domain, extra] = email.split('@');
  const validEmail = local && local.length <= 64 && domain && extra === undefined &&
    /^[a-z\d!#$%&'*+\/=?^_`{|}~-]+(?:\.[a-z\d!#$%&'*+\/=?^_`{|}~-]+)*$/i.test(local) &&
    domain.includes('.') && domain.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));
  if (!validEmail || (!accountId && !handle) ||
      [email, accountId, handle, input.reason].some(value => value?.includes('\0'))) {
    throw new HttpError(400, 'INVALID_DELETION_REQUEST', 'Enter a valid email and your account ID or handle.');
  }
  const requestId = deps.ids.next();
  const receivedAtMs = deps.clock.now();
  await deps.store.transaction(tx => tx.insert('account_deletion_requests', {
    id: requestId, email, account_id: accountId, handle, reason: input.reason?.trim() || null, received_at: receivedAtMs,
  }));
  return { requestId, status: 'received', receivedAtMs, retentionWindowDays: accountDeletionRetentionDays };
}

function mediaUrl(value: string | null, accountId: string): string | undefined {
  if (!value || value.includes(accountId) || /[\u0000-\u0020\\]/.test(value)) return;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

export function publicSos(deps: AppDeps, token: string) {
  return deps.store.transaction(async tx => {
    const info = await getSosPage(tx, deps, token);
    const now = deps.clock.now();
    const replay = info.replay;
    const dailyStorm = info.state === 'expired' ? await stormCalendarDay(tx, utcDay(now)) : undefined;
    return {
      state: info.state, page: info.state, serverNowMs: now, expiresAtMs: info.expiresAtMs ?? now,
      ...(info.commitAtMs === null ? {} : { commitAtMs: info.commitAtMs }),
      ...(replay ? { replay: { seconds: replay.seconds, cuts: replay.cuts, trapped: replay.trapped } } : {}),
      ...(dailyStorm ? { dailyStormUrl: stormLink(dailyStorm.dayNumber, token), dailyStormApi: '/v1/daily-storm/yesterday',
        dailyStormDayNumber: dailyStorm.dayNumber, dailyStormUtcDay: dailyStorm.utcDay } : {}),
      moderationContact: deps.config.moderationEmail,
    };
  });
}

export function publicReplay(deps: AppDeps, code: string, viewerId?: string) {
  return deps.store.read(async tx => {
    const row = await tx.get('share_replays', code);
    const now = deps.clock.now();
    if (!row || (row.expires_at !== null && row.expires_at <= now)) {
      throw new HttpError(404, 'REPLAY_NOT_FOUND', 'This replay is gone or private.');
    }
    const [job] = await tx.find('replay_exports', { share_code: code, status: 'ready' }, { limit: 1 });
    if (job?.account_id === row.account_id && replayExpired(deps, job, row.created_at)) {
      throw new HttpError(404, 'REPLAY_NOT_FOUND', 'This replay is gone or private.');
    }
    const account = await tx.get('accounts', row.account_id);
    if (!account || account.ejected_at !== null || account.deleted_at !== null || account.privacy_enabled ||
      (viewerId && await isBlocked(tx, viewerId, row.account_id))) {
      throw new HttpError(404, 'REPLAY_NOT_FOUND', 'This replay is gone or private.');
    }
    const log = row.event_log && typeof row.event_log === 'object' && !Array.isArray(row.event_log)
      ? Object.fromEntries(Object.entries(row.event_log)) : {};
    if (row.kind === 'daily_storm') {
      const calendar = await stormCalendarDay(tx, safeNumber(log.day) ? log.day : utcDay(row.created_at));
      return { code, outcome: row.kind, ...calendar, dailyStormUrl: stormLink(calendar.dayNumber, code),
        dailyStormApi: '/v1/daily-storm/yesterday', moderationContact: deps.config.moderationEmail };
    }
    const speciesId = typeof log.speciesId === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(log.speciesId) &&
      !log.speciesId.includes(row.account_id) ? log.speciesId : 'specimen';
    const speciesName = typeof log.speciesName === 'string' && /^[\p{L}\p{N} '-]{1,60}$/u.test(log.speciesName) &&
      !log.speciesName.includes(row.account_id) && !containsProfanity(log.speciesName) ? log.speciesName : 'Specimen';
    const strikes = Array.isArray(log.strikes) ? log.strikes.filter((value): value is string =>
      typeof value === 'string' && value !== 'clear' && Object.hasOwn(WEATHER.odds, value)).slice(0, 5) : [];
    const reactions = Array.isArray(log.reactions) ? log.reactions.filter((value): value is string =>
      typeof value === 'string' && Object.hasOwn(REACTIONS, value)).slice(0, 5) : [];
    const ownerName = await publicHandle(tx, row.account_id, viewerId);
    return {
      code, outcome: row.kind, speciesId, speciesName, ...(ownerName ? { ownerName } : {}),
      appraisal: safeNumber(log.appraisal) ? log.appraisal : 0,
      weightGrams: safeNumber(log.weightGrams) ? log.weightGrams : 0,
      strikes, reactions, videoUrl: mediaUrl(row.media_url, row.account_id),
      posterUrl: mediaUrl(row.poster_url, row.account_id), moderationContact: deps.config.moderationEmail,
    };
  });
}

export async function recordWebTelemetry(deps: AppDeps, body: Record<string, unknown>) {
  const checked = validateAnonymousWebEvent({ ...body, ts_ms: deps.clock.now() });
  if (!checked.ok) throw new HttpError(422, 'INVALID_WEB_EVENT', 'The anonymous event is invalid.');
  const event = checked.value;
  if (event.event === 'web_reinforce_tap' && event.properties?.verified) {
    // Client-side engagement reporting does not verify a reinforcement.
    await deps.store.transaction(tx => writeTelemetry(tx, deps.ids, 'web', { ...event, properties: {} }));
  } else await deps.store.transaction(tx => writeTelemetry(tx, deps.ids, 'web', event));
}

