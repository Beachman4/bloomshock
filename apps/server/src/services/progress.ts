import { completePactContract, earnRaidShield, EngineError, RAID, utcDay } from '@bloomshock/engine';
import { HttpError } from '../errors.js';
import { provisional } from '../game-config.js';
import type { AppDeps } from '../runtime.js';
import type { Reader, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { applyRaidResult, loadRaidSlice, saveRaidSlice } from './raid-state.js';
import { recordReferralProgress } from './referrals.js';
import { applyPostings, lockEconomyAccounts, suncoinGrant } from './wallet.js';

const contracts = provisional.dailyContracts;
const contractReward = Math.floor(contracts.dailySuncoins / contracts.windowsPerDay);
const contractWindow = (now: number) => Math.floor(now / contracts.windowMs);

function contractsForDay(tx: Reader, accountId: string, now: number) {
  const first = utcDay(now) * contracts.windowsPerDay;
  return tx.find('daily_contracts', { account_id: accountId }, {
    gt: { window_id: first - 1 }, lte: { window_id: first + contracts.windowsPerDay - 1 },
  });
}

export async function dailyContractProgress(tx: Reader, accountId: string, now: number) {
  const window = contractWindow(now);
  const day = await contractsForDay(tx, accountId, now);
  const current = day.find(row => row.window_id === window);
  return {
    windowStartsAtMs: window * contracts.windowMs, windowEndsAtMs: (window + 1) * contracts.windowMs,
    harvests: current?.harvests ?? 0, target: contracts.harvests, reward: contractReward,
    completed: current?.completed_at != null, completedToday: day.filter(row => row.completed_at !== null).length,
    totalToday: contracts.windowsPerDay,
  };
}

export async function countContractHarvest(tx: Transaction, deps: AppDeps, accountId: string) {
  const now = deps.clock.now();
  const window = contractWindow(now);
  const key = { account_id: accountId, window_id: window };
  const prior = await tx.get('daily_contracts', key);
  const harvests = (prior?.harvests ?? 0) + 1;
  const entry = prior ? await tx.update('daily_contracts', key, { harvests }) :
    await tx.insert('daily_contracts', { ...key, harvests });
  if (entry.completed_at !== null || harvests < contracts.harvests) return;

  const txId = deps.ids.next();
  await applyPostings(tx, { txId, nowMs: now, reason: 'contract.reward' },
    suncoinGrant(accountId, 'issuance:daily-contract', contractReward));
  const before = await loadRaidSlice(tx, deps, [accountId], [], now);
  const { after, bonus } = await awardPactContract(tx, before, accountId, 'daily:' + window, contractReward, now);
  const shieldEarned = await awardContractShield(tx, after, accountId, window * contracts.windowMs);
  await tx.update('daily_contracts', key, { completed_at: now, pact_bonus: bonus, shield_earned: shieldEarned });
  const account = before.context.accountRows.get(accountId)!;
  await tx.update('accounts', accountId, { contracts: account.contracts + 1 });
  await writeTelemetry(tx, deps.ids, 'app', {
    account_id: accountId, cohort_id: account.cohort_id, ts_ms: now, config_version: deps.config.configVersion,
    tx_id: txId, event: 'currency_minted', properties: {}, balance_delta: [{ currency: 'suncoins', amount: contractReward }],
  });
  const completed = (await contractsForDay(tx, accountId, now)).filter(row => row.completed_at !== null);
  if (completed.length === contracts.windowsPerDay) {
    await recordContractSet(tx, deps, accountId, {
      id: 'daily:' + utcDay(now), rewards: completed.map(() => contractReward),
      issued: { bonus: completed.reduce((sum, row) => sum + row.pact_bonus, 0), shieldEarned: completed.some(row => row.shield_earned) },
    });
  }
}

/** Add this inviter to the initial account lock set for actions that record progress. */
export async function progressAccountIds(tx: Reader, accountId: string) {
  const referral = await tx.get('referrals', accountId);
  return referral ? [accountId, referral.inviter_id] : [accountId];
}

export async function recordHarvest(tx: Transaction, deps: AppDeps, accountId: string, stacks: number, voluntary = true) {
  const { accounts } = await lockEconomyAccounts(tx, await progressAccountIds(tx, accountId));
  await tx.update('accounts', accountId, { harvests: accounts.get(accountId)!.harvests + 1 });
  await countContractHarvest(tx, deps, accountId);
  const account = (await tx.get('accounts', accountId))!;
  await recordReferralProgress(tx, deps, account, voluntary && stacks >= RAID.beaconStacks);
  return account;
}

export async function recordActiveDay(tx: Transaction, deps: AppDeps, accountId: string) {
  const { accounts } = await lockEconomyAccounts(tx, await progressAccountIds(tx, accountId));
  const now = deps.clock.now();
  const day = utcDay(now);
  const previous = accounts.get(accountId)!;
  const activity = await tx.insertIfAbsent('account_activity_days', { account_id: accountId, day, first_active_at: now });
  if (!activity) return previous;
  const account = await tx.update('accounts', accountId, {
    active_days: previous.active_days + 1, last_active_day: Math.max(day, previous.last_active_day ?? day),
    ...(day > (previous.raid_charge_day ?? -1) ? { raid_charge_day: day, raid_charges: provisional.dailyRaidCharges } : {}),
  });
  await recordReferralProgress(tx, deps, account);
  return account;
}

export async function recordVoluntaryHold(tx: Transaction, deps: AppDeps, accountId: string, stacks: number) {
  if (stacks < RAID.beaconStacks) return;
  const account = await tx.get('accounts', accountId, { forUpdate: true });
  if (account?.first_voluntary_hold_at === null) {
    await tx.update('accounts', accountId, { first_voluntary_hold_at: deps.clock.now() });
  }
}

export interface CompletedContractSet {
  readonly id: string;
  /** Verified base rewards supplied by the server-side contract evaluator. */
  readonly rewards: readonly number[];
  readonly issued?: { bonus: number; shieldEarned: boolean };
}

type RaidSnapshot = Awaited<ReturnType<typeof loadRaidSlice>>;

async function awardPactContract(tx: Transaction, before: RaidSnapshot, accountId: string, id: string, reward: number, now: number) {
  const result = completePactContract(before, accountId, id, reward, now);
  const key = JSON.stringify([accountId, id]);
  const bonus = result.state.pactCompletions?.[key] ?? 0;
  const pact = Object.entries(before.pacts ?? {}).find(([, pact]) => pact.members.includes(accountId) && pact.startAt <= now && now < pact.endAt);
  await applyRaidResult(tx, before, result, 'contract.pact-bonus');
  if (pact) await tx.insert('pact_completions', {
    id: key, account_id: accountId, pact_id: pact[0], day: utcDay(now), completed_at: now, bonus,
  });
  return { after: { ...before, ...result.state }, bonus };
}

async function awardContractShield(tx: Transaction, before: RaidSnapshot, accountId: string, at: number) {
  try {
    await saveRaidSlice(tx, before, earnRaidShield(before, accountId, at));
    return true;
  } catch (error) {
    if (!(error instanceof EngineError) || error.code !== 'INVALID_RAID_TRANSITION') throw error;
    return false;
  }
}

/** Call after server-verified completion. Contract selection and completion criteria belong to the evaluator. */
export async function recordContractSet(tx: Transaction, deps: AppDeps, accountId: string, input: CompletedContractSet) {
  if (!input.id || !input.rewards.length || !input.rewards.every(reward => Number.isSafeInteger(reward) && reward >= 0)) {
    throw new HttpError(422, 'INVALID_CONTRACT_SET', 'A verified contract set requires one or more valid rewards.');
  }
  const { accounts } = await lockEconomyAccounts(tx, await progressAccountIds(tx, accountId));
  const now = deps.clock.now();
  const key = { account_id: accountId, id: input.id };
  const prior = await tx.get('contract_sets', key);
  const encoded = JSON.stringify(input.rewards);
  if (prior) {
    if (prior.rewards !== encoded) throw new HttpError(409, 'CONTRACT_SET_CHANGED', 'This contract set was already completed.');
    return { count: input.rewards.length, shieldEarned: prior.shield_earned, bonus: prior.pact_bonus };
  }

  let bonus = input.issued?.bonus ?? 0;
  let shieldEarned = input.issued?.shieldEarned ?? false;
  if (!input.issued) {
    let snapshot = await loadRaidSlice(tx, deps, [accountId], [], now);
    for (const [index, reward] of input.rewards.entries()) {
      const awarded = await awardPactContract(tx, snapshot, accountId, JSON.stringify([input.id, index]), reward, now);
      snapshot = awarded.after;
      bonus += awarded.bonus;
    }
    shieldEarned = await awardContractShield(tx, snapshot, accountId, now);
    await tx.update('accounts', accountId, { contracts: accounts.get(accountId)!.contracts + input.rewards.length });
  }
  await tx.insert('contract_sets', { ...key, completed_at: now, rewards: encoded, pact_bonus: bonus, shield_earned: shieldEarned });
  await recordReferralProgress(tx, deps, (await tx.get('accounts', accountId))!);
  return { count: input.rewards.length, shieldEarned, bonus };
}

