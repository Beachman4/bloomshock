import { createHash } from 'node:crypto';
import { Queue as BullQueue, Worker as BullWorker } from 'bullmq';
import { Redis } from 'ioredis';
import type { Notifier, Queue } from './runtime.js';
import type { Json } from './store/index.js';

const pushQueueName = 'bloomshock-push';
const jobsQueueName = 'bloomshock-jobs';

function redisWorker(url: string, queue: string, handler: (topic: string, payload: Json, outboxId: string) => Promise<void>,
  onError: (error: Error) => void, onFailed: (error: Error) => void) {
  const connection = new Redis(url, { maxRetriesPerRequest: null });
  connection.on('error', onError);
  const worker = new BullWorker<{ payload: Json; outboxId: string }>(queue,
    async job => handler(job.name, job.data.payload, job.data.outboxId), { connection });
  worker.on('error', onError);
  worker.on('failed', (_job, error) => onFailed(error));
  return { async close() {
    try { await worker.close(connection.status !== 'ready'); } finally { connection.disconnect(); }
  } };
}

export function redisPushWorker(url: string, handler: (topic: string, payload: Json, outboxId: string) => Promise<void>,
  onError: (error: Error) => void, onFailed = onError) {
  return redisWorker(url, pushQueueName, handler, onError, onFailed);
}

export function redisAlertWorker(url: string, log: { error(data: object, message: string): void }, onError: (error: Error) => void) {
  return redisWorker(url, jobsQueueName, async (topic, payload, outboxId) => {
    if (topic.startsWith('moderation.sla.') || topic.startsWith('revenuecat.') || topic.startsWith('account-deletion.')) {
      log.error({ topic, outboxId, payload }, 'Operator alert');
    }
  }, onError, error => log.error({ errorName: error.name }, 'Operator alert job failed'));
}

export function redisAdapters(url: string, onError: (error: Error) => void): { queue: Queue; notifier: Notifier; connection: Redis } {
  const connection = new Redis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false,
    connectTimeout: 5_000, commandTimeout: 5_000 });
  connection.on('error', onError);
  const broker = new BullQueue(jobsQueueName, { connection });
  const pushes = new BullQueue(pushQueueName, { connection });
  broker.on('error', onError);
  pushes.on('error', onError);
  function checkReady() {
    if (connection.status !== 'ready') throw new Error('Redis is unavailable');
  }
  return {
    connection,
    queue: {
      async enqueue(topic, payload, jobId) {
        checkReady();
        const key = createHash('sha256').update(jobId).digest('hex');
        const destination = topic.startsWith('push.') ? pushes : broker;
        await destination.add(topic, { payload, outboxId: jobId }, { jobId: key, attempts: 3,
          backoff: { type: 'exponential', delay: 1_000 } });
      },
      async close() { await Promise.all([broker.close(), pushes.close()]); },
    },
    notifier: {
      async publish(accountId, eventId) {
        checkReady();
        await connection.publish('bloomshock:events', JSON.stringify({ accountId, eventId }));
      },
      async close() { connection.disconnect(); },
    },
  };
}
