import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  armStandingGuard, createRaidPact, drawRaidNemesis, earnNpcRaidReward, EngineError, lockRaid, RAID, raidAttackerView,
  raidBeacon, raidEligible, raidSosPage, reinforceRaid, resolveRaid, shieldRaid, startRaidGame,
  cutRaidVine, SplitMix64, utcDay, verifyRaidSos,
} from '@bloomshock/engine';
import type { Raid, RaidSosVerification, RaidVine } from '@bloomshock/engine';
import { requireHandle } from '../auth.js';
import { HttpError } from '../errors.js';
import { deferEvent } from '../deferred-events.js';
import { provisional } from '../game-config.js';
import { withIdempotency } from '../idempotency.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, Json, NpcRaidSessionsRow, PlantsRow, Reader, SosTokensRow, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { linkedAccounts } from './accounts.js';
import { roofBreakerBucket } from './genetics.js';
import { isBlocked, publicHandle } from './moderation.js';
import { loadBoard, resolveDueWeather } from './plants.js';
import {
  applyRaidResult, beaconClock, dayMs, hourMs, loadRaidSlice, lockRaidScope, noteTimedBeacons, pendingRaid,
  raidAccount, raidDeadline, raidFruit, readRaid, saveRaidSlice,
} from './raid-state.js';
import { requireSeason } from './seasons.js';
import { observeNetwork, pruneSosNetworks, sosNetworkRecorder } from './sos-networks.js';
import type { NetworkEvidence } from './sos-networks.js';

type Snapshot = Awaited<ReturnType<typeof loadRaidSlice>>;
const sosRateWindow = 60_000;
const tokenLifetime = RAID.sos.guardHours * hourMs;

function missingRaid(): never {
  throw new HttpError(404, 'RAID_NOT_FOUND', 'This raid is gone.');
}

function unavailableSos(): never {
  throw new HttpError(409, 'SOS_UNAVAILABLE', 'That tap didn’t count. Try again.');
}

function sign(deps: AppDeps, purpose: string, value: string) {
  return createHmac('sha256', deps.config.serverSecret).update(purpose + '\0').update(value).digest('base64url');
}

function signed(deps: AppDeps, purpose: string, value: string) {
  const encoded = Buffer.from(value).toString('base64url');
  return encoded + '.' + sign(deps, purpose, encoded);
}

function verifySigned(deps: AppDeps, purpose: string, token: string | undefined): string | undefined {
  const match = token && /^([\w-]{1,512})\.([\w-]{43})$/.exec(token);
  if (!match) return undefined;
  const encoded = match[1]!;
  const got = Buffer.from(match[2]!, 'ascii');
  const expected = Buffer.from(sign(deps, purpose, encoded), 'ascii');
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return undefined;
  return Buffer.from(encoded, 'base64url').toString();
}

const tokenHash = (deps: AppDeps, token: string) => sign(deps, 'sos-link', token);

function cutOutcomes(vines: readonly RaidVine[], cuts: readonly number[]) {
  return cuts.map(slot => vines[slot]!.kind);
}

function npcCutOutcomes(row: NpcRaidSessionsRow) {
  const replay = row.replay;
  const cuts = replay && typeof replay === 'object' && 'cuts' in replay ? replay.cuts : null;
  return cutOutcomes(row.vines, Array.isArray(cuts) ? cuts : row.cuts);
}

function cutView(raid: Extract<Raid, { status: 'COMMITTED' }>, next: Raid, slot: number) {
  const game = raid.game!;
  const updated = { ...raid, game: { ...game, cuts: [...game.cuts, slot] } };
  return { ...raidAttackerView(updated)!, outcome: game.vines[slot]!.kind,
    ...(next.status === 'RESOLVED' ? { status: next.status } : {}) };
}

function raidResponse(raid: Raid, viewer: string) {
  const active = raid.status === 'COMMITTED' && raid.attacker === viewer;
  return {
    id: raid.id, fruitId: raid.fruitId, status: raid.status, commitAtMs: raid.commitAt, extended: raid.extended,
    ...(raid.defender === viewer || raid.status === 'COMMITTED' || raid.status === 'RESOLVED'
      ? { raidReserve: raid.baseReserve, ...(raid.lanternEscrow > 0 ? { lanternEscrow: raid.lanternEscrow } : {}) } : {}),
    ...(active ? { game: raidAttackerView(raid) ?? null } : {}),
    ...(raid.status === 'RESOLVED' ? {
      resolvedAtMs: raid.resolvedAt, immediate: raid.immediate, claim: raid.claim, claimState: raid.claimState,
      replay: raid.replay ?? null,
    } : {}),
    ...(raid.status === 'CANCELLED' ? { reason: raid.reason } : {}),
  };
}

async function playerRaidResponse(tx: Reader, raid: Raid, viewer: string) {
  const receipt = raid.revenge ? await tx.get('revenge_receipts', raid.revenge) : undefined;
  const outcomes = raid.status === 'RESOLVED' ? await Promise.all([
    tx.find('raid_cuts', { raid_id: raid.id }, { orderBy: [['cut_number', 'asc']] }),
    tx.find('raid_vines', { raid_id: raid.id }),
  ]).then(([cuts, vines]) => cuts.map(cut => vines.find(vine => vine.slot === cut.slot)!.kind)) : undefined;
  return { ...raidResponse(raid, viewer), ...(outcomes ? { cutOutcomes: outcomes } : {}),
    ...(receipt?.assist ? { revengeAssist: true } : {}) };
}

async function recentlySeparatedGuildmates(tx: Reader, a: string, b: string, now: number) {
  const cutoff = now - RAID.exGuildHours * hourMs;
  const recent = { gt: { left_at: cutoff } };
  const [first, second] = await Promise.all([
    tx.find('guild_members', { account_id: a }, recent), tx.find('guild_members', { account_id: b }, recent),
  ]);
  return first.some(left => second.some(right => left.guild_id === right.guild_id &&
    Math.max(left.joined_at, right.joined_at) < Math.min(left.left_at!, right.left_at!)));
}

async function checkPair(tx: Reader, attacker: AccountsRow, defender: AccountsRow, now: number) {
  requireHandle(attacker);
  if (defender.ejected_at !== null || defender.deleted_at !== null ||
      linkedAccounts(attacker, defender) || await isBlocked(tx, attacker.id, defender.id)) missingRaid();
  if (await recentlySeparatedGuildmates(tx, attacker.id, defender.id, now)) {
    throw new HttpError(409, 'INVALID_RAID_TRANSITION', 'You were guildmates too recently. Try again in a few days.');
  }
}

async function refreshDefender(deps: AppDeps, row: PlantsRow) {
  await deps.store.transaction(tx => resolveDueWeather(tx, deps, row.account_id));
}

async function refreshRaid(deps: AppDeps, raidId: string, viewer: string, side?: 'attacker' | 'defender') {
  const raid = await deps.store.read(tx => tx.get('raids', raidId));
  if (!raid || (side === 'attacker' ? raid.attacker_id !== viewer : side === 'defender' ? raid.defender_id !== viewer :
      raid.attacker_id !== viewer && raid.defender_id !== viewer)) missingRaid();
  if (!pendingRaid(raid)) return raid;
  const plant = await deps.store.read(tx => tx.get('plants', raid.plant_id));
  if (!plant) missingRaid();
  const now = deps.clock.now();
  if ((raid.state === 'LOCKED' && raid.commit_at <= now) || raidDeadline(raid) <= now) await refreshDefender(deps, plant);
  return raid;
}

export interface RaidLockInput {
  readonly plantId?: string;
  readonly receiptId?: string;
  readonly breakPact?: boolean;
}

async function lockPlayerRaid(
  tx: Transaction, deps: AppDeps, attacker: AccountsRow, plant: PlantsRow, input: RaidLockInput, randomMatch: boolean,
) {
  const now = deps.clock.now();
  const defender = await tx.get('accounts', plant.account_id);
  if (!defender) missingRaid();
  await checkPair(tx, attacker, defender, now);
  if (plant.ready_at > now || (plant.kind !== 'flora' && plant.kind !== 'titan')) missingRaid();
  if (input.receiptId) {
    await noteTimedBeacons(tx, defender.id, (await loadBoard(tx, defender.id)).plants.values(), now);
  }
  const slice = await loadRaidSlice(tx, deps, [attacker.id, defender.id], [plant.id], now);
  if (input.receiptId) {
    const loss = await tx.get('loss_receipts', input.receiptId);
    if (!loss || loss.season_id !== slice.context.seasonId) throw new HttpError(409, 'REVENGE_EXPIRED', 'This Revenge raid is no longer available.');
  }
  if (input.breakPact && !Object.values(slice.pacts ?? {}).some(pact => pact.startAt <= now && now < pact.endAt &&
      pact.members.includes(attacker.id) && pact.members.includes(defender.id))) {
    throw new HttpError(409, 'PACT_UNAVAILABLE', 'You don’t have a Pact with this player.');
  }
  const id = deps.ids.next();
  const trap = (await tx.get('beds', plant.bed_id))?.raid_trap_slot;
  const slots = RAID.vines.real + RAID.vines.decoy + RAID.vines.trap;
  const after = lockRaid(slice, {
    id, attacker: attacker.id, fruitId: plant.id, now, clock: beaconClock(defender), randomMatch,
    trapSlot: trap ?? Math.floor(deps.random() * slots),
    ...(input.receiptId ? { revenge: input.receiptId } : {}),
    ...(input.breakPact ? { breakPact: true } : {}),
  });
  await saveRaidSlice(tx, slice, after);
  return playerRaidResponse(tx, after.raids[id]!, attacker.id);
}

export async function queueRaid(deps: AppDeps, attacker: AccountsRow, input: RaidLockInput, key: string) {
  requireHandle(attacker);
  const random = input.plantId === undefined && input.receiptId === undefined;
  let plantId = input.plantId;
  if (random) {
    const targets = await deps.store.read(tx => eligibleTargets(tx, deps, attacker, true));
    if (targets.length) plantId = targets[Math.floor(deps.random() * targets.length)]!.plantId;
  }
  const candidate = plantId === undefined ? undefined : await deps.store.read(tx => tx.get('plants', plantId!));
  if (candidate && candidate.account_id !== attacker.id) {
    const visible = await deps.store.read(async tx => {
      const defender = await tx.get('accounts', candidate.account_id);
      return defender && defender.ejected_at === null && defender.deleted_at === null && !linkedAccounts(attacker, defender) &&
        !await isBlocked(tx, attacker.id, defender.id);
    });
    if (visible) await refreshDefender(deps, candidate);
  }
  return deps.store.transaction(async tx => {
    const roots = candidate ? [attacker.id, candidate.account_id] : [attacker.id];
    const { accounts } = await lockRaidScope(tx, roots, plantId === undefined ? [] : [plantId]);
    const now = deps.clock.now();
    return withIdempotency(tx, { accountId: attacker.id, scope: 'raid.lock', key, body: { ...input }, nowMs: now }, async () => {
      await requireSeason(tx, now);
      const live = plantId === undefined ? undefined : await tx.get('plants', plantId);
      if (!live) {
        if (!random) missingRaid();
        return { status: 200, body: await queueNpcRaid(tx, deps, attacker.id) };
      }
      try {
        return { status: 200, body: await lockPlayerRaid(tx, deps, accounts.get(attacker.id)!, live, input, random) };
      } catch (error) {
        if (!random || !((error instanceof EngineError && error.code === 'INVALID_RAID_TRANSITION') ||
          (error instanceof HttpError && (error.code === 'RAID_NOT_FOUND' || error.code === 'INVALID_RAID_TRANSITION')))) throw error;
        return { status: 200, body: await queueNpcRaid(tx, deps, attacker.id) };
      }
    });
  });
}

async function queueNpcRaid(tx: Transaction, deps: AppDeps, attackerId: string) {
  const now = deps.clock.now();
  const slice = await loadRaidSlice(tx, deps, [attackerId], [], now);
  const account = slice.accounts[attackerId]!;
  if (account.charges < 1) throw new HttpError(409, 'RAID_CHARGES_EMPTY', 'You’re out of raids for today.');
  const id = deps.ids.next();
  // NPC sessions use the same engine board and cut handling, with a server-owned virtual fruit.
  const endow = { ...slice, accounts: { ...slice.accounts, [attackerId]: { ...account, charges: account.charges - 1 } } };
  await saveRaidSlice(tx, slice, endow);
  // The session itself consumes today's instant start, even on a timeout or a zero reward.
  // queueRaid holds the attacker's account lock across this check and the insert.
  const start = utcDay(now) * dayMs;
  const [used] = await tx.find('npc_raid_sessions', { account_id: attackerId }, {
    gt: { created_at: start - 1 }, lte: { created_at: start + dayMs - 1 }, limit: 1,
  });
  const commitAt = used ? now + RAID.lockedMinutes * 60_000 : now;
  await tx.insert('npc_raid_sessions', { id, account_id: attackerId, commit_at: commitAt, created_at: now,
    trap_slot: Math.floor(deps.random() * (RAID.vines.real + RAID.vines.decoy + RAID.vines.trap)),
  });
  return { id, status: 'LOCKED', commitAtMs: commitAt, rival: '[NPC] Collector House' };
}

async function updateNpcRaid(
  tx: Transaction, deps: AppDeps, actor: AccountsRow, id: string, operation: 'commit' | 'cut' | 'resolve', slot?: number,
) {
  const row = await tx.get('npc_raid_sessions', id, { forUpdate: true });
  if (!row || row.account_id !== actor.id) missingRaid();
  const now = deps.clock.now();
  if (row.resolved_at !== null) return operation === 'cut' ? null : {
    id, status: 'RESOLVED', amount: row.amount, replay: row.replay, raidReserve: RAID.npcPoolPerDay,
    cutOutcomes: npcCutOutcomes(row),
  };
  if (row.commit_at > now) throw new HttpError(409, 'RAID_NOT_COMMITTED', 'The raid hasn’t started yet.');
  const npc = 'npc-collector';
  const due = raidDeadline(row);
  const slice = await loadRaidSlice(tx, deps, [actor.id], [], now, [Math.min(now, due)]);
  const current: Extract<Raid, { status: 'COMMITTED' }> = {
    id, fruitId: id, attacker: actor.id, defender: npc, status: 'COMMITTED', baseReserve: RAID.npcPoolPerDay,
    lanternEscrow: 0, commitAt: row.commit_at, extended: false, window: null, randomMatch: false,
    trapSlot: row.trap_slot,
    ...(row.game_started_at === null ? {} : {
      game: { startAt: row.game_started_at, vines: row.vines, cuts: row.cuts },
    }),
  };
  const state = { ...slice, accounts: {
    ...slice.accounts, [npc]: { balance: 0, charges: 0, shields: 0, voluntaryHold: true },
  }, raids: { [id]: current }, fruits: {
    [id]: { owner: npc, bedId: id, stacks: RAID.beaconStacks, suncoins: 0, releasedTransfers: 0 },
  } };
  let next: Raid;
  if (now >= due) next = resolveRaid(state, id, now).state.raids[id]!;
  else if (operation === 'commit') next = current.game ? current : startRaidGame(state, id, now, deps.random).raids[id]!;
  else if (operation === 'cut' && slot !== undefined) next = cutRaidVine(state, id, slot, now).state.raids[id]!;
  else next = resolveRaid(state, id, now, true).state.raids[id]!;

  if (next.status === 'COMMITTED' && next.game) {
    await tx.update('npc_raid_sessions', id, {
      game_started_at: next.game.startAt, vines: next.game.vines, cuts: next.game.cuts,
    });
    return operation === 'cut' && slot !== undefined ? cutView(current, next, slot) : raidResponse(next, actor.id);
  }
  if (next.status !== 'RESOLVED') throw new Error('Expected a resolved NPC raid.');
  const reward = earnNpcRaidReward(slice, id, actor.id, next.immediate, next.resolvedAt);
  await applyRaidResult(tx, slice, reward, 'raid.npc');
  const amount = reward.postings.find(posting => posting.account === 'wallet:' + actor.id)?.delta ?? 0;
  await tx.insert('npc_raid_rewards', { id, account_id: actor.id, day: utcDay(next.resolvedAt), amount, created_at: next.resolvedAt });
  const tookCut = now < due && operation === 'cut' && slot !== undefined;
  const cuts = tookCut ? [...row.cuts, slot] : row.cuts;
  await tx.update('npc_raid_sessions', id, { resolved_at: next.resolvedAt, amount, replay: next.replay ?? null, cuts });
  return operation === 'cut' ? (tookCut ? cutView(current, next, slot) : null) : {
    id, status: 'RESOLVED', amount, replay: next.replay ?? null, raidReserve: RAID.npcPoolPerDay,
    cutOutcomes: cutOutcomes(row.vines, cuts),
  };
}

async function replayableCut(tx: Transaction, now: number, accountId: string, raidId: string, slot: number,
  cut: () => Promise<Json>) {
  const { body } = await withIdempotency(tx, {
    accountId, nowMs: now, key: JSON.stringify([raidId, slot]), scope: 'raid.cut', body: { raidId, slot },
  }, async () => ({ status: 200, body: await cut() }));
  return body;
}

export async function playRaid(
  deps: AppDeps, actor: AccountsRow, id: string, operation: 'commit' | 'cut' | 'resolve' | 'shield', slot?: number,
) {
  requireHandle(actor);
  const npc = operation !== 'shield' && await deps.store.read(tx => tx.get('npc_raid_sessions', id));
  if (npc) {
    if (npc.account_id !== actor.id) missingRaid();
    return deps.store.transaction(async tx => {
      await lockRaidScope(tx, [actor.id]);
      if (operation === 'cut' && slot !== undefined) return replayableCut(tx, deps.clock.now(), actor.id, id, slot, async () => {
        await requireSeason(tx, deps.clock.now());
        return updateNpcRaid(tx, deps, actor, id, 'cut', slot);
      });
      await requireSeason(tx, deps.clock.now());
      return updateNpcRaid(tx, deps, actor, id, operation, slot);
    });
  }
  const original = await refreshRaid(deps, id, actor.id, operation === 'shield' ? 'defender' : 'attacker');
  return deps.store.transaction(async tx => {
    await lockRaidScope(tx, [original.attacker_id, original.defender_id], [original.plant_id]);
    const row = await tx.get('raids', id, { forUpdate: true });
    if (!row) missingRaid();
    const now = deps.clock.now();
    const slice = await loadRaidSlice(tx, deps, [row.attacker_id, row.defender_id], [row.plant_id], now);
    const raid = slice.raids[id]!;
    if (operation === 'cut' && slot !== undefined) {
      return replayableCut(tx, now, actor.id, id, slot, async () => {
        if (raid.status === 'CANCELLED' || raid.status === 'RESOLVED') return null;
        if (!slice.context.seasonId) await requireSeason(tx, now);
        const result = cutRaidVine(slice, id, slot, now);
        const game = raid.status === 'COMMITTED' ? raid.game : undefined;
        await applyRaidResult(tx, slice, result, 'raid.cut', { cut: { raidId: id, slot, number: game!.cuts.length + 1 } });
        if (raid.status !== 'COMMITTED') throw new Error('Expected a committed raid.');
        return cutView(raid, result.state.raids[id]!, slot);
      });
    }
    if (raid.status === 'CANCELLED' || raid.status === 'RESOLVED') return playerRaidResponse(tx, raid, actor.id);
    if (operation !== 'shield' && !slice.context.seasonId) await requireSeason(tx, now);
    if (operation === 'commit') {
      if (raid.status === 'LOCKED') throw new HttpError(409, 'RAID_NOT_COMMITTED', 'The raid hasn’t started yet.');
      if (raid.game) return playerRaidResponse(tx, raid, actor.id);
      const next = startRaidGame(slice, id, now, deps.random);
      await saveRaidSlice(tx, slice, next);
      return playerRaidResponse(tx, next.raids[id]!, actor.id);
    }
    if (operation === 'shield') {
      const next = shieldRaid(slice, id, now);
      await saveRaidSlice(tx, slice, next);
      return playerRaidResponse(tx, next.raids[id]!, actor.id);
    }
    const result = resolveRaid(slice, id, now, true);
    await applyRaidResult(tx, slice, result, 'raid.resolve');
    return playerRaidResponse(tx, result.state.raids[id]!, actor.id);
  });
}

export async function pact(deps: AppDeps, actor: AccountsRow, input:
  ({ action: 'create' } & ({ accountId: string } | { handle: string })) |
  ({ action: 'break'; plantId: string } & Pick<RaidLockInput, 'receiptId'>),
  key: string,
) {
  requireHandle(actor);
  if (input.action === 'break') return queueRaid(deps, actor, {
    plantId: input.plantId, breakPact: true, ...(input.receiptId ? { receiptId: input.receiptId } : {}),
  }, key);
  return deps.store.transaction(async tx => {
    const id = 'accountId' in input ? input.accountId : (await tx.accountByHandle(input.handle))?.id;
    if (!id) missingRaid();
    const { accounts } = await lockRaidScope(tx, [actor.id, id]);
    const target = accounts.get(id)!;
    const now = deps.clock.now();
    await checkPair(tx, accounts.get(actor.id)!, target, now);
    return withIdempotency(tx, { accountId: actor.id, scope: 'raid.pact', key, body: input, nowMs: now }, async () => {
      await requireSeason(tx, now);
      const before = await loadRaidSlice(tx, deps, [actor.id, target.id], [], now);
      const after = createRaidPact(before, actor.id, target.id, now);
      const [, value] = Object.entries(after.pacts!).find(([id, candidate]) => before.pacts?.[id] !== candidate)!;
      const id = deps.ids.next();
      await saveRaidSlice(tx, before, { ...after, pacts: { ...before.pacts, [id]: value } });
      return { status: 200, body: { id, endsAtMs: value.endAt } };
    });
  });
}

const livePlantStates = ['GROWING', 'LOCKED', 'COMMITTED'] as const;

const targetPageSize = 100;

function targetPivot(draw: number) {
  return Math.floor(draw * 0x1_0000_0000).toString(16).padStart(8, '0');
}

async function beaconCandidates(tx: Reader, actor: AccountsRow, pivot: string, now: number, includePrivate: boolean) {
  const attacker = await raidAccount(tx, actor, now);
  const defenders = new Map<string, Awaited<ReturnType<typeof loadDefender>>>();
  async function loadDefender(id: string) {
    if (id === actor.id) return undefined;
    const row = await tx.get('accounts', id);
    if (!row || row.ejected_at !== null || row.deleted_at !== null || row.first_voluntary_hold_at === null ||
        (!includePrivate && row.privacy_enabled) || linkedAccounts(actor, row) ||
        await isBlocked(tx, actor.id, id) || await recentlySeparatedGuildmates(tx, actor.id, id, now)) return undefined;
    const state = await raidAccount(tx, row, now);
    if (!raidEligible(attacker, state, now)) return undefined;
    const handle = await publicHandle(tx, row.id, actor.id);
    if (!includePrivate && !handle) return undefined;
    return { row, state, handle };
  }

  const result = [];
  for (const plant of await tx.raidBeaconCandidates(pivot, targetPageSize)) {
    if (plant.ready_at > now || (plant.cloak_until ?? 0) > now) continue;
    if (!defenders.has(plant.account_id)) defenders.set(plant.account_id, await loadDefender(plant.account_id));
    const defender = defenders.get(plant.account_id);
    if (!defender) continue;
    const bed = await tx.get('beds', plant.bed_id);
    const fruit = raidFruit(plant, plant.overnight_risk_hold || bed?.overnight_risk_hold === true);
    if (raidBeacon(defender.state, fruit, beaconClock(defender.row), now).exposed) result.push({ plant, ...defender });
  }
  return { attacker, result };
}

async function eligibleTargets(tx: Reader, deps: AppDeps, actor: AccountsRow, includePrivate = false) {
  const now = deps.clock.now();
  const { result } = await beaconCandidates(tx, actor, targetPivot(deps.random()), now, includePrivate);
  const out = [];
  for (const { plant, row, handle } of result) {
    const slice = await loadRaidSlice(tx, deps, [actor.id, row.id], [plant.id], now);
    try {
      lockRaid(slice, { id: 'preview', attacker: actor.id, fruitId: plant.id, now, clock: beaconClock(row), randomMatch: true, trapSlot: 0 });
      out.push({ plantId: plant.id, speciesId: plant.species_id, stacks: plant.strikes.length, handle,
        roofBreakerBucket: await roofBreakerBucket(tx, row.id) });
    } catch (error) {
      if (!(error instanceof EngineError) || error.code !== 'INVALID_RAID_TRANSITION') throw error;
    }
  }
  return out;
}

export async function raidTargets(deps: AppDeps, actor: AccountsRow) {
  return deps.store.read(async tx => ({
    targets: await eligibleTargets(tx, deps, actor), fallback: '[NPC] Collector House',
    weeklyNemesis: await weeklyNemesis(tx, deps, actor),
    wanted: (await Promise.all((await tx.find('wanted_posters', {}, { gt: { expires_at: deps.clock.now() }, limit: 100 }))
      .map(async row => ({
        id: row.id, handle: await publicHandle(tx, row.oathbreaker_id, actor.id), expiresAtMs: row.expires_at, bounty: row.bounty,
      })))).filter(row => row.handle !== null),
  }));
}

const npcWeeklyNemeses = [
  '[NPC] Baroness Mara',
  '[NPC] Lord Thornwick',
  '[NPC] Lady Nightshade',
  '[NPC] Curator Vane',
] as const;

async function weeklyNemesis(tx: Reader, deps: AppDeps, actor: AccountsRow) {
  const now = deps.clock.now();
  const week = Math.floor(utcDay(now) / 7);
  const seed = createHmac('sha256', deps.config.serverSecret).update(JSON.stringify(['raid-nemesis', actor.id, week])).digest('hex');
  const random = new SplitMix64(BigInt('0x' + seed)).nextDouble;
  if (actor.row_id !== null) {
    const { attacker, result } = await beaconCandidates(tx, actor, targetPivot(random()), now, false);
    const pool = Object.fromEntries([[actor.id, attacker], ...result.map(({ row, state }) => [row.id, state] as const)]);
    const id = drawRaidNemesis(pool, actor.id, now, random);
    if (id) return { handle: await publicHandle(tx, id, actor.id), week, npc: false };
  }
  const index = Math.floor(random() * npcWeeklyNemeses.length) % npcWeeklyNemeses.length;
  return { handle: npcWeeklyNemeses[index]!, week, npc: true };
}

export async function raidInbox(deps: AppDeps, actor: AccountsRow) {
  await deps.store.transaction(tx => resolveDueWeather(tx, deps, actor.id));
  const pending = await deps.store.read(async tx => [
    ...await tx.find('raids', { attacker_id: actor.id, state: 'LOCKED' }, { lte: { commit_at: deps.clock.now() } }),
    ...await tx.find('raids', { attacker_id: actor.id, state: 'COMMITTED' }, { lte: { commit_at: deps.clock.now() } }),
  ]);
  for (const row of pending) {
    if (row.state === 'LOCKED' || raidDeadline(row) <= deps.clock.now()) await refreshRaid(deps, row.id, actor.id, 'attacker');
  }
  const dueNpc = await deps.store.read(tx => tx.find('npc_raid_sessions', {
    account_id: actor.id, resolved_at: null,
  }, { lte: { commit_at: deps.clock.now() }, orderBy: [['commit_at', 'asc']], limit: 50 }));
  for (const row of dueNpc) if (raidDeadline(row) <= deps.clock.now()) await settleNpcDeadline(deps, row);
  const untracked = await deps.store.read(tx => tx.find('revenge_receipts', {
    recipient_id: actor.id, consumed_at: null, expired_at: null, next_beacon_at: null,
  }, { gt: { hard_expires_at: deps.clock.now() }, limit: 50 }));
  for (const ownerId of new Set(untracked.map(row => row.attacker_id))) {
    await deps.store.transaction(async tx => {
      if (!await tx.get('accounts', ownerId, { forUpdate: true })) return;
      await noteTimedBeacons(tx, ownerId, (await loadBoard(tx, ownerId)).plants.values(), deps.clock.now());
    });
  }
  return deps.store.read(async tx => {
    const [incoming, outgoing, revenge, npcRaids, current] = await Promise.all([
      tx.find('raids', { defender_id: actor.id }, { orderBy: [['locked_at', 'desc']], limit: 50 }),
      tx.find('raids', { attacker_id: actor.id }, { orderBy: [['locked_at', 'desc']], limit: 50 }),
      tx.find('revenge_receipts', { recipient_id: actor.id, consumed_at: null, expired_at: null }, {
        gt: { hard_expires_at: deps.clock.now() }, limit: 50,
      }),
      tx.find('npc_raid_sessions', { account_id: actor.id }, { orderBy: [['created_at', 'desc']], limit: 50 }),
      tx.get('accounts', actor.id),
    ]);
    async function view(rows: typeof incoming, side: 'incoming' | 'outgoing') {
      return Promise.all(rows.map(async row => ({
        ...await playerRaidResponse(tx, await readRaid(tx, row), actor.id),
        handle: await publicHandle(tx, side === 'incoming' ? row.attacker_id : row.defender_id, actor.id),
      })));
    }
    const defenses = await raidAccount(tx, current ?? actor, deps.clock.now());
    return { inbound: await view(incoming, 'incoming'), outbound: await view(outgoing, 'outgoing'),
      charges: defenses.charges, shields: defenses.shields, immunityUntilMs: defenses.immunityUntil ?? null,
      npcRaids: npcRaids.map(row => ({
        id: row.id, commitAtMs: row.commit_at, status: row.resolved_at !== null ? 'RESOLVED' :
          row.commit_at <= deps.clock.now() ? 'COMMITTED' : 'LOCKED',
        rival: '[NPC] Collector House',
        ...(row.commit_at <= deps.clock.now() ? { raidReserve: RAID.npcPoolPerDay } : {}),
        ...(row.resolved_at === null ? {} : { replay: row.replay, amount: row.amount,
          cutOutcomes: npcCutOutcomes(row) }),
      })),
      revenge: await Promise.all(revenge.map(async row => ({
        receiptId: row.id, expiresAtMs: row.expires_at, hardExpiresAtMs: row.hard_expires_at,
        beaconPlantId: row.next_beacon_plant_id, assist: row.assist,
        handle: await publicHandle(tx, row.attacker_id, actor.id),
      }))),
    };
  });
}

export async function configureDefense(deps: AppDeps, actor: AccountsRow, input: {
  bedId: string; trapSlot: number;
}) {
  requireHandle(actor);
  return deps.store.transaction(async tx => {
    await lockRaidScope(tx, [actor.id]);
    const bed = await tx.get('beds', input.bedId, { forUpdate: true });
    if (!bed || bed.account_id !== actor.id || bed.unlocked_at === null) missingRaid();
    const plants = (await Promise.all(livePlantStates.map(state => tx.find('plants', { bed_id: bed.id, state })))).flat();
    if (plants.some(plant => plant.state === 'COMMITTED')) throw new HttpError(409, 'RAID_COMMITTED', 'This bed is being raided. Try again after.');
    await tx.update('beds', bed.id, { raid_trap_slot: input.trapSlot });
    return { bedId: bed.id };
  });
}

async function findToken(tx: Reader, deps: AppDeps, token: string) {
  const [found] = await tx.find('sos_tokens', { token_hash: tokenHash(deps, token) }, { limit: 1 });
  if (found && (await tx.get('accounts', found.defender_id))?.deleted_at === null) return found;
}

async function sosPageView(tx: Reader, deps: AppDeps, token: string) {
  const found = await findToken(tx, deps, token);
  const row = found?.raid_id ? await tx.get('raids', found.raid_id) : undefined;
  const raid = row && await readRaid(tx, row);
  const state = raidSosPage(raid, found?.expires_at ?? 0, deps.clock.now());
  return {
    state, expiresAtMs: found?.expires_at ?? null,
    commitAtMs: state === 'live' || state === 'saved' ? raid?.commitAt ?? null : null,
    replay: state === 'raided' && raid?.status === 'RESOLVED' ? raid.replay ?? null : null,
  };
}

export async function getSosPage(tx: Transaction, deps: AppDeps, token: string) {
  const found = await findToken(tx, deps, token);
  const row = found?.raid_id ? await tx.get('raids', found.raid_id) : undefined;
  const now = deps.clock.now();
  if (row && found && found.expires_at > now && pendingRaid(row) &&
      ((row.state === 'LOCKED' && row.commit_at <= now) || raidDeadline(row) <= now)) {
    await resolveDueWeather(tx, deps, row.defender_id);
  }
  return sosPageView(tx, deps, token);
}

export async function createSosToken(deps: AppDeps, actor: AccountsRow, raidId: string | undefined, key: string, network: NetworkEvidence) {
  requireHandle(actor);
  await sosNetworkRecorder(deps).wait(actor.id);
  const raid = raidId ? await refreshRaid(deps, raidId, actor.id, 'defender') : undefined;
  return deps.store.transaction(async tx => {
    await lockRaidScope(tx, [actor.id], raid ? [raid.plant_id] : []);
    await observeNetwork(tx, deps, actor.id, network);
    const now = deps.clock.now();
    return withIdempotency(tx, {
      accountId: actor.id, scope: 'raid.sos.token', key, body: raidId ? { raidId } : {}, nowMs: now,
    }, async () => {
      await requireSeason(tx, now);
      const id = deps.ids.next();
      const token = sign(deps, 'sos-token', id);
      const expiresAtMs = now + tokenLifetime;
      await tx.insert('sos_tokens', {
        id, token_hash: tokenHash(deps, token), defender_id: actor.id, raid_id: raidId ?? null, created_at: now, expires_at: expiresAtMs,
      });
      return { status: 200, body: { token, expiresAtMs, page: await sosPageView(tx, deps, token) } };
    });
  });
}

export function sosCookie(deps: AppDeps, existing?: string) {
  const id = verifySigned(deps, 'sos-cookie', existing);
  const value = id ? existing! : signed(deps, 'sos-cookie', deps.ids.next());
  const name = deps.config.environment === 'production' ? '__Host-bloomshock-sos' : 'bloomshock-sos';
  return {
    value, name, header: name + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400' +
      (deps.config.environment === 'production' ? '; Secure' : ''),
  };
}

async function distinctNetwork(tx: Reader, token: SosTokensRow, network: NetworkEvidence, now: number) {
  const observations = await tx.find('account_network_observations', { account_id: token.defender_id }, {
    gt: { observed_at: now - dayMs }, lte: { observed_at: now },
  });
  return {
    distinctIp: observations.every(row => row.ip_hash !== network.ipHash),
    distinctAsn: network.asn !== null && observations.some(row => row.asn !== null) &&
      observations.every(row => row.asn !== network.asn),
  };
}

export async function beginSosHold(deps: AppDeps, token: string, cookie: string, network: NetworkEvidence) {
  const cookieId = verifySigned(deps, 'sos-cookie', cookie);
  if (!cookieId || network.asn === null) unavailableSos();
  const original = await deps.store.read(tx => findToken(tx, deps, token));
  if (!original) unavailableSos();
  await sosNetworkRecorder(deps).wait(original.defender_id);
  return deps.store.transaction(async tx => {
    const entry = await findToken(tx, deps, token);
    const now = deps.clock.now();
    if (!entry || entry.expires_at <= now) unavailableSos();
    await requireSeason(tx, now);
    const { accounts } = await lockRaidScope(tx, [entry.defender_id]);
    if (accounts.get(entry.defender_id)?.deleted_at !== null) unavailableSos();
    const starts = await tx.find('sos_web_taps', { token_id: entry.id }, { gt: { hold_start_at: now - sosRateWindow } });
    if (starts.length >= provisional.sosVerification.startsPerMinute) {
      throw new HttpError(429, 'SOS_RATE_LIMITED', 'Try this SOS link again in a minute.');
    }
    const { distinctIp, distinctAsn } = await distinctNetwork(tx, entry, network, now);
    if (!distinctIp || !distinctAsn) unavailableSos();
    const cookieHash = sign(deps, 'sos-cookie-lookup', cookieId);
    const [old] = await tx.find('sos_web_taps', { token_id: entry.id, cookie_hash: cookieHash }, { limit: 1 });
    if (old?.verified) unavailableSos();
    if (old && old.hold_start_at > now - sosRateWindow) {
      if (old.ip_hash !== network.ipHash || old.asn !== network.asn) unavailableSos();
      return { nonce: signed(deps, 'sos-hold', JSON.stringify([old.id, old.hold_start_at])), startedAtMs: old.hold_start_at };
    }
    if (old) await tx.delete('sos_web_taps', old.id);
    const id = deps.ids.next();
    await tx.insert('sos_web_taps', {
      id, token_id: entry.id, cookie_hash: cookieHash, ip_hash: network.ipHash, asn: network.asn, hold_start_at: now,
    });
    return { nonce: signed(deps, 'sos-hold', JSON.stringify([id, now])), startedAtMs: now };
  });
}

interface AppTap { account: AccountsRow }
interface WebTap { cookie?: string; nonce: string; network: NetworkEvidence }
type Tap = AppTap | WebTap;

async function installGuard(tx: Transaction, before: Snapshot, entry: SosTokensRow, tap: Tap) {
  const { deps, now } = before.context;
  // A fired guard is referenced by its old raid; create a fresh record when re-arming.
  const guardId = deps.ids.next();
  const guardAccountId = 'account' in tap ? tap.account.id : null;
  const installed = guardAccountId !== null && (await tx.find('push_devices', {
    account_id: guardAccountId, revoked_at: null,
  }, { limit: 1 })).length > 0;
  if (guardAccountId && (await tx.find('standing_guards', {
    defender_id: entry.defender_id, guard_account_id: guardAccountId, fired_raid_id: null,
  }, { gt: { expires_at: now }, limit: 1 })).length) unavailableSos();
  armStandingGuard(before, entry.defender_id, { id: guardId, installed }, now, true);
  await tx.insert('standing_guards', {
    id: guardId, defender_id: entry.defender_id, guard_account_id: guardAccountId, token_id: entry.id,
    installed, armed_at: now, expires_at: now + tokenLifetime,
  });
  if (entry.expires_at < now + tokenLifetime) await tx.update('sos_tokens', entry.id, { expires_at: now + tokenLifetime });
  const defender = before.context.accountRows.get(entry.defender_id)!;
  await writeTelemetry(tx, deps.ids, 'app', {
    account_id: defender.id, cohort_id: defender.cohort_id, ts_ms: now, config_version: deps.config.configVersion,
    tx_id: deps.ids.next(), event: 'standing_guard_armed', properties: { guard_id: guardId }, balance_delta: [],
  });
  deferEvent(tx, deps.clock, { accountId: defender.id, topic: 'raid.guard-armed', payload: { guardId } });
  return { guardId, expiresAtMs: now + tokenLifetime };
}

export async function tapSos(deps: AppDeps, token: string, tap: Tap, arm = false) {
  const original = await deps.store.read(tx => findToken(tx, deps, token));
  if (!original) unavailableSos();
  if (!('account' in tap)) await sosNetworkRecorder(deps).wait(original.defender_id);
  if (original.raid_id !== null) await refreshRaid(deps, original.raid_id, original.defender_id, 'defender');
  return deps.store.transaction(async tx => {
    const extra = 'account' in tap ? [tap.account.id] : [];
    const { accounts } = await lockRaidScope(tx, [original.defender_id], [], extra);
    const entry = await tx.get('sos_tokens', original.id, { forUpdate: true });
    const now = deps.clock.now();
    if (!entry || entry.expires_at <= now) unavailableSos();
    await requireSeason(tx, now);
    const defender = accounts.get(entry.defender_id)!;
    if (defender.ejected_at !== null || defender.deleted_at !== null) unavailableSos();
    let evidence: RaidSosVerification;
    let tapId: string | undefined;
    if ('account' in tap) {
      const friend = accounts.get(tap.account.id)!;
      if (await isBlocked(tx, defender.id, friend.id)) unavailableSos();
      evidence = { kind: 'app', account: friend.id, linkedToDefender: linkedAccounts(defender, friend) };
    } else {
      const cookieId = verifySigned(deps, 'sos-cookie', tap.cookie);
      const hold = verifySigned(deps, 'sos-hold', tap.nonce);
      if (!cookieId || !hold || tap.network.asn === null) unavailableSos();
      const [attempt] = await tx.find('sos_web_taps', {
        token_id: entry.id, cookie_hash: sign(deps, 'sos-cookie-lookup', cookieId),
      }, { limit: 1 });
      if (!attempt || attempt.tapped_at !== null || hold !== JSON.stringify([attempt.id, attempt.hold_start_at]) ||
          attempt.ip_hash !== tap.network.ipHash || attempt.asn !== tap.network.asn ||
          now - attempt.hold_start_at >= provisional.sosVerification.holdExpiryMs) unavailableSos();
      evidence = {
        kind: 'web', heldMs: now - attempt.hold_start_at, firstPartyCookie: true, rateLimitPassed: true,
        ...await distinctNetwork(tx, entry, tap.network, now),
      };
      tapId = attempt.id;
    }
    if (!verifyRaidSos(entry.defender_id, evidence)) unavailableSos();
    const raid = entry.raid_id === null ? undefined : await tx.get('raids', entry.raid_id);
    const before = await loadRaidSlice(tx, deps, [entry.defender_id], raid ? [raid.plant_id] : [], now);
    let guard: Awaited<ReturnType<typeof installGuard>> | undefined;
    if (arm || !raid) {
      if (raid) unavailableSos();
      guard = await installGuard(tx, before, entry, tap);
    } else {
      const current = before.raids[raid.id];
      if (current?.status === 'LOCKED' && current.extended && now < current.commitAt) {
        throw new HttpError(409, 'SOS_ALREADY_EXTENDED', 'This raid has already been delayed.');
      }
      await saveRaidSlice(tx, before, reinforceRaid(before, raid.id, evidence, entry.expires_at, now), { sosTokenId: entry.id });
    }
    if (tapId && evidence.kind === 'web') {
      await tx.update('sos_web_taps', tapId, { held_ms: evidence.heldMs, tapped_at: now, verified: true });
      await writeTelemetry(tx, deps.ids, 'web', {
        anon_web_id: tapId, ts_ms: now, share_code: entry.id, artifact_type: 'sos', channel: 'web',
        event: 'web_reinforce_tap', properties: { verified: true },
      });
    }
    const info = await sosPageView(tx, deps, token);
    return {
      ...info,
      page: info.state,
      serverNowMs: now,
      expiresAtMs: info.expiresAtMs ?? now,
      verified: true,
      ...(guard ? { guard, guardArmed: true } : {}),
      ...(info.state === 'raided' ? { revengeAssist: true } : {}),
    };
  });
}

async function sweepRaids(deps: AppDeps) {
  const now = deps.clock.now();
  const due = await deps.store.read(async tx => [
    ...await tx.find('raids', { state: 'LOCKED' }, { lte: { commit_at: now }, limit: 100 }),
    ...await tx.find('raids', { state: 'COMMITTED', game_started_at: null }, {
      lte: { commit_at: now - RAID.playWindowMinutes * 60_000 }, limit: 100,
    }),
    ...await tx.find('raids', { state: 'COMMITTED' }, {
      lte: { game_started_at: now - RAID.miniGameSeconds * 1_000 }, limit: 100,
    }),
  ]);
  for (const row of due.sort((a, b) => raidDeadline(a) - raidDeadline(b) || a.id.localeCompare(b.id))) {
    if (row.state === 'COMMITTED' && raidDeadline(row) > now) continue;
    const plant = await deps.store.read(tx => tx.get('plants', row.plant_id));
    if (plant) await refreshDefender(deps, plant);
  }
  const npc = await deps.store.read(async tx => [
    ...await tx.find('npc_raid_sessions', { resolved_at: null, game_started_at: null }, {
      lte: { commit_at: now - RAID.playWindowMinutes * 60_000 }, limit: 100,
    }),
    ...await tx.find('npc_raid_sessions', { resolved_at: null }, {
      lte: { game_started_at: now - RAID.miniGameSeconds * 1_000 }, limit: 100,
    }),
  ]);
  for (const raid of npc) {
    if (raidDeadline(raid) <= now) await settleNpcDeadline(deps, raid);
  }
  const receipts = await deps.store.read(tx => tx.find('revenge_receipts', { consumed_at: null, expired_at: null }, {
    lte: { hard_expires_at: now }, orderBy: [['hard_expires_at', 'asc']], limit: 100,
  }));
  for (const receipt of receipts) {
    await deps.store.transaction(async tx => {
      await lockRaidScope(tx, [receipt.attacker_id, receipt.recipient_id]);
      const live = await tx.get('revenge_receipts', receipt.id);
      if (!live || live.consumed_at !== null || live.expired_at !== null) return;
      const attached = await tx.find('raids', { revenge_receipt_id: live.id });
      if (!attached.some(pendingRaid)) await tx.update('revenge_receipts', live.id, { expired_at: live.hard_expires_at });
    });
  }
}

async function settleNpcDeadline(deps: AppDeps, raid: { id: string; account_id: string }) {
  await deps.store.transaction(async tx => {
    const { accounts } = await lockRaidScope(tx, [raid.account_id]);
    const live = await tx.get('npc_raid_sessions', raid.id, { forUpdate: true });
    if (live && live.resolved_at === null && raidDeadline(live) <= deps.clock.now()) {
      await updateNpcRaid(tx, deps, accounts.get(raid.account_id)!, raid.id, 'resolve');
    }
  });
}
export const raidJobs: readonly PeriodicJob[] = [
  { name: 'raid-sweep', intervalMs: 1_000, run: sweepRaids },
  { name: 'raid-sos-network-prune', intervalMs: 1_000, run: pruneSosNetworks },
];

