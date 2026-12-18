import { createHmac } from 'node:crypto';
import {
  GENES, advanceDailyStorm, completeDailyStorm, DAILY_STORM, dailyStormClientView, dailyStormDecisionScore, dailyStormForecast, dailyStormMedal,
  dailyStormPar, dailyStormPercentile, dailyStormShare, dailyStormTray, dailyStormWebDemo, dailyStormWebDemoDay,
  decideDailyStorm, EngineError, revealDailyStorm, submitDailyStormPlacement, updateDailyStormPlacement, utcDay,
} from '@bloomshock/engine';
import type { DailyStormAttempt, RankedStormLedger, StormDecision, TrayPlacement } from '@bloomshock/engine';
import { assertAccountActive, requireHandle } from '../auth.js';
import { HttpError } from '../errors.js';
import { withIdempotency } from '../idempotency.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, DailyStormAttemptsRow, DailyStormDaysRow, DailyStormLedgerRow, Json, Reader, Transaction } from '../store/index.js';
import { enumValues } from '../store/tables/definition.js';
import { writeTelemetry } from '../telemetry.js';
import { firstFrontActive } from './first-front.js';
import { mysteryBulbGene, mysteryBulbSource } from './genetics.js';
import { matchesSecret, publicHandle } from './moderation.js';
import { seasonOneId } from './seasons.js';
import { lockAccounts } from './wallet.js';

const dayMs = 86_400_000;
const placementMs = DAILY_STORM.placementSeconds * 1_000;
const runMs = DAILY_STORM.totalSeconds * 1_000;

export async function stormCalendarDay(tx: Reader, day: number) {
  const season = await tx.get('seasons', seasonOneId);
  const firstDay = season ? utcDay(season.starts_at) : day;
  return { utcDay: day, dayNumber: Math.max(0, day - firstDay + 1) };
}

export function stormLink(dayNumber: number, code: string): string {
  return '/d/' + dayNumber + '/' + encodeURIComponent(code);
}

function seedForDay(deps: AppDeps, day: number): string {
  return createHmac('sha256', deps.config.serverSecret).update('daily-storm\0' + day).digest('hex');
}

function entryTicket(deps: AppDeps, day: number): string {
  const signature = createHmac('sha256', deps.config.serverSecret).update('daily-storm-entry\0' + day).digest('base64url');
  return String(day) + '.' + signature;
}

async function requireStormUnlock(tx: Reader, deps: AppDeps, accountId: string, now: number, ticket?: string) {
  const tutorial = await tx.get('ftue_entitlements', accountId);
  if (tutorial) {
    const front = await tx.get('first_front', accountId);
    if (front && !firstFrontActive(front, now)) return;
    const day = utcDay(now);
    if ((ticket && (matchesSecret(ticket, entryTicket(deps, day)) || matchesSecret(ticket, entryTicket(deps, day - 1)))) ||
      await tx.get('referrals', accountId)) return;
    const sessions = await tx.find('presence_intervals', { account_id: accountId }, {
      orderBy: [['starts_at', 'desc']], limit: 2,
    });
    if (sessions.length === 2 && sessions[0]!.starts_at > tutorial.claimed_at) return;
  }
  throw new HttpError(409, 'DAILY_STORM_LOCKED', 'Finish First Front to unlock Daily Storm.');
}

export async function rankedDevice(deps: AppDeps, accountId: string, proof: string | undefined): Promise<string | null> {
  const secret = deps.config.dailyStormAttestationSecret;
  const resolver = deps.verifyDailyStormDevice;
  if (!resolver && !secret) {
    if (deps.config.dailyStormRequireAttestation) {
      throw new HttpError(503, 'ATTESTATION_UNAVAILABLE', 'Ranked is down right now. Try practice instead.');
    }
    return null;
  }
  if (proof === undefined && !deps.config.dailyStormRequireAttestation) return null;
  proof = proof?.trim();
  if (proof && (proof.length > 16_384 || /[\r\n,]/.test(proof))) {
    throw new HttpError(403, 'ATTESTATION_REQUIRED', 'We couldn’t verify this device, so ranked is off.');
  }
  let device: string | null = null;
  if (resolver && proof) device = await resolver(accountId, proof);
  else if (secret && proof) {
    // The attestation gateway signs the base64url JSON after verifying the device with its platform.
    const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(proof);
    if (match && matchesSecret(match[2], createHmac('sha256', secret).update(match[1]!).digest('base64url'))) {
      try {
        const value: unknown = JSON.parse(Buffer.from(match[1]!, 'base64url').toString('utf8'));
        const now = deps.clock.now();
        if (value && typeof value === 'object' && 'accountId' in value && value.accountId === accountId &&
          'deviceId' in value && typeof value.deviceId === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value.deviceId) &&
          'expiresAtMs' in value && typeof value.expiresAtMs === 'number' && Number.isSafeInteger(value.expiresAtMs) &&
          value.expiresAtMs > now && value.expiresAtMs <= now + 300_000) device = value.deviceId;
      } catch {
        // Invalid assertions use the same error as missing assertions.
      }
    }
  }
  if (!device) throw new HttpError(403, 'ATTESTATION_REQUIRED', 'We couldn’t verify this device, so ranked is off.');
  return createHmac('sha256', deps.config.serverSecret).update('daily-storm-device\0' + device).digest('hex');
}

function asJson(value: object): Json {
  return JSON.parse(JSON.stringify(value));
}

function engineState(row: DailyStormAttemptsRow, seed: string): DailyStormAttempt {
  // These four JSON columns are snapshots written by saveAttempt and reveal.
  return {
    mode: row.ranked ? 'ranked' : 'practice', day: row.day, seed, forecast: dailyStormForecast(seed),
    revealedAtMs: row.revealed_at, updatedAtMs: row.updated_at,
    ...(row.submitted_at === null ? {} : { submittedAtMs: row.submitted_at }),
    ...(row.finished_at === null ? {} : { finishedAtMs: row.finished_at }),
    placement: row.placement as unknown as DailyStormAttempt['placement'],
    board: row.board as unknown as DailyStormAttempt['board'],
    pending: row.pending as DailyStormAttempt['pending'],
    storms: row.storms as unknown as DailyStormAttempt['storms'],
  };
}

function engineLedger(row: DailyStormLedgerRow | undefined): RankedStormLedger {
  return {
    ...(row?.attempted_day == null ? {} : { attemptedDay: row.attempted_day }),
    ...(row?.completed_day == null ? {} : { completedDay: row.completed_day }),
    streak: row?.streak ?? 0, longestStreak: row?.longest_streak ?? 0,
  };
}

async function stormDay(tx: Transaction, deps: AppDeps, day: number): Promise<DailyStormDaysRow> {
  const existing = await tx.get('daily_storm_days', day);
  if (existing) return existing;
  const seed = seedForDay(deps, day);
  const created = await tx.insertIfAbsent('daily_storm_days', {
    day, seed, published_at: day * dayMs, par: dailyStormPar(dailyStormForecast(seed)),
  });
  return created ?? (await tx.get('daily_storm_days', day))!;
}

async function saveAttempt(tx: Transaction, deps: AppDeps, account: AccountsRow, day: DailyStormDaysRow,
  row: DailyStormAttemptsRow, state: DailyStormAttempt, previous: DailyStormAttempt) {
  if (row.finished_at !== null || state === previous) return row;
  const patch: Partial<DailyStormAttemptsRow> = {
    updated_at: state.updatedAtMs, submitted_at: state.submittedAtMs ?? null, finished_at: state.finishedAtMs ?? null,
    placement: asJson(state.placement), board: asJson(state.board), pending: asJson(state.pending), storms: asJson(state.storms),
  };
  if (state.finishedAtMs !== undefined) {
    const ledger = state.mode === 'ranked' ? await tx.get('daily_storm_ledger', account.id, { forUpdate: true }) : undefined;
    const completed = completeDailyStorm(state, ledger ? { ...engineLedger(ledger), attemptedDay: row.day } : {});
    if (ledger) {
      await tx.update('daily_storm_ledger', account.id, {
        completed_day: completed.ledger.completedDay ?? null, streak: completed.ledger.streak ?? 0,
        longest_streak: completed.ledger.longestStreak ?? 0,
      });
    }
    patch.score = completed.score;
    patch.realized_appraisal = completed.realizedAppraisal;
    const medal = dailyStormMedal(completed.score, day.par ?? completed.par).medal;
    patch.medal = enumValues.medal.find(value => value === medal)!;
    const code = deps.ids.next();
    await tx.insert('share_replays', {
      code, account_id: account.id, kind: 'daily_storm', created_at: state.finishedAtMs, event_log: { day: state.day },
    });
    await tx.insert('challenge_records', {
      code, account_id: account.id, created_at: state.finishedAtMs, preview: { kind: 'ghost', archivedDay: state.day },
      committed_result: { score: completed.score, replayId: row.id },
    });
    patch.share_code = code;
    if (state.mode === 'ranked') await awardMysteryBulb(tx, deps, account.id, medal, state.finishedAtMs);
    await writeTelemetry(tx, deps.ids, 'app', {
      account_id: account.id, cohort_id: account.cohort_id, ts_ms: state.finishedAtMs,
      config_version: deps.config.configVersion, tx_id: row.id, balance_delta: [],
      event: 'daily_storm_completed', properties: { day: state.day, score: completed.score, medal },
    });
  }
  return tx.update('daily_storm_attempts', row.id, patch);
}

/** Silver and Gold guarantee a Half-Moon bulb; a Storm medal bulb carries an 80% Half-Moon / 20% Ghost gene. */
export const MYSTERY_BULB_ODDS = {
  Silver: 'Guaranteed Half-Moon', Gold: 'Guaranteed Half-Moon', Storm: '80% Half-Moon · 20% Ghost',
} as const;

export async function awardMysteryBulb(tx: Transaction, deps: AppDeps, accountId: string, medal: string, at: number) {
  const tier = medal === 'Silver' ? 'silver' : medal === 'Gold' ? 'gold' : medal === 'Storm' ? 'storm' : null;
  if (!tier) return null;
  const day = utcDay(at);
  const prior = await tx.find('seed_inventory', { account_id: accountId, source: mysteryBulbSource }, {
    gt: { acquired_at: day * dayMs - 1 }, limit: GENES.mysteryBulb.dailyCap,
  });
  if (prior.length >= GENES.mysteryBulb.dailyCap) return null;
  const { gene, gene_pattern } = mysteryBulbGene(deps, accountId, day, tier);
  const rarity = tier === 'silver' ? 'common' : 'rare';
  return tx.insert('seed_inventory', {
    id: deps.ids.next(), account_id: accountId, species_id: `sp_${rarity}_0${1 + (day % 3)}`, rarity, kind: 'flora',
    source: mysteryBulbSource, acquired_at: at, bound: true, no_fracture_drop: true, gene, gene_pattern,
  });
}

async function advanceRanked(tx: Transaction, deps: AppDeps, account: AccountsRow, now: number, beforeDay: number) {
  const attempts = await tx.find('daily_storm_attempts', {
    account_id: account.id, ranked: true, finished_at: null,
  }, { lte: { day: beforeDay - 1 }, orderBy: [['day', 'asc']], forUpdate: true });
  for (const row of attempts) {
    const day = await tx.get('daily_storm_days', row.day);
    if (!day) throw new Error('Missing Daily Storm day');
    const previous = engineState(row, day.seed);
    await saveAttempt(tx, deps, account, day, row, advanceDailyStorm(previous, now), previous);
  }
}

async function archiveReady(tx: Reader, day: number, now: number): Promise<boolean> {
  if (day >= utcDay(now)) return false;
  const [latest] = await tx.find('daily_storm_attempts', { day, ranked: true, finished_at: null }, {
    orderBy: [['revealed_at', 'desc']], limit: 1,
  });
  return !latest || now >= latest.revealed_at + runMs;
}

async function archivedDay(tx: Transaction, deps: AppDeps, day: number, now: number) {
  const row = await stormDay(tx, deps, day);
  // Serialize archive reads with ranked reveals that can remain in flight after midnight.
  if (now < (day + 1) * dayMs + runMs) await tx.get('daily_storm_days', day, { forUpdate: true });
  if (!(await archiveReady(tx, day, now))) {
    throw new HttpError(409, 'ARCHIVE_PENDING', 'Yesterday’s ranked runs are still finishing. Try again soon.');
  }
  return row;
}

async function entrantScores(tx: Reader, day: number, now: number): Promise<number[] | undefined> {
  if (!(await archiveReady(tx, day, now))) return undefined;
  const rows = await tx.find('daily_storm_attempts', { day, ranked: true });
  if (rows.some(attempt => attempt.score === null)) return undefined;
  return rows.flatMap(attempt => attempt.score === null ? [] : [attempt.score]);
}

async function attemptView(tx: Reader, deps: AppDeps, day: DailyStormDaysRow, row: DailyStormAttemptsRow,
  state: DailyStormAttempt, now: number) {
  const ledger = row.ranked ? await tx.get('daily_storm_ledger', row.account_id) : undefined;
  const par = day.par ?? dailyStormPar(state.forecast);
  const scores = row.ranked && row.score !== null ? await entrantScores(tx, row.day, now) : undefined;
  const calendar = await stormCalendarDay(tx, row.day);
  const shareUrl = row.share_code && calendar.dayNumber > 0 ? stormLink(calendar.dayNumber, row.share_code) : null;
  const share = shareUrl && row.share_code && row.score !== null
    ? dailyStormShare(calendar.dayNumber, row.share_code, state.storms, row.score, par, {
      ...(scores ? { leaderboard: { utcDay: row.day, nowMs: now, entrantScores: scores } } : {}),
    }) : null;
  const medal = row.score === null ? null : dailyStormMedal(row.score, par);
  const bulb = row.ranked && row.finished_at !== null && medal && medal.medal in MYSTERY_BULB_ODDS
    ? (await tx.find('seed_inventory', { account_id: row.account_id, source: mysteryBulbSource, acquired_at: row.finished_at }, { limit: 1 }))[0]
    : undefined;
  const result = row.score === null ? null : {
    score: row.score, par, ...medal!,
    mysteryBulb: bulb ? { seedId: bulb.id, odds: MYSTERY_BULB_ODDS[medal!.medal as keyof typeof MYSTERY_BULB_ODDS],
      redeemed: bulb.redeemed_at !== null } : null,
    realizedAppraisal: row.realized_appraisal,
    percentile: scores ? dailyStormPercentile(row.day, now, row.score, scores) : null,
    share: share ? share.slice(0, share.lastIndexOf(' ') + 1) + deps.config.publicBaseUrl + shareUrl : null,
    shareCode: row.share_code,
    shareUrl,
  };
  return {
    ...dailyStormClientView(state, now), ...calendar, attemptId: row.id, tray: dailyStormTray(),
    revealedAtMs: row.revealed_at, placementEndsAtMs: row.revealed_at + placementMs,
    submittedAtMs: row.submitted_at, finishedAtMs: row.finished_at, streak: ledger?.streak ?? 0,
    longestStreak: ledger?.longest_streak ?? 0, result,
  };
}

export function revealStorm(deps: AppDeps, accountId: string, mode: DailyStormAttempt['mode'], requestedDay?: number,
  deviceHash: string | null = null, ticket?: string) {
  return deps.store.transaction(async tx => {
    const account = (await lockAccounts(tx, [accountId])).get(accountId)!;
    assertAccountActive(account);
    requireHandle(account);
    const received = deps.clock.now();
    await requireStormUnlock(tx, deps, accountId, received, ticket);
    const dayIndex = requestedDay ?? (mode === 'ranked' ? utcDay(received) : dailyStormWebDemoDay(utcDay(received)));
    const ledger = await tx.get('daily_storm_ledger', accountId);
    const day = mode === 'practice' && dayIndex >= 0 && dayIndex < utcDay(received) ?
      await archivedDay(tx, deps, dayIndex, received) : undefined;
    const seed = day?.seed ?? (await tx.get('daily_storm_days', dayIndex))?.seed ?? seedForDay(deps, dayIndex);
    revealDailyStorm(mode, dayIndex, seed, received, engineLedger(ledger));
    const published = day ?? await stormDay(tx, deps, dayIndex);
    if (mode === 'ranked' && received >= (dayIndex + 1) * dayMs - runMs) {
      await tx.get('daily_storm_days', dayIndex, { forUpdate: true });
    }
    const now = deps.clock.now();
    const { attempt } = revealDailyStorm(mode, dayIndex, published.seed, now, engineLedger(ledger));
    if (mode === 'ranked') {
      await advanceRanked(tx, deps, account, now, dayIndex);
      if (ledger) await tx.update('daily_storm_ledger', accountId, { attempted_day: dayIndex });
      else await tx.insert('daily_storm_ledger', { account_id: accountId, attempted_day: dayIndex });
    }
    const row = await tx.insertIfAbsent('daily_storm_attempts', {
      id: deps.ids.next(), account_id: accountId, day: dayIndex, ranked: mode === 'ranked', revealed_at: now, updated_at: now,
      ranked_device_hash: mode === 'ranked' ? deviceHash : null,
      board: asJson(attempt.board), placement: asJson(attempt.placement), pending: {}, storms: [],
    });
    if (!row) throw new HttpError(409, 'ATTEMPT_UNAVAILABLE', 'You’ve already played today’s ranked storm on this account or device.');
    return attemptView(tx, deps, published, row, attempt, now);
  });
}

export type AttemptAction =
  | { kind: 'placement'; placements: readonly TrayPlacement[] }
  | { kind: 'decide'; cell: number; choice: StormDecision }
  | { kind: 'submit' }
  | { kind: 'read' };

export async function stormAttempt(deps: AppDeps, accountId: string, attemptId: string | undefined, action: AttemptAction) {
  const result = await deps.store.transaction(async tx => {
    const account = (await lockAccounts(tx, [accountId])).get(accountId)!;
    assertAccountActive(account);
    const now = deps.clock.now();
    const selected = attemptId ? await tx.get('daily_storm_attempts', attemptId) :
      (await tx.find('daily_storm_attempts', { account_id: accountId, ranked: true }, {
        orderBy: [['day', 'desc']], limit: 1, forUpdate: true,
      }))[0];
    if (!selected || selected.account_id !== accountId) throw new HttpError(404, 'ATTEMPT_NOT_FOUND', 'We couldn’t find that Daily Storm run.');
    const row = (await tx.get('daily_storm_attempts', selected.id, { forUpdate: true }))!;
    if (row.ranked) await advanceRanked(tx, deps, account, now, row.day);
    const day = await tx.get('daily_storm_days', row.day);
    if (!day) throw new Error('Missing Daily Storm day');
    const previous = engineState(row, day.seed);
    let state = advanceDailyStorm(previous, now);
    let failure: EngineError | undefined;
    try {
      switch (action.kind) {
        case 'placement': state = updateDailyStormPlacement(state, action.placements, now); break;
        case 'decide': state = decideDailyStorm(state, action.cell, action.choice, now); break;
        case 'submit': state = submitDailyStormPlacement(state, now); break;
        case 'read': break;
      }
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      failure = error;
    }
    const saved = await saveAttempt(tx, deps, account, day, row, state, previous);
    return failure ? { failure } : { view: await attemptView(tx, deps, day, saved, engineState(saved, day.seed), now) };
  });
  if (result.failure) throw result.failure;
  return result.view!;
}

export async function archivedGhost(tx: Transaction, deps: AppDeps, row: DailyStormAttemptsRow) {
  const day = await archivedDay(tx, deps, row.day, deps.clock.now());
  const state = engineState(row, day.seed);
  const decisions = state.storms.map(storm => storm.presented);
  const score = dailyStormDecisionScore(state.placement, state.forecast, decisions);
  return { ...await stormCalendarDay(tx, row.day), day: row.day, ranked: false, seed: day.seed,
    forecast: state.forecast, tray: dailyStormTray(), placement: state.placement, decisions,
    score, par: day.par ?? dailyStormPar(state.forecast) };
}

export async function yesterdayStorm(deps: AppDeps) {
  return deps.store.transaction(async tx => {
    const now = deps.clock.now();
    const today = utcDay(now);
    const archived = dailyStormWebDemoDay(today);
    const row = await archivedDay(tx, deps, archived, now);
    const ticket = entryTicket(deps, today);
    const calendar = await stormCalendarDay(tx, archived);
    return { ...dailyStormWebDemo(today, () => row.seed), ranked: false,
      ...calendar,
      tray: dailyStormTray(), entryTicket: ticket, handoff: 'bloomshock://daily-storm?entryTicket=' + ticket };
  });
}

export async function shareStorm(deps: AppDeps, accountId: string, attemptId: string) {
  const view = await stormAttempt(deps, accountId, attemptId, { kind: 'read' });
  const result = view.result;
  if (!result?.share || !result.shareCode) throw new HttpError(409, 'ATTEMPT_IN_PROGRESS', 'Finish this Daily Storm to share it.');
  await deps.store.transaction(async tx => {
    const account = (await lockAccounts(tx, [accountId])).get(accountId)!;
    const now = deps.clock.now();
    await withIdempotency(tx, { accountId, scope: 'daily-storm.share', key: attemptId, body: {}, nowMs: now }, async () => {
      await writeTelemetry(tx, deps.ids, 'app', { event: 'daily_storm_shared', account_id: account.id,
        cohort_id: account.cohort_id, ts_ms: now, config_version: deps.config.configVersion, tx_id: deps.ids.next(),
        balance_delta: [], properties: { day: view.day, share_code: result.shareCode! } });
      return { status: 200, body: {} };
    });
  });
  return { share: result.share, shareCode: result.shareCode, shareUrl: result.shareUrl, dayNumber: view.dayNumber, utcDay: view.utcDay };
}

export async function stormLeaderboard(deps: AppDeps, viewerId?: string, requestedDay?: number) {
  const now = deps.clock.now();
  const day = requestedDay ?? dailyStormWebDemoDay(utcDay(now));
  if (day > utcDay(now)) throw new HttpError(404, 'STORM_DAY_NOT_FOUND', 'That storm hasn’t hit yet.');
  return deps.store.read(async tx => {
    const calendar = await stormCalendarDay(tx, day);
    const scores = await entrantScores(tx, day, now);
    if (!scores) return { day, ...calendar, closed: false, entrants: null, entries: [] };
    const published = await tx.get('daily_storm_days', day);
    const par = published?.par ?? dailyStormPar(dailyStormForecast(published?.seed ?? seedForDay(deps, day)));
    const rows = await tx.find('daily_storm_attempts', { day, ranked: true }, { orderBy: [['score', 'desc']] });
    const entries = [];
    for (const row of rows) {
      if (row.score === null) continue;
      const handle = await publicHandle(tx, row.account_id, viewerId);
      if (handle) entries.push({ handle, score: row.score, ...dailyStormMedal(row.score, par),
        percentile: dailyStormPercentile(day, now, row.score, scores) });
      if (entries.length === 100) break;
    }
    return { day, ...calendar, closed: true, entrants: scores.length, entries };
  });
}

async function sweepDailyStorm(deps: AppDeps): Promise<void> {
  const now = deps.clock.now();
  const due = await deps.store.read(tx => tx.find('daily_storm_attempts', { finished_at: null }, {
    lte: { revealed_at: now - placementMs }, orderBy: [['revealed_at', 'asc']],
  }));
  for (const candidate of due) {
    await deps.store.transaction(async tx => {
      const account = (await lockAccounts(tx, [candidate.account_id])).get(candidate.account_id)!;
      const row = await tx.get('daily_storm_attempts', candidate.id, { forUpdate: true });
      if (!row || row.finished_at !== null || row.updated_at > now) return;
      if (row.ranked) await advanceRanked(tx, deps, account, now, row.day);
      const day = await tx.get('daily_storm_days', row.day);
      if (!day) throw new Error('Missing Daily Storm day');
      const previous = engineState(row, day.seed);
      const next = advanceDailyStorm(previous, now);
      if (previous.submittedAtMs !== next.submittedAtMs || previous.storms !== next.storms ||
        previous.finishedAtMs !== next.finishedAtMs) {
        await saveAttempt(tx, deps, account, day, row, next, previous);
      }
    });
  }
  await deps.store.transaction(async tx => {
    const closedDays = await tx.find('daily_storm_days', { closed_at: null }, { lte: { day: utcDay(now) - 1 }, limit: 100 });
    for (const day of closedDays) {
      await tx.get('daily_storm_days', day.day, { forUpdate: true });
      const [pending] = await tx.find('daily_storm_attempts', { day: day.day, ranked: true, finished_at: null }, { limit: 1 });
      if (!pending) await tx.update('daily_storm_days', day.day, { closed_at: (day.day + 1) * dayMs });
    }
  });
}

export const dailyStormJobs: readonly PeriodicJob[] = [
  { name: 'daily-storm', intervalMs: 5_000, run: sweepDailyStorm },
];
