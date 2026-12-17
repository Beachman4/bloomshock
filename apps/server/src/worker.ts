import type { PeriodicJob } from './jobs.js';
import type { AppDeps } from './runtime.js';
import { shopJobs } from './services/shop.js';
import { weatherJobs } from './services/weather.js';
import { raidJobs } from './services/raid.js';
import { auctionJobs } from './services/auction.js';
import { guildJobs } from './services/guild.js';
import { dailyStormJobs } from './services/daily-storm.js';
import { webhooksJobs } from './services/webhooks.js';
import { moderationJobs } from './services/moderation.js';
import { pushJobs } from './services/push.js';
import { replayExportJobs } from './services/replay-exports.js';
import { adRewardJobs } from './services/ads.js';
import { pruneEvents } from './services/events.js';
import { seasonJobs } from './services/seasons.js';
import { purgeDeletedAccounts } from './services/account-deletion.js';

const leaseMs = 30_000;
const batchSize = 100;

export async function dispatchJobOutbox(deps: AppDeps): Promise<void> {
  const now = deps.clock.now();
  const dispatch = await deps.store.transaction(async tx => {
    const rows = await tx.find('job_outbox', { dispatched_at: null }, {
      lte: { available_at: now }, orderBy: [['available_at', 'asc']], limit: batchSize, forUpdate: true,
    });
    const claim_token = deps.ids.next();
    return Promise.all(rows.map(row => tx.update('job_outbox', row.id, {
      claim_token, claimed_until: now + leaseMs, available_at: now + leaseMs, attempts: row.attempts + 1,
    })));
  });
  let failure: unknown;
  for (const job of dispatch) {
    let succeeded = false;
    try {
      await deps.queue.enqueue(job.topic, job.payload, job.id);
      succeeded = true;
    } catch (error) {
      failure ??= error;
    }
    await deps.store.transaction(async tx => {
      const live = await tx.get('job_outbox', job.id, { forUpdate: true });
      if (!live || live.claim_token !== job.claim_token || live.dispatched_at !== null) return;
      const updatedAt = deps.clock.now();
      if (succeeded) {
        await tx.update('job_outbox', job.id, { dispatched_at: updatedAt, claimed_until: null, claim_token: null });
      } else {
        const backoffMs = Math.min(60_000, 1_000 * 2 ** Math.min(6, live.attempts - 1));
        await tx.update('job_outbox', job.id, { available_at: updatedAt + backoffMs, claimed_until: null, claim_token: null });
      }
    });
  }
  if (failure !== undefined) throw failure;
}

export async function notifyEventOutbox(deps: AppDeps): Promise<void> {
  const rows = await deps.store.read(reader => reader.find('event_outbox', { notified_at: null }, { limit: batchSize }));
  for (const row of rows) {
    await deps.notifier.publish(row.account_id, row.id);
    await deps.store.transaction(async tx => {
      const current = await tx.get('event_outbox', row.id, { forUpdate: true });
      if (current?.notified_at === null) await tx.update('event_outbox', row.id, { notified_at: deps.clock.now() });
    });
  }
}

export const periodicJobs: readonly PeriodicJob[] = [
  { name: 'job-outbox', intervalMs: 1_000, run: dispatchJobOutbox },
  { name: 'event-outbox', intervalMs: 1_000, run: notifyEventOutbox },
  { name: 'event-retention', intervalMs: 5_000, run: pruneEvents },
  { name: 'account-deletion-purge', intervalMs: 60_000, run: purgeDeletedAccounts },
  ...shopJobs, ...weatherJobs, ...raidJobs, ...auctionJobs,
  ...guildJobs, ...dailyStormJobs, ...webhooksJobs, ...moderationJobs, ...pushJobs, ...adRewardJobs, ...replayExportJobs, ...seasonJobs,
];

export function startWorker(deps: AppDeps, onError: (name: string, error: unknown) => void,
  registry: readonly PeriodicJob[] = periodicJobs): { close(): Promise<void> } {
  const jobs = registry.map(job => {
    let running: Promise<void> | undefined;
    const tick = () => {
      running ??= Promise.resolve().then(() => job.run(deps))
        .catch(error => onError(job.name, error)).finally(() => { running = undefined; });
    };
    const interval = setInterval(tick, job.intervalMs);
    interval.unref();
    return { stop: () => clearInterval(interval), drain: () => running };
  });
  return {
    async close() {
      for (const job of jobs) job.stop();
      await Promise.all(jobs.map(job => job.drain()));
    },
  };
}
