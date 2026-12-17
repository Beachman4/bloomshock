import { createHmac } from 'node:crypto';
import type { AppDeps } from '../runtime.js';
import type { Transaction } from '../store/index.js';

const minute = 60_000;
const retention = 24 * 60 * minute;
const backgroundLimit = 1_024;
const maxRecent = 16_384;
const workers = 4;

export interface NetworkEvidence {
  readonly ipHash: string;
  readonly asn: number | null;
}

function normalizedIp(ip: string) {
  return ip.replace(/^::ffff:(?=\d+\.)/i, '').toLowerCase();
}

function hashIp(deps: AppDeps, ip: string) {
  return createHmac('sha256', deps.config.serverSecret).update('sos-ip\0').update(ip).digest('base64url');
}

async function resolveAsn(deps: AppDeps, ip: string) {
  const asn = await deps.asnResolver.resolve(ip);
  return asn && Number.isSafeInteger(asn) && asn > 0 ? asn : null;
}

export async function networkEvidence(deps: AppDeps, ip: string): Promise<NetworkEvidence> {
  const normalized = normalizedIp(ip);
  return { ipHash: hashIp(deps, normalized), asn: await resolveAsn(deps, normalized) };
}

export async function observeNetwork(tx: Transaction, deps: AppDeps, accountId: string, network: NetworkEvidence,
  now = deps.clock.now()) {
  const recent = await tx.find('account_network_observations', {
    account_id: accountId, ip_hash: network.ipHash, asn: network.asn,
  }, { gt: { observed_at: now - minute }, limit: 1 });
  if (!recent.length) await tx.insert('account_network_observations', {
    id: deps.ids.next(), account_id: accountId, ip_hash: network.ipHash, asn: network.asn, observed_at: now,
  });
}

export function networkRecorder(deps: AppDeps) {
  const queue: (() => Promise<void>)[] = [];
  const recent = new Map<string, number>();
  const pending = new Map<string, Set<Promise<void>>>();
  let outstanding = 0;
  let running = 0;

  function pump() {
    while (running < workers && queue.length) {
      running++;
      void queue.shift()!().finally(() => {
        running--;
        outstanding--;
        pump();
      });
    }
  }

  function record(accountId: string, remoteIp: string): Promise<void> | undefined {
    const ip = normalizedIp(remoteIp);
    const ipHash = hashIp(deps, ip);
    const key = JSON.stringify([accountId, ipHash]);
    const at = deps.clock.now();
    if (at < (recent.get(key) ?? -Infinity) + minute) return undefined;
    const backpressure = outstanding >= backgroundLimit;
    recent.delete(key);
    recent.set(key, at);
    if (recent.size > maxRecent) recent.delete(recent.keys().next().value!);
    let finish!: () => void;
    const completion = new Promise<void>(done => { finish = done; });
    const account = pending.get(accountId) ?? new Set<Promise<void>>();
    account.add(completion);
    pending.set(accountId, account);
    outstanding++;
    queue.push(async () => {
      try {
        const asn = await resolveAsn(deps, ip);
        await deps.store.transaction(tx => observeNetwork(tx, deps, accountId, { ipHash, asn }, at));
      } catch {
        if (recent.get(key) === at) recent.delete(key);
      } finally {
        account.delete(completion);
        if (!account.size) pending.delete(accountId);
        finish();
      }
    });
    pump();
    return backpressure ? completion : undefined;
  }

  return { record, wait: (accountId: string) => Promise.all(pending.get(accountId) ?? []),
    close: () => Promise.all([...pending.values()].flatMap(account => [...account])) };
}

const recorders = new WeakMap<AppDeps, ReturnType<typeof networkRecorder>>();

export function sosNetworkRecorder(deps: AppDeps) {
  let recorder = recorders.get(deps);
  if (!recorder) {
    recorder = networkRecorder(deps);
    recorders.set(deps, recorder);
  }
  return recorder;
}

export async function pruneSosNetworks(deps: AppDeps) {
  const cutoff = deps.clock.now() - retention;
  await deps.store.transaction(async tx => {
    const rows = await tx.find('account_network_observations', {}, {
      lte: { observed_at: cutoff }, orderBy: [['observed_at', 'asc']], limit: 1_000,
    });
    for (const row of rows) await tx.delete('account_network_observations', row.id);
  });
}
