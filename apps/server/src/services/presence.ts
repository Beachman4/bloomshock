import type { AccountsRow, PresenceIntervalsRow, Reader, Transaction } from '../store/index.js';

export const presenceLeaseMs = 90_000;

export async function renewPresence(tx: Transaction, accountId: string, now: number, loadedAccount?: AccountsRow): Promise<void> {
  const account = loadedAccount ?? await tx.get('accounts', accountId);
  if (!account) throw new Error('Cannot renew presence for an unknown account.');
  const [latest] = await tx.find('presence_intervals', { account_id: accountId }, {
    orderBy: [['starts_at', 'desc']], limit: 1,
  });
  const quiet = {
    quiet_start_minute: account.quiet_start_minute, quiet_duration_minutes: account.quiet_duration_minutes,
    utc_offset_minutes: account.quiet_offset_minutes,
  };
  const scheduleUnchanged = latest && latest.quiet_start_minute === quiet.quiet_start_minute &&
    latest.quiet_duration_minutes === quiet.quiet_duration_minutes && latest.utc_offset_minutes === quiet.utc_offset_minutes;
  if (latest && (latest.starts_at === now || (latest.expires_at >= now && scheduleUnchanged))) {
    await tx.update('presence_intervals', { account_id: accountId, starts_at: latest.starts_at }, {
      expires_at: Math.max(latest.expires_at, now + presenceLeaseMs), ...quiet,
    });
  } else {
    await tx.insert('presence_intervals', { account_id: accountId, starts_at: now, expires_at: now + presenceLeaseMs, ...quiet });
  }
  await tx.update('accounts', accountId, { last_foreground_at: now });
}

export function presenceSince(tx: Reader, accountId: string, fromMs: number) {
  return tx.find('presence_intervals', { account_id: accountId }, { gt: { expires_at: fromMs } });
}

export function wasOnline(account: AccountsRow, intervals: readonly PresenceIntervalsRow[], atMs: number): boolean {
  return leaseAt(intervals, atMs) !== undefined ||
    (account.last_foreground_at !== null && account.last_foreground_at <= atMs && atMs < account.last_foreground_at + presenceLeaseMs);
}

export function leaseAt(intervals: readonly PresenceIntervalsRow[], atMs: number): PresenceIntervalsRow | undefined {
  return intervals.find(interval => interval.starts_at <= atMs && atMs < interval.expires_at);
}
