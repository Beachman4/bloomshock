import { OFFER_GOVERNANCE, WEATHER, utcDay } from '@bloomshock/engine';
import type { AdEventName, AdPlacement, BalanceDelta, InAppEnvelope } from '@bloomshock/telemetry';
import { assertAccountActive } from '../auth.js';
import { adUnitId } from '../config.js';
import { HttpError } from '../errors.js';
import { deferEvent } from '../deferred-events.js';
import { provisional } from '../game-config.js';
import { withIdempotency } from '../idempotency.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { AccountsRow, AdReward, AdRewardAttemptsRow, AdRewardOutcome, AdSsvReceipt, PlantsRow,
  Reader, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { restockPeek } from './shop.js';
import { applyPostings, suncoinGrant } from './wallet.js';

const ads = provisional.rewardedAds;
const rules = OFFER_GOVERNANCE.rewardedAds;
const placementCaps = {
  harvest_bonus: rules.harvest, incubator_boost: rules.incubator,
  contract_fragment: rules.contractFragment, post_raid_shield: rules.postRaidShield,
  restock_peek: rules.restockPeek, shatter_seed: rules.shatterSeed,
} satisfies Record<AdPlacement, number>;
const dayMs = 86_400_000;
const source = 'rewarded-ad';
const compensationType = 'ad_reward_compensated';
const compensationMessage = 'Your ad reward got stuck. It’s in your account now!';

type StartRequest = { placement: AdPlacement; plantId?: string };
type Attempt = AdRewardAttemptsRow;

function notification(attempt: Attempt) {
  return { type: compensationType, attemptId: attempt.attempt_id, placement: attempt.placement, message: compensationMessage };
}

function attemptView(attempt: Attempt) {
  return { attempt_id: attempt.attempt_id, placement: attempt.placement, status: attempt.status,
    reward_payload: attempt.reward_payload, granted_at: attempt.granted_at };
}

function missingAttempt(): never {
  throw new HttpError(404, 'AD_REWARD_ATTEMPT_NOT_FOUND', 'We couldn’t find that ad reward.');
}

function growingPlant(plant: PlantsRow | undefined, userId: string, now: number): plant is PlantsRow {
  return plant !== undefined && plant.account_id === userId && plant.state === 'GROWING' && plant.ready_at > now &&
    (plant.kind === 'flora' || plant.kind === 'titan');
}

function ordinaryHarvest(plant: PlantsRow | undefined, userId: string): plant is PlantsRow {
  return plant?.account_id === userId && plant.provenance === 'ordinary' && plant.state === 'HARVEST' &&
    (plant.kind === 'flora' || plant.kind === 'titan') && plant.strikes.length < WEATHER.maxStrikes;
}

function realShatter(plant: PlantsRow | undefined, userId: string): plant is PlantsRow {
  return plant?.account_id === userId && plant.provenance === 'ordinary' && plant.state === 'SHATTER' &&
    plant.terminal_at !== null && !plant.exhibition_only && !plant.glass_shell &&
    (plant.kind === 'flora' || plant.kind === 'titan') && ['common', 'rare', 'epic'].includes(plant.rarity);
}

function boundPlant(attempt: Attempt) {
  const reward = attempt.reward_payload.intended;
  return reward.kind === 'suncoins' || reward.kind === 'shatter_seed' ? reward.plant_id : undefined;
}

async function heldPlants(tx: Reader, userId: string, now: number, placement: AdPlacement, except?: string) {
  const attempts = await tx.find('ad_reward_attempts', { user_id: userId, placement });
  return new Set(attempts.filter(attempt => attempt.attempt_id !== except &&
    attempt.status !== 'expired' && !stale(attempt, now)).map(boundPlant));
}

async function validPlantGrant(tx: Reader, attempt: Attempt, now: number) {
  if (attempt.placement !== 'harvest_bonus' && attempt.placement !== 'shatter_seed') return true;
  const eligible = attempt.placement === 'harvest_bonus' ? ordinaryHarvest : realShatter;
  const id = boundPlant(attempt);
  return id !== undefined && eligible(await tx.get('plants', id), attempt.user_id) &&
    !(await heldPlants(tx, attempt.user_id, now, attempt.placement, attempt.attempt_id)).has(id);
}

async function intendedReward(tx: Transaction, userId: string, input: StartRequest, now: number): Promise<AdReward> {
  switch (input.placement) {
    case 'restock_peek':
      return { kind: 'restock_peek' };
    case 'shatter_seed': {
      const held = await heldPlants(tx, userId, now, input.placement);
      const plants = await tx.find('plants', { account_id: userId, state: 'SHATTER',
        ...(input.plantId === undefined ? {} : { id: input.plantId }),
      }, { gt: { terminal_at: now - ads.harvestStartWindowMs - 1 }, lte: { terminal_at: now },
        orderBy: [['terminal_at', 'desc'], ['id', 'asc']] });
      const plant = plants.find(row => realShatter(row, userId) && !held.has(row.id));
      if (!plant) throw new HttpError(409, 'AD_SHATTER_UNAVAILABLE', 'No eligible shattered plant.');
      return { kind: 'shatter_seed', plant_id: plant.id };
    }
    case 'harvest_bonus': {
      const held = await heldPlants(tx, userId, now, input.placement);
      const plants = await tx.find('plants', { account_id: userId, state: 'HARVEST',
        ...(input.plantId === undefined ? {} : { id: input.plantId }),
      }, { gt: { terminal_at: now - ads.harvestStartWindowMs - 1 }, lte: { terminal_at: now },
        orderBy: [['terminal_at', 'desc'], ['id', 'asc']] });
      const plant = plants.find(row => ordinaryHarvest(row, userId) && !held.has(row.id));
      if (!plant) throw new HttpError(409, 'AD_HARVEST_UNAVAILABLE', 'Harvest a plant first, then watch the ad.');
      return { kind: 'suncoins', amount: ads.harvestSuncoins, plant_id: plant.id };
    }
    case 'incubator_boost': {
      const plant = input.plantId ? await tx.get('plants', input.plantId) : undefined;
      if (!growingPlant(plant, userId, now)) {
        throw new HttpError(409, 'AD_INCUBATOR_UNAVAILABLE', 'Choose one of your growing plants.');
      }
      return { kind: 'growth_boost', plant_id: plant.id, reduction_ms: ads.incubatorMs };
    }
    case 'contract_fragment':
      return { kind: 'item', item_id: ads.contractFragment, quantity: 1 };
    case 'post_raid_shield': {
      const raids = await tx.find('raids', { defender_id: userId, state: 'RESOLVED' }, {
        gt: { resolved_at: now - ads.shieldWindowMs }, lte: { resolved_at: now }, limit: 1,
      });
      if (raids.length === 0) throw new HttpError(409, 'AD_SHIELD_UNAVAILABLE', 'You can claim this shield after you’ve been raided.');
      return { kind: 'raid_shield', extension_ms: ads.shieldExtensionMs };
    }
  }
}

function envelope(deps: AppDeps, account: AccountsRow, txId: string, now: number): InAppEnvelope {
  return { account_id: account.id, cohort_id: account.cohort_id, ts_ms: now, config_version: deps.config.configVersion,
    tx_id: txId, balance_delta: [] };
}

function emit(tx: Transaction, deps: AppDeps, base: InAppEnvelope, event: AdEventName, attempt: Attempt) {
  return writeTelemetry(tx, deps.ids, 'app', {
    ...base, event, properties: { attempt_id: attempt.attempt_id, placement: attempt.placement, status: attempt.status,
      ...(attempt.ssv_transaction_id === null ? {} : { ssv_transaction_id: attempt.ssv_transaction_id }) },
  });
}

function stale(attempt: Attempt, now: number): boolean {
  if (attempt.ssv_verified_at !== null) return false;
  if (attempt.status === 'started') return attempt.created_at <= now - ads.startedExpiryMs;
  return attempt.status === 'client_completed' && attempt.client_completed_at !== null &&
    attempt.client_completed_at <= now - ads.completedExpiryMs;
}

async function expireIfStale(tx: Transaction, attempt: Attempt, now: number) {
  return stale(attempt, now) ? tx.update('ad_reward_attempts', attempt.attempt_id, { status: 'expired' }) : attempt;
}

// The account lock covers both expiry and counting, including when an old receipt reopens a slot.
async function remainingCaps(tx: Transaction, userId: string, placement: AdPlacement, createdAt: number, now: number) {
  const dayStart = utcDay(createdAt) * dayMs;
  const attempts = await tx.find('ad_reward_attempts', { user_id: userId }, {
    gt: { created_at: dayStart - 1 }, lte: { created_at: dayStart + dayMs - 1 },
  });
  let global = rules.perDay;
  let forPlacement = placementCaps[placement];
  for (const row of attempts) {
    const active = await expireIfStale(tx, row, now);
    if (active.status === 'expired') continue;
    global--;
    if (active.placement === placement) forPlacement--;
  }
  return { global, placement: forPlacement };
}

export function startAd(deps: AppDeps, userId: string, input: StartRequest, key?: string) {
  return deps.store.transaction(async tx => {
    const account = await tx.get('accounts', userId, { forUpdate: true });
    if (!account) throw new StoreError('missing');
    assertAccountActive(account);
    const now = deps.clock.now();
    const run = async () => {
      const caps = await remainingCaps(tx, userId, input.placement, now, now);
      if (caps.global <= 0 || caps.placement <= 0) {
        throw new HttpError(429, 'AD_REWARD_CAP_REACHED', 'No more ad rewards today. Come back tomorrow.');
      }
      const intended = await intendedReward(tx, userId, input, now);
      const attempt = await tx.insert('ad_reward_attempts', { attempt_id: deps.ids.next(), user_id: userId,
        placement: input.placement, reward_payload: { intended, actual: null }, created_at: now });
      await emit(tx, deps, envelope(deps, account, attempt.attempt_id, now), 'ad_started', attempt);
      return { status: 200, body: {
        attempt_id: attempt.attempt_id, placement: attempt.placement, status: attempt.status,
        ssv_custom_data: JSON.stringify({ attempt_id: attempt.attempt_id, user_id: userId }),
        remaining_caps: { global: caps.global - 1, placement: caps.placement - 1 }, expires_at: now + ads.startedExpiryMs,
      } };
    };
    return key ? withIdempotency(tx, { accountId: userId, body: input, key, scope: 'ads.start', nowMs: now }, run) : run();
  });
}

async function award(tx: Transaction, deps: AppDeps, account: AccountsRow, attempt: Attempt,
  now: number, txId: string): Promise<AdRewardOutcome> {
  const reward = attempt.reward_payload.intended;
  let item: Extract<AdReward, { kind: 'item' }>;
  switch (reward.kind) {
    case 'restock_peek': {
      const stock = await restockPeek(tx, deps, now);
      deferEvent(tx, deps.clock, { accountId: account.id, topic: 'shop.restock-peek', payload: stock });
      return { kind: reward.kind, stock };
    }
    case 'shatter_seed': {
      const plant = await tx.get('plants', reward.plant_id);
      if (!realShatter(plant, account.id)) throw new StoreError('constraint');
      const seed = await tx.insert('seed_inventory', {
        id: deps.ids.next(), account_id: account.id, species_id: plant.species_id, rarity: plant.rarity,
        kind: plant.kind, source, acquired_at: now, bound: true, no_fracture_drop: true,
      });
      return { kind: reward.kind, plant_id: plant.id, seed_id: seed.id, species_id: seed.species_id };
    }
    case 'suncoins':
      await applyPostings(tx, { txId, nowMs: now, reason: source }, suncoinGrant(account.id, 'issuance:' + source, reward.amount));
      return { kind: reward.kind, amount: reward.amount };
    case 'raid_shield': {
      const immunity_until = Math.max(now, account.immunity_until ?? 0) + reward.extension_ms;
      await tx.update('accounts', account.id, { immunity_until });
      return { kind: 'raid_shield', immunity_until };
    }
    case 'growth_boost': {
      const plant = await tx.get('plants', reward.plant_id, { forUpdate: true });
      if (growingPlant(plant, account.id, now)) {
        const ready_at = Math.max(now, plant.ready_at - reward.reduction_ms);
        // Boards, including the offline replay board, read maturity from this row.
        await tx.update('plants', plant.id, { ready_at });
        return { kind: 'growth_boost', plant_id: plant.id, previous_ready_at: plant.ready_at, ready_at };
      }
      item = { kind: 'item', item_id: ads.incubatorFallback, quantity: 1 };
      break;
    }
    case 'item':
      item = reward;
      break;
  }
  await tx.insert('item_inventory', { id: deps.ids.next(), account_id: account.id, item_id: item.item_id,
    quantity: item.quantity, bound: true, source, acquired_at: now });
  return item;
}

async function deliver(tx: Transaction, deps: AppDeps, account: AccountsRow, attempt: Attempt, now: number,
  compensated: boolean): Promise<Attempt> {
  if (!await validPlantGrant(tx, attempt, now)) {
    return tx.update('ad_reward_attempts', attempt.attempt_id, { status: 'expired' });
  }
  const txId = deps.ids.next();
  const actual = await award(tx, deps, account, attempt, now, txId);
  const delivered = await tx.update('ad_reward_attempts', attempt.attempt_id, {
    status: compensated ? 'compensated' : 'granted', granted_at: now, reward_payload: { ...attempt.reward_payload, actual },
  });
  const base = envelope(deps, account, txId, now);
  const balance_delta: BalanceDelta[] = actual.kind === 'suncoins' ? [{ currency: 'suncoins', amount: actual.amount }] : [];
  await emit(tx, deps, { ...base, balance_delta }, compensated ? 'ad_reward_missing_compensated' : 'ad_reward_granted', delivered);
  await writeTelemetry(tx, deps.ids, 'app', {
    ...base, event: 'rewarded_ad_completed', properties: { placement: attempt.placement },
  });
  if (compensated) {
    deferEvent(tx, deps.clock, { accountId: account.id, topic: compensationType, payload: notification(delivered) });
  }
  return delivered;
}

async function deliverAfterReceipt(deps: AppDeps, durable: Attempt) {
  // Both signals have committed. A failed grant rolls back only its own transaction, leaving the receipt recoverable.
  try {
    return await deps.store.transaction(async tx => {
      const account = await tx.get('accounts', durable.user_id, { forUpdate: true });
      const attempt = await tx.get('ad_reward_attempts', durable.attempt_id);
      if (account?.ejected_at !== null || account.deleted_at !== null || !attempt) return durable;
      if (attempt.status === 'client_completed' && attempt.ssv_verified_at !== null) {
        return deliver(tx, deps, account, attempt, deps.clock.now(), false);
      }
      return attempt;
    });
  } catch {
    return durable;
  }
}

export async function completeAd(deps: AppDeps, userId: string, attemptId: string) {
  const { attempt, shouldDeliver } = await deps.store.transaction(async tx => {
    const account = await tx.get('accounts', userId, { forUpdate: true });
    const previous = await tx.get('ad_reward_attempts', attemptId);
    if (!account || previous?.user_id !== userId) return missingAttempt();
    assertAccountActive(account);
    const now = deps.clock.now();
    const live = await expireIfStale(tx, previous, now);
    if (live.client_completed_at !== null) return { attempt: live, shouldDeliver: false };
    const status = live.status === 'started' || live.status === 'ssv_verified' ? 'client_completed' : live.status;
    const attempt = await tx.update('ad_reward_attempts', attemptId, { client_completed_at: now, status });
    await emit(tx, deps, envelope(deps, account, deps.ids.next(), now), 'ad_completed_client', attempt);
    return { attempt, shouldDeliver: status === 'client_completed' && attempt.ssv_verified_at !== null };
  });
  return attemptView(shouldDeliver ? await deliverAfterReceipt(deps, attempt) : attempt);
}

export async function receiveAdSsv(deps: AppDeps, receipt: AdSsvReceipt) {
  const { attempt_id, user_id } = receipt.custom_data;
  let result: { attempt: Attempt; shouldDeliver: boolean } | undefined;
  try {
    result = await deps.store.transaction(async tx => {
      const account = await tx.get('accounts', user_id, { forUpdate: true });
      const previous = await tx.get('ad_reward_attempts', attempt_id);
      if (account?.ejected_at !== null || account.deleted_at !== null || previous?.user_id !== user_id ||
          (receipt.user_id !== undefined && receipt.user_id !== user_id)) return;
      const units = deps.config.admobAdUnitMap?.get(previous.placement);
      if (units && (!receipt.ad_unit || !units.includes(adUnitId(receipt.ad_unit)))) return;
      if (previous.ssv_transaction_id === receipt.transaction_id) return { attempt: previous, shouldDeliver: false };
      if (previous.ssv_transaction_id !== null) return;
      const now = deps.clock.now();
      const status = previous.client_completed_at === null ? 'ssv_verified' : 'client_completed';
      const live = await expireIfStale(tx, previous, now);
      let admitted = true;
      if (live.status === 'expired') {
        const caps = await remainingCaps(tx, user_id, live.placement, live.created_at, now);
        admitted = caps.global > 0 && caps.placement > 0 && await validPlantGrant(tx, live, now);
      }
      const attempt = await tx.update('ad_reward_attempts', attempt_id, {
        status: admitted ? status : 'expired', ssv_transaction_id: receipt.transaction_id, ssv_verified_at: now, ssv_receipt: receipt,
      });
      await emit(tx, deps, envelope(deps, account, deps.ids.next(), now), 'ad_ssv_received', attempt);
      return { attempt, shouldDeliver: admitted && status === 'client_completed' };
    });
  } catch (error) {
    // The unique index serializes callbacks for different accounts that claim the same transaction ID.
    if (!(error instanceof StoreError && error.code === 'unique') ||
        !(await deps.store.read(tx => tx.find('ad_reward_attempts', { ssv_transaction_id: receipt.transaction_id }, { limit: 1 }))).length) {
      throw error;
    }
  }
  if (!result) return { status: 'ignored' as const };
  return attemptView(result.shouldDeliver ? await deliverAfterReceipt(deps, result.attempt) : result.attempt);
}

export async function reconcileMissedAdRewards(deps: AppDeps, now: number, accountId?: string) {
  const scope = accountId === undefined ? {} : { user_id: accountId };
  const cutoff = now - ads.reconcileAfterMs;
  const due = await deps.store.read(async tx => (await Promise.all([
    tx.find('ad_reward_attempts', { ...scope, status: 'started', ssv_verified_at: null },
      { lte: { created_at: now - ads.startedExpiryMs } }),
    tx.find('ad_reward_attempts', { ...scope, status: 'client_completed', ssv_verified_at: null },
      { lte: { client_completed_at: now - ads.completedExpiryMs } }),
    tx.find('ad_reward_attempts', { ...scope, status: 'ssv_verified' }, { lte: { ssv_verified_at: cutoff } }),
    tx.find('ad_reward_attempts', { ...scope, status: 'client_completed' }, { lte: { ssv_verified_at: cutoff } }),
  ])).flat());
  let failures = 0;
  for (const row of due) {
    try {
      await deps.store.transaction(async tx => {
        const account = await tx.get('accounts', row.user_id, { forUpdate: true });
        const attempt = await tx.get('ad_reward_attempts', row.attempt_id);
        if (account?.ejected_at !== null || account.deleted_at !== null || !attempt) return;
        if ((attempt.status === 'ssv_verified' || attempt.status === 'client_completed') &&
            attempt.ssv_verified_at !== null && attempt.ssv_verified_at <= cutoff) {
          await deliver(tx, deps, account, attempt, now, true);
        } else await expireIfStale(tx, attempt, now);
      });
    } catch {
      failures++;
    }
  }
  return failures;
}

export async function pendingAdCompensations(tx: Reader, accountId: string) {
  const attempts = await tx.find('ad_reward_attempts', { user_id: accountId, status: 'compensated', player_notified_at: null },
    { orderBy: [['granted_at', 'asc']] });
  return attempts.map(notification);
}

export function acknowledgeAdCompensations(deps: AppDeps, userId: string, ids: readonly string[]) {
  return deps.store.transaction(async tx => {
    const account = await tx.get('accounts', userId, { forUpdate: true });
    if (!account) throw new StoreError('missing');
    assertAccountActive(account);
    const now = deps.clock.now();
    const acknowledged: string[] = [];
    for (const id of ids) {
      const attempt = await tx.get('ad_reward_attempts', id);
      if (attempt?.user_id !== userId || attempt.status !== 'compensated') continue;
      if (attempt.player_notified_at === null) {
        await tx.update('ad_reward_attempts', id, { player_notified_at: now });
      }
      acknowledged.push(id);
    }
    return { acknowledged };
  });
}

export async function adRewardHistory(tx: Reader, userId: string) {
  if (!await tx.get('accounts', userId)) throw new HttpError(404, 'ACCOUNT_NOT_FOUND', 'The account does not exist.');
  return { attempts: await tx.find('ad_reward_attempts', { user_id: userId },
    { orderBy: [['created_at', 'desc'], ['attempt_id', 'desc']] }) };
}

export const adRewardJobs: readonly PeriodicJob[] = [{
  name: 'ad-reward-reconciliation', intervalMs: ads.sweepIntervalMs,
  async run(deps) {
    const failures = await reconcileMissedAdRewards(deps, deps.clock.now());
    if (failures > 0) throw new Error(`Could not reconcile ${failures} ad reward attempt(s)`);
  },
}];
