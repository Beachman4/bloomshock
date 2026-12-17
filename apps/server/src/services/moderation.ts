import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { utcDay } from '@bloomshock/engine';
import { assertAccountActive } from '../auth.js';
import { HttpError } from '../errors.js';
import { appendJob } from '../events.js';
import type { PeriodicJob } from '../jobs.js';
import { containsProfanity } from '../moderation/filter.js';
import type { AppDeps } from '../runtime.js';
import type { Reader } from '../store/index.js';
import { lockAccounts } from './wallet.js';

export const moderationContact = 'moderation@bloomshock.app';

const slaMs = 86_400_000;
const warningMs = 3_600_000;
const repeatOffenseCount = 2;

export function matchesSecret(provided: string | undefined, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  const matches = timingSafeEqual(digest(provided ?? ''), digest(expected));
  return matches && expected.length > 0;
}

export async function isBlocked(tx: Reader, a: string, b: string): Promise<boolean> {
  return !!(await tx.get('blocks', { account_id: a, blocked_id: b })) ||
    !!(await tx.get('blocks', { account_id: b, blocked_id: a }));
}

export async function publicHandle(tx: Reader, accountId: string, viewerId?: string): Promise<string | null> {
  const account = await tx.get('accounts', accountId);
  if (!account?.handle || containsProfanity(account.handle) || account.ejected_at !== null || account.privacy_enabled ||
    (viewerId && await isBlocked(tx, accountId, viewerId))) return null;
  return account.handle;
}

export interface ReportInput {
  targetType: 'handle' | 'replay' | 'wanted_poster' | 'discovery_name' | 'world_record';
  targetId: string;
  targetAccountId?: string;
  reason: string;
}

export function report(deps: AppDeps, input: ReportInput, reporterId: string | null, ip: string) {
  return deps.store.transaction(async tx => {
    const now = deps.clock.now();
    let owner: string | undefined;
    if (input.targetType === 'replay') {
      const replay = await tx.get('share_replays', input.targetId);
      if (replay && (replay.expires_at === null || replay.expires_at > now)) owner = replay.account_id;
    } else if (input.targetType === 'handle') {
      owner = (await tx.accountByHandle(input.targetId))?.id;
    } else if (input.targetType === 'wanted_poster') {
      const poster = await tx.get('wanted_posters', input.targetId);
      if (poster && poster.expires_at > now) owner = poster.oathbreaker_id;
    } else {
      const trophy = await tx.get('trophies', input.targetId);
      if (trophy && trophy.retired_at === null &&
        (input.targetType === 'world_record' ? trophy.ladder_eligible : trophy.discovery_name !== null)) owner = trophy.account_id;
    }
    if (owner && reporterId === null && !await publicHandle(tx, owner)) owner = undefined;
    if (!owner || (input.targetAccountId && input.targetAccountId !== owner) || owner === reporterId) {
      throw new HttpError(404, 'REPORT_TARGET_UNAVAILABLE', 'The report target is unavailable.');
    }
    const accounts = await lockAccounts(tx, reporterId ? [owner, reporterId] : [owner]);
    if (reporterId) assertAccountActive(accounts.get(reporterId)!);
    const reporter = reporterId === null ? ['web', ip, utcDay(now)] : ['app', reporterId];
    const id = createHmac('sha256', deps.config.serverSecret)
      .update(JSON.stringify([reporter, owner, input.targetType, input.targetType === 'handle' ? owner : input.targetId]))
      .digest('base64url');
    const row = await tx.insertIfAbsent('reports', {
      id, reporter_id: reporterId, target_account_id: owner, target_type: input.targetType, target_id: input.targetId,
      reason: input.reason, created_at: now, due_at: now + slaMs,
    }) ?? await tx.get('reports', id);
    if (!row) throw new Error('Missing moderation report');
    return { reportId: row.id, dueAtMs: row.due_at, status: row.status };
  });
}

export type BlockTarget = { targetAccountId?: string; targetHandle?: string; replayCode?: string };

export function setBlock(deps: AppDeps, accountId: string, target: BlockTarget, blocked: boolean) {
  return deps.store.transaction(async tx => {
    const replay = target.replayCode ? await tx.get('share_replays', target.replayCode) : undefined;
    const matched = target.targetHandle ? await tx.accountByHandle(target.targetHandle) : undefined;
    const targetId = target.targetAccountId ?? replay?.account_id ?? matched?.id;
    if (!targetId) throw new HttpError(404, 'BLOCK_TARGET_UNAVAILABLE', 'The block target is unavailable.');
    if (accountId === targetId) throw new HttpError(422, 'INVALID_BLOCK', 'Choose another account.');
    const accounts = await lockAccounts(tx, [accountId, targetId]);
    assertAccountActive(accounts.get(accountId)!);
    const key = { account_id: accountId, blocked_id: targetId };
    if (blocked) await tx.insertIfAbsent('blocks', { ...key, created_at: deps.clock.now() });
    else await tx.delete('blocks', key);
    return { blocked };
  });
}

export function setPrivacy(deps: AppDeps, accountId: string, enabled: boolean) {
  return deps.store.transaction(async tx => {
    const accounts = await lockAccounts(tx, [accountId]);
    assertAccountActive(accounts.get(accountId)!);
    await tx.update('accounts', accountId, { privacy_enabled: enabled });
    return { privacyEnabled: enabled };
  });
}

export function resolveReport(deps: AppDeps, reportId: string, decision: 'uphold' | 'dismiss', resolution: string) {
  return deps.store.transaction(async tx => {
    const prior = await tx.get('reports', reportId);
    if (!prior) throw new HttpError(404, 'REPORT_NOT_FOUND', 'The report was not found.');
    const accountId = prior.target_account_id;
    const accounts = await lockAccounts(tx, [accountId]);
    const current = await tx.get('reports', reportId, { forUpdate: true });
    if (!current) throw new Error('Missing moderation report');
    const status = decision === 'uphold' ? 'resolved' : 'dismissed';
    if (current.status !== 'open' && (current.status !== status || current.resolution !== resolution)) {
      throw new HttpError(409, 'REPORT_ALREADY_RESOLVED', 'The report already has a decision.');
    }
    const now = deps.clock.now();
    if (current.status === 'open') await tx.update('reports', reportId, { status, resolved_at: now, resolution });
    const offenses = status === 'resolved' ? await tx.find('reports', {
      target_account_id: accountId, status,
    }) : [];
    const distinctTargets = new Set(offenses.map(item => JSON.stringify([item.target_type, item.target_id.toLowerCase()])));
    let ejected = accounts.get(accountId)!.ejected_at !== null;
    if (!ejected && distinctTargets.size >= repeatOffenseCount) {
      await tx.update('accounts', accountId, { ejected_at: now, row_id: null, guild_id: null });
      for (const row of await tx.find('row_members', { account_id: accountId, left_at: null })) {
        await tx.update('row_members', { row_id: row.row_id, account_id: accountId, joined_at: row.joined_at }, { left_at: now });
      }
      for (const row of await tx.find('guild_members', { account_id: accountId, left_at: null })) {
        await tx.update('guild_members', { guild_id: row.guild_id, account_id: accountId, joined_at: row.joined_at }, { left_at: now });
      }
      ejected = true;
    }
    return { reportId, status, ejected };
  });
}

export function listOpenReports(deps: AppDeps, limit: number, offset: number) {
  return deps.store.read(async tx => ({
    reports: (await tx.find('reports', { status: 'open' }, { orderBy: [['due_at', 'asc']], limit, offset }))
      .map(row => ({
        reportId: row.id, targetAccountId: row.target_account_id, targetType: row.target_type,
        targetId: row.target_id, reason: row.reason, createdAtMs: row.created_at, dueAtMs: row.due_at,
      })),
  }));
}

export async function sweepModeration(deps: AppDeps): Promise<void> {
  await deps.store.transaction(async tx => {
    const now = deps.clock.now();
    const reports = await tx.find('reports', { status: 'open' }, { lte: { due_at: now + warningMs } });
    for (const report of reports) {
      if ((await tx.get('reports', report.id, { forUpdate: true }))?.status !== 'open') continue;
      const stages = now < report.due_at ? ['warning'] : ['warning', 'breached'];
      for (const stage of stages) {
        await appendJob(tx, deps, { topic: 'moderation.sla.' + stage, dedupeKey: 'report:' + report.id + ':' + stage,
          payload: { reportId: report.id, dueAtMs: report.due_at } });
      }
    }
  });
}

export const moderationJobs: readonly PeriodicJob[] = [
  { name: 'moderation-sla', intervalMs: 60_000, run: sweepModeration },
];
