import {
  commitRaid, expireRevengeReceipts, RAID, raidBeacon, raidGuardSignals, raidLocks,
  resolveRaid, revengeValid, settleRaidFruit, spendableSuncoins, utcDay,
} from '@bloomshock/engine';
import type {
  BeaconInput, Raid, RaidAccount, RaidDay, RaidFruit, RaidPact, RaidResult, RaidState, RevengeReceipt, TerminalState,
} from '@bloomshock/engine';
import { deferEvent } from '../deferred-events.js';
import { appendJob } from '../events.js';
import { provisional } from '../game-config.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { AccountsRow, PlantsRow, RaidsRow, Reader, RowPatch, StandingGuardsRow, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { applyPostings, lockEconomyAccounts } from './wallet.js';
import { currentSeason } from './seasons.js';

export const hourMs = 3_600_000;
export const dayMs = 24 * hourMs;
const dayKey = (accountId: string, day: number) => JSON.stringify([accountId, day]);
const terminalByState = { HARVEST: 'harvest', SHATTER: 'shatter', PRESERVE: 'preserve', GRAFT: 'graft' } as const;
const stateByTerminal = { harvest: 'HARVEST', shatter: 'SHATTER', preserve: 'PRESERVE', graft: 'GRAFT' } as const;
export const pendingRaid = (raid: RaidsRow) => raid.state === 'LOCKED' || raid.state === 'COMMITTED';

export function beaconClock(account: AccountsRow): BeaconInput {
  return { quiet: {
    startMinute: account.quiet_start_minute, durationMinutes: account.quiet_duration_minutes,
    ...(account.quiet_edited_at === null ? {} : { editedAt: account.quiet_edited_at }),
  }, offsetMinutes: account.quiet_offset_minutes };
}

export function raidFruit(row: PlantsRow, overnight = row.overnight_risk_hold): RaidFruit {
  const terminal = row.state in terminalByState ? terminalByState[row.state as keyof typeof terminalByState] : undefined;
  return {
    owner: row.account_id, bedId: row.bed_id, stacks: row.strikes.length,
    ...(row.provenance === 'ordinary' ? {} : { privateGarden: true }),
    suncoins: spendableSuncoins(row.base_value, row.strikes.length, row.good_reactions, row.weight_grams),
    releasedTransfers: row.cumulative_transfers, overnight, hazardBonus: row.hazard_bonus,
    ...(row.cloak_until === null ? {} : { cloakUntil: row.cloak_until }),
    ...(terminal ? { terminal } : {}),
  };
}

export async function raidAccount(tx: Reader, account: AccountsRow, now: number, chargesAt = now): Promise<RaidAccount> {
  const id = account.id;
  const [wallet, sister, former, guards, [poster]] = await Promise.all([
    tx.get('wallets', id), tx.find('sister_row_invites', { account_id: id }),
    tx.find('guild_members', { account_id: id }, { gt: { left_at: now - RAID.exGuildHours * hourMs } }),
    tx.find('standing_guards', { defender_id: id, fired_raid_id: null }, {
      gt: { expires_at: now }, orderBy: [['armed_at', 'asc']],
    }),
    tx.find('wanted_posters', { oathbreaker_id: id }, { gt: { expires_at: now }, orderBy: [['expires_at', 'desc']], limit: 1 }),
  ]);
  if (!wallet) throw new StoreError('missing');
  const formerGuilds: Record<string, number> = Object.create(null);
  for (const item of former) if (item.left_at !== null) {
    formerGuilds[item.guild_id] = Math.max(formerGuilds[item.guild_id] ?? 0, item.left_at);
  }
  return {
    balance: wallet.suncoins, charges: (account.raid_charge_day ?? -1) >= utcDay(chargesAt) ? account.raid_charges : provisional.dailyRaidCharges,
    shields: account.shield_charges, voluntaryHold: account.first_voluntary_hold_at !== null,
    ...(account.last_shield_earned_at === null ? {} : { lastShieldEarned: account.last_shield_earned_at }),
    ...(account.last_shield_activated_at === null ? {} : { lastShieldActivated: account.last_shield_activated_at }),
    ...(account.immunity_until === null ? {} : { immunityUntil: account.immunity_until }),
    ...(account.onboarding_immunity_until === null ? {} : { onboardingImmunityUntil: account.onboarding_immunity_until }),
    ...(account.row_id === null ? {} : { row: account.row_id }),
    ...(account.guild_id === null ? {} : { guild: account.guild_id }),
    ...(account.lantern_bed_id === null ? {} : { lanternBedId: account.lantern_bed_id }),
    ...(poster ? { brandedUntil: poster.expires_at } : {}),
    guards: guards.map(guardView), formerGuilds, sisterInviteRows: sister.map(row => row.row_id),
  };
}

const guardView = (guard: StandingGuardsRow) => ({ id: guard.id, installed: guard.installed, armedAt: guard.armed_at });

export async function readRaid(tx: Reader, row: RaidsRow, details = true): Promise<Raid> {
  const [guard] = details && row.extended ? await tx.find('standing_guards', { fired_raid_id: row.id }, { limit: 1 }) : [];
  const base = {
    id: row.id, attacker: row.attacker_id, defender: row.defender_id, fruitId: row.plant_id,
    baseReserve: row.base_reserve, lanternEscrow: row.lantern_escrow, commitAt: row.commit_at,
    extended: row.extended, window: row.quiet_window_at, randomMatch: row.random_match,
    ...(guard ? { guard: guardView(guard) } : {}),
    ...(row.trap_slot === null ? {} : { trapSlot: row.trap_slot }),
    ...(row.revenge_receipt_id === null ? {} : { revenge: row.revenge_receipt_id }),
  };
  switch (row.state) {
    case 'LOCKED':
      return { ...base, status: 'LOCKED' };
    case 'COMMITTED': {
      if (!details || row.game_started_at === null) return { ...base, status: 'COMMITTED' };
      const [vines, cuts] = await Promise.all([
        tx.find('raid_vines', { raid_id: row.id }, { orderBy: [['slot', 'asc']] }),
        tx.find('raid_cuts', { raid_id: row.id }, { orderBy: [['cut_number', 'asc']] }),
      ]);
      return { ...base, status: 'COMMITTED', game: {
        startAt: row.game_started_at, vines: vines.map(({ kind, tell }) => ({ kind, tell })), cuts: cuts.map(cut => cut.slot),
      } };
    }
    case 'CANCELLED':
      return { ...base, status: 'CANCELLED', reason: row.cancellation_reason! };
    case 'RESOLVED': {
      const cuts = details && (row.successful || row.trapped)
        ? await tx.find('raid_cuts', { raid_id: row.id }, { orderBy: [['cut_number', 'asc']] }) : undefined;
      return {
        ...base, status: 'RESOLVED', resolvedAt: row.resolved_at!, immediate: row.immediate_transfer, claim: row.escrow_claim,
        claimState: row.claim_state!, successful: row.successful,
        ...(cuts ? { replay: { seconds: RAID.replaySeconds, cuts: cuts.map(cut => cut.slot), trapped: row.trapped } } : {}),
      };
    }
  }
}

interface RaidSlice extends RaidState {
  readonly context: {
    readonly deps: AppDeps;
    readonly now: number;
    readonly rows: ReadonlyMap<string, RaidsRow>;
    readonly plants: ReadonlyMap<string, PlantsRow>;
    readonly accountRows: ReadonlyMap<string, AccountsRow>;
    readonly seasonId: string | null;
  };
}

export async function loadRaidSlice(
  tx: Reader, deps: AppDeps, accountIds: Iterable<string>, fruitIds: Iterable<string>, now = deps.clock.now(),
  ledgerTimes: readonly number[] = [],
): Promise<RaidSlice> {
  const accounts = new Map<string, AccountsRow>();
  const plants = new Map<string, PlantsRow>();
  const selectedFruits = new Set(fruitIds);
  const rows = new Map<string, RaidsRow>();
  const receiptRows = new Map<string, Awaited<ReturnType<typeof getReceipts>>[number]>();
  const pactRows = new Map<string, RaidPact>();
  const pendingAssists: Record<string, true> = Object.create(null);

  const saveRows = (items: readonly RaidsRow[]) => items.forEach(row => rows.set(row.id, row));
  const readPlant = async (id: string) => {
    const plant = await tx.get('plants', id);
    if (plant) plants.set(id, plant);
  };
  const receiptWindow = { gt: { hard_expires_at: now } };
  const getReceipts = (id: string) => tx.find('revenge_receipts', { attacker_id: id, consumed_at: null, expired_at: null }, receiptWindow);
  for (const id of selectedFruits) {
    await readPlant(id);
    saveRows(await tx.find('raids', { plant_id: id }));
  }

  for (const id of new Set([...accountIds, ...Array.from(plants.values(), row => row.account_id)])) {
    const historyStart = now - Math.max(RAID.pairCooldownHours, RAID.quietHours.maxHours) * hourMs;
    const [account, inbound, outgoing, incomingHits, outgoingHits, issued, received, memberships] = await Promise.all([
      tx.get('accounts', id),
      Promise.all((['LOCKED', 'COMMITTED'] as const).map(state => tx.find('raids', { defender_id: id, state }))),
      Promise.all((['LOCKED', 'COMMITTED'] as const).map(state => tx.find('raids', { attacker_id: id, state }))),
      tx.find('raids', { defender_id: id, state: 'RESOLVED' }, { gt: { resolved_at: historyStart } }),
      tx.find('raids', { attacker_id: id, state: 'RESOLVED' }, { gt: { resolved_at: historyStart } }),
      getReceipts(id),
      tx.find('revenge_receipts', { recipient_id: id, consumed_at: null, expired_at: null }, receiptWindow),
      tx.find('pact_members', { account_id: id }),
    ]);
    if (!account) throw new StoreError('missing');
    accounts.set(id, account);
    saveRows([...inbound.flat(), ...outgoing.flat(), ...incomingHits, ...outgoingHits]);
    for (const receipt of [...issued, ...received]) receiptRows.set(receipt.id, receipt);
    for (const membership of memberships) {
      if (pactRows.has(membership.pact_id)) continue;
      const pact = await tx.get('pacts', membership.pact_id);
      if (!pact || pact.cooldown_until <= now) continue;
      const [a, b] = await tx.find('pact_members', { pact_id: pact.id });
      if (a && b) pactRows.set(pact.id, { members: [a.account_id, b.account_id], startAt: pact.starts_at, endAt: pact.broken_at ?? pact.ends_at });
    }
  }

  // Existing claims can pay an older attacker; a terminal or advancing raid needs that wallet.
  for (const row of rows.values()) {
    if (pendingRaid(row) && row.revenge_receipt_id && !receiptRows.has(row.revenge_receipt_id)) {
      const receipt = await tx.get('revenge_receipts', row.revenge_receipt_id);
      if (receipt) receiptRows.set(receipt.id, receipt);
    }
    if (!plants.has(row.plant_id) || (!pendingRaid(row) && row.claim_state !== 'pending')) continue;
    for (const id of [row.attacker_id, row.defender_id]) {
      if (!accounts.has(id)) {
        const account = await tx.get('accounts', id);
        if (!account) throw new StoreError('missing');
        accounts.set(id, account);
      }
    }
  }

  for (const receipt of receiptRows.values()) {
    if (receipt.next_beacon_plant_id && !plants.has(receipt.next_beacon_plant_id)) await readPlant(receipt.next_beacon_plant_id);
  }

  const daySet = new Set([now, ...ledgerTimes].map(utcDay));
  for (const row of rows.values()) {
    if (!pendingRaid(row)) continue;
    const deadline = raidDeadline(row);
    if (deadline <= now) daySet.add(utcDay(deadline));
  }
  const daily: Record<string, RaidDay> = Object.create(null);
  for (const id of accounts.keys()) {
    for (const day of daySet) {
      const [allowance, extensions] = await Promise.all([
        tx.get('raid_daily_allowances', { account_id: id, day }), tx.find('sos_ledger', { defender_id: id, day }),
      ]);
      daily[dayKey(id, day)] = {
        used: allowance?.used ?? 0, rewarded: allowance?.rewarded ?? 0, npc: allowance?.npc ?? 0,
        pact: allowance?.pact ?? 0, sos: extensions.length,
      };
    }
  }

  const receipts: Record<string, RevengeReceipt> = Object.create(null);
  for (const [id, row] of receiptRows) {
    receipts[id] = {
      attacker: row.attacker_id, recipient: row.recipient_id, issuedAt: row.issued_at,
      ...(row.next_beacon_at === null ? {} : { nextBeaconAt: row.next_beacon_at }),
      ...(row.next_beacon_plant_id === null ? {} : { nextBeaconFruitId: row.next_beacon_plant_id }),
      ...(row.consumed_at === null ? {} : { consumed: true }),
      ...(row.expired_at === null ? {} : { expired: true }),
      ...(row.assist ? { assist: true } : {}),
    };
  }
  const raids = await Promise.all(Array.from(rows.values(), async row => {
    if (row.pending_assist) pendingAssists[row.id] = true;
    return [row.id, await readRaid(tx, row, selectedFruits.has(row.plant_id))] as const;
  }));
  const season = await currentSeason(tx, now);
  const state: RaidSlice = {
    context: { deps, now, rows, plants, accountRows: accounts, seasonId: season?.id ?? null },
    accounts: Object.fromEntries(await Promise.all(Array.from(accounts, async ([id, row]) => [id, await raidAccount(tx, row, now)] as const))),
    raids: Object.fromEntries(raids), daily, receipts, pendingAssists, pacts: Object.fromEntries(pactRows),
    fruits: Object.fromEntries(await Promise.all(Array.from(plants, async ([id, plant]) => {
      const bed = await tx.get('beds', plant.bed_id);
      return [id, raidFruit(plant, plant.overnight_risk_hold || bed?.overnight_risk_hold === true)] as const;
    }))),
  };
  return { ...state, receipts: expireRevengeReceipts(state, now).receipts };
}

export function raidDeadline(row: Pick<RaidsRow, 'commit_at' | 'game_started_at'>): number {
  return row.game_started_at === null ? row.commit_at + RAID.playWindowMinutes * 60_000 : row.game_started_at + RAID.miniGameSeconds * 1000;
}

export async function notifyRaid(tx: Transaction, deps: AppDeps, accountId: string, raidId: string, event: 'raid_inbound_triggered' | 'raid_settled' | 'sos_fired' | 'revenge_completed') {
  const account = await tx.get('accounts', accountId);
  if (!account) throw new StoreError('missing');
  await writeTelemetry(tx, deps.ids, 'app', {
    account_id: accountId, cohort_id: account.cohort_id, ts_ms: deps.clock.now(), config_version: deps.config.configVersion,
    tx_id: deps.ids.next(), event, properties: { raid_id: raidId }, balance_delta: [],
  });
}

interface SaveOptions {
  readonly sosTokenId?: string;
  readonly cut?: { readonly raidId: string; readonly slot: number; readonly number: number };
}

export async function saveRaidSlice(tx: Transaction, before: RaidSlice, after: RaidState, options: SaveOptions = {}): Promise<void> {
  const { deps, now, rows, accountRows, plants, seasonId } = before.context;
  for (const [id, account] of Object.entries(after.accounts)) {
    const old = before.accounts[id]!;
    if (old.charges !== account.charges || old.shields !== account.shields || old.lastShieldEarned !== account.lastShieldEarned ||
        old.lastShieldActivated !== account.lastShieldActivated || old.immunityUntil !== account.immunityUntil) {
      const row = accountRows.get(id)!;
      const chargeDay = Math.max(utcDay(now), row.raid_charge_day ?? -1);
      const pastRefunds = Object.values(after.raids).filter(raid => raid.attacker === id && raid.status === 'CANCELLED' &&
        before.raids[raid.id]?.status === 'LOCKED' && utcDay(rows.get(raid.id)!.locked_at) !== chargeDay).length;
      const chargesChanged = old.charges !== account.charges - pastRefunds;
      await tx.update('accounts', id, {
        raid_charges: chargesChanged ? account.charges - pastRefunds : row.raid_charges,
        raid_charge_day: chargesChanged ? chargeDay : row.raid_charge_day,
        shield_charges: account.shields, last_shield_earned_at: account.lastShieldEarned ?? null,
        last_shield_activated_at: account.lastShieldActivated ?? null, immunity_until: account.immunityUntil ?? null,
      });
    }
  }

  for (const [id, raid] of Object.entries(after.raids)) {
    const old = before.raids[id];
    const pending = !!after.pendingAssists?.[id];
    if (raid === old && pending === !!rows.get(id)?.pending_assist) continue;
    const patch: RowPatch<'raids'> = {
      state: raid.status, commit_at: raid.commitAt, extended: raid.extended, pending_assist: pending,
    };
    if (!old) {
      await tx.insert('raids', {
        id, attacker_id: raid.attacker, defender_id: raid.defender, plant_id: raid.fruitId, locked_at: now,
        commit_at: raid.commitAt, state: raid.status, base_reserve: raid.baseReserve, lantern_escrow: raid.lanternEscrow,
        random_match: raid.randomMatch, quiet_window_at: raid.window, extended: raid.extended,
        trap_slot: raid.trapSlot ?? null, revenge_receipt_id: raid.revenge ?? null, season_id: seasonId,
      });
      deferEvent(tx, deps.clock, { accountId: raid.defender, topic: 'raid.inbound', payload: { raidId: id, commitAt: raid.commitAt } });
      await appendJob(tx, deps, { topic: 'push.raid-inbound', payload: { accountId: raid.defender, raidId: id }, dedupeKey: 'raid-inbound:' + id });
      await notifyRaid(tx, deps, raid.defender, id, 'raid_inbound_triggered');
    } else {
      if (raid.status === 'CANCELLED') Object.assign(patch, { cancelled_at: now, cancellation_reason: raid.reason });
      if (raid.status === 'RESOLVED') Object.assign(patch, {
        resolved_at: raid.resolvedAt, immediate_transfer: raid.immediate, escrow_claim: raid.claim, claim_state: raid.claimState,
        successful: raid.successful, trapped: raid.replay?.trapped ?? false,
      });
      if (raid.status === 'COMMITTED' && raid.game && (old.status !== 'COMMITTED' || !old.game)) {
        patch.game_started_at = raid.game.startAt;
        for (const [slot, vine] of raid.game.vines.entries()) await tx.insert('raid_vines', { raid_id: id, slot, ...vine });
      }
      await tx.update('raids', id, patch);
    }
    if (options.cut?.raidId === id) {
      await tx.insert('raid_cuts', { raid_id: id, cut_number: options.cut.number, slot: options.cut.slot, cut_at: now });
    }
    if (raid.extended && !old?.extended) {
      const day = utcDay(now);
      const guard = raid.guard ? await tx.get('standing_guards', raid.guard.id) : undefined;
      await tx.insert('sos_ledger', {
        raid_id: id, defender_id: raid.defender, day, day_slot: after.daily[dayKey(raid.defender, day)]!.sos,
        extended_at: now, guard_id: raid.guard?.id ?? null, token_id: options.sosTokenId ?? guard?.token_id ?? null,
      });
      if (guard) {
        await tx.update('standing_guards', guard.id, { fired_raid_id: id });
        if (guard.token_id !== null) await tx.update('sos_tokens', guard.token_id, { raid_id: id });
        const defender = accountRows.get(raid.defender)!;
        await writeTelemetry(tx, deps.ids, 'app', {
          account_id: defender.id, cohort_id: defender.cohort_id, ts_ms: now, config_version: deps.config.configVersion,
          tx_id: deps.ids.next(), event: 'standing_guard_fired', properties: { raid_id: id, guard_id: guard.id }, balance_delta: [],
        });
      }
      if (old) deferEvent(tx, deps.clock, { accountId: raid.defender, topic: 'raid.extended', payload: { raidId: id, commitAt: raid.commitAt } });
      await notifyRaid(tx, deps, raid.defender, id, 'sos_fired');
    }
    if (raid.status === 'RESOLVED' && old?.status !== 'RESOLVED') {
      if (!raid.revenge) {
        const [first_id, second_id] = [raid.attacker, raid.defender].sort() as [string, string];
        const key = { first_id, second_id };
        const pair = await tx.get('raid_pairs', key);
        if (!pair) await tx.insert('raid_pairs', { ...key, last_completed_at: raid.resolvedAt, raid_id: id });
        else if (pair.last_completed_at < raid.resolvedAt) await tx.update('raid_pairs', key, { last_completed_at: raid.resolvedAt, raid_id: id });
      }
      for (const accountId of [raid.defender, raid.attacker]) {
        deferEvent(tx, deps.clock, { accountId, topic: 'raid.resolved', payload: {
          raidId: id, replay: raid.replay ?? null,
          ...(raid.revenge && after.receipts[raid.revenge]?.assist ? { revengeAssist: true } : {}),
        } });
      }
      await notifyRaid(tx, deps, raid.defender, id, 'raid_settled');
      if (raid.revenge) await notifyRaid(tx, deps, raid.attacker, id, 'revenge_completed');
    }
    if (raid.status === 'CANCELLED' && old?.status !== 'CANCELLED') {
      for (const accountId of [raid.defender, raid.attacker]) {
        deferEvent(tx, deps.clock, { accountId, topic: 'raid.cancelled', payload: { raidId: id, reason: raid.reason } });
      }
    }
    if (raid.guard) {
      const guard = await tx.get('standing_guards', raid.guard.id);
      const signals = raidGuardSignals(raid).filter(signal => !old || !raidGuardSignals(old).includes(signal));
      for (const signal of signals) {
        await appendJob(tx, deps, {
          topic: 'push.standing-guard',
          payload: { accountId: guard?.guard_account_id ?? null, raidId: id, signal },
          dedupeKey: ['raid-guard', id, signal].join(':'),
        });
      }
    }
  }

  for (const [key, ledger] of Object.entries(after.daily)) {
    const old = before.daily[key];
    if (old && old.used === ledger.used && old.rewarded === ledger.rewarded && old.npc === ledger.npc && old.pact === ledger.pact) continue;
    const parts: unknown = JSON.parse(key);
    if (!Array.isArray(parts) || typeof parts[0] !== 'string' || typeof parts[1] !== 'number') throw new StoreError('constraint');
    const id = { account_id: parts[0], day: parts[1] };
    const patch = { used: ledger.used, rewarded: ledger.rewarded, npc: ledger.npc, pact: ledger.pact };
    if (!await tx.insertIfAbsent('raid_daily_allowances', { ...id, ...patch })) await tx.update('raid_daily_allowances', id, patch);
  }

  for (const [id, receipt] of Object.entries(after.receipts)) {
    const old = before.receipts[id];
    if (receipt === old && !receipt.expired) continue;
    if (!old) {
      const raid = after.raids[id];
      if (raid?.status !== 'RESOLVED') throw new StoreError('constraint');
      await tx.insert('loss_receipts', {
        raid_id: id, attacker_id: receipt.attacker, defender_id: receipt.recipient, immediate_transfer: raid.immediate,
        escrow_claim: raid.claim, created_at: receipt.issuedAt, season_id: rows.get(id)?.season_id ?? seasonId,
      });
      await tx.insert('revenge_receipts', {
        id, loss_raid_id: id, attacker_id: receipt.attacker, recipient_id: receipt.recipient, issued_at: receipt.issuedAt,
        expires_at: receipt.issuedAt + RAID.revenge.validHours * hourMs,
        hard_expires_at: receipt.issuedAt + RAID.revenge.nextBeaconMaxDays * dayMs, assist: receipt.assist ?? false,
      });
    } else {
      const patch: RowPatch<'revenge_receipts'> = {};
      if (receipt.nextBeaconAt !== old.nextBeaconAt) {
        patch.next_beacon_at = receipt.nextBeaconAt ?? null;
        patch.next_beacon_plant_id = receipt.nextBeaconFruitId ?? null;
      }
      if (receipt.consumed && !old.consumed) {
        const use = Object.values(after.raids).find(raid => raid.revenge === id && raid.status === 'RESOLVED');
        patch.consumed_at = use?.status === 'RESOLVED' ? use.resolvedAt : now;
      }
      if (receipt.assist && !old.assist) patch.assist = true;
      if (receipt.expired) {
        const stored = await tx.get('revenge_receipts', id);
        if (stored?.expired_at === null && stored.consumed_at === null) patch.expired_at = now;
      }
      if (Object.keys(patch).length) await tx.update('revenge_receipts', id, patch);
    }
  }

  for (const [id, pact] of Object.entries(after.pacts ?? {})) {
    const old = before.pacts?.[id];
    if (old === pact) continue;
    if (!old) {
      const [a, b] = pact.members;
      for (const account_id of [a, b]) {
        for (const membership of await tx.find('pact_members', { account_id, released_at: null })) {
          await tx.update('pact_members', { pact_id: membership.pact_id, account_id }, { released_at: now });
        }
      }
      await tx.insert('pacts', { id, starts_at: pact.startAt, ends_at: pact.endAt, cooldown_until: pact.endAt + RAID.pact.cooldownDays * dayMs });
      for (const account_id of [a, b]) {
        await tx.insert('pact_members', { pact_id: id, account_id });
        deferEvent(tx, deps.clock, { accountId: account_id, topic: 'raid.pact-created', payload: { pactId: id, endsAtMs: pact.endAt } });
      }
    } else {
      const breaker = pact.members.find(account => !!after.wanted?.[account]);
      const wanted = breaker && after.wanted?.[breaker];
      if (!breaker || !wanted) throw new StoreError('constraint');
      await tx.update('pacts', id, { broken_at: now, broken_by_id: breaker, cooldown_until: now + RAID.pact.cooldownDays * dayMs });
      for (const account_id of pact.members) {
        await tx.update('pact_members', { pact_id: id, account_id }, { released_at: now });
        deferEvent(tx, deps.clock, { accountId: account_id, topic: 'raid.pact-broken', payload: { pactId: id } });
      }
      await tx.insert('wanted_posters', { id: deps.ids.next(), oathbreaker_id: breaker, pact_id: id, created_at: now, expires_at: wanted.until, bounty: wanted.bounty });
      const offender = accountRows.get(breaker)!;
      await writeTelemetry(tx, deps.ids, 'app', {
        account_id: breaker, cohort_id: offender.cohort_id, ts_ms: now, config_version: deps.config.configVersion,
        tx_id: deps.ids.next(), event: 'pact_broken', properties: { pact_id: id }, balance_delta: [],
      });
    }
  }

  for (const [id, row] of plants) {
    const fruit = after.fruits[id]!;
    const relevant = Object.values(after.raids).filter(raid => raid.fruitId === id);
    if (fruit === before.fruits[id] && !relevant.some(raid => raid !== before.raids[raid.id])) continue;
    const locked = relevant.find(raid => raid.status === 'LOCKED' || raid.status === 'COMMITTED');
    const flags = locked && raidLocks(locked, now);
    const state = fruit.terminal ? stateByTerminal[fruit.terminal] : locked?.status === 'COMMITTED' ? 'COMMITTED' :
      locked?.status === 'LOCKED' ? 'LOCKED' : 'GROWING';
    const escrowClaim = relevant.reduce((total, raid) => total + (raid.status === 'RESOLVED' && raid.claimState === 'pending' ? raid.claim : 0), 0);
    await tx.update('plants', row.id, {
      state, terminal_at: fruit.terminal ? row.terminal_at ?? now : null, cumulative_transfers: fruit.releasedTransfers,
      escrow_claim: escrowClaim, lantern_escrow: locked?.lanternEscrow ?? 0, hazard_bonus: fruit.hazardBonus ?? false,
      harvest_disabled: flags ? flags.harvestDisabled : false, weather_frozen: flags ? flags.weatherFrozen : false,
    });
  }
}

export async function applyRaidResult(tx: Transaction, before: RaidSlice, result: RaidResult, reason: string, options?: SaveOptions) {
  await applyPostings(tx, { txId: before.context.deps.ids.next(), nowMs: before.context.now, reason }, result.postings);
  await saveRaidSlice(tx, before, result.state, options);
}

async function scopedRaids(tx: Reader, accounts: Iterable<string>, plants: Iterable<string>): Promise<RaidsRow[]> {
  const rows = new Map<string, RaidsRow>();
  for (const id of new Set(accounts)) {
    for (const state of ['LOCKED', 'COMMITTED'] as const) {
      for (const row of await tx.find('raids', { attacker_id: id, state })) rows.set(row.id, row);
      for (const row of await tx.find('raids', { defender_id: id, state })) rows.set(row.id, row);
    }
  }
  for (const id of new Set(plants)) {
    for (const row of await tx.find('raids', { plant_id: id })) {
      if (pendingRaid(row) || row.claim_state === 'pending') rows.set(row.id, row);
    }
  }
  return [...rows.values()];
}

/** Call before locking any plants. A concurrent new participant requires a fresh lock-order pass. */
export async function lockRaidScope(
  tx: Transaction, accountIds: Iterable<string>, fruitIds: Iterable<string> = [], extraAccountIds: Iterable<string> = [],
  lockBedsFor?: string,
) {
  const roots = [...accountIds];
  const fruits = [...fruitIds];
  const firstPass = await scopedRaids(tx, roots, fruits);
  const ids = new Set([...roots, ...extraAccountIds, ...firstPass.flatMap(row => [row.attacker_id, row.defender_id])]);
  for (const id of fruits) {
    const plant = await tx.get('plants', id);
    if (plant) ids.add(plant.account_id);
  }
  const { accounts } = await lockEconomyAccounts(tx, ids);
  const live = await scopedRaids(tx, roots, fruits);
  if (live.some(row => !ids.has(row.attacker_id) || !ids.has(row.defender_id))) {
    throw Object.assign(new Error('Raid participants changed while acquiring account locks.'), { code: '40001' });
  }
  if (lockBedsFor !== undefined) {
    const beds = await tx.find('beds', { account_id: lockBedsFor });
    for (const id of beds.map(bed => bed.id).sort()) await tx.get('beds', id, { forUpdate: true });
  }
  for (const id of [...new Set([...fruits, ...live.map(row => row.plant_id)])].sort()) {
    await tx.get('plants', id, { forUpdate: true });
  }
  for (const id of live.map(row => row.id).sort()) await tx.get('raids', id, { forUpdate: true });
  return { accounts, raids: live };
}

export async function advanceRaids(tx: Transaction, deps: AppDeps, accountIds: Iterable<string>, fruitIds: Iterable<string> = []) {
  const roots = [...accountIds];
  const fruits = [...fruitIds];
  const now = deps.clock.now();
  const live = await scopedRaids(tx, roots, fruits);
  const belongsToDefense = (row: RaidsRow) => roots.includes(row.defender_id) || fruits.includes(row.plant_id);
  const due = live.filter(row => belongsToDefense(row) && pendingRaid(row) && (
    (row.state === 'LOCKED' && row.commit_at <= now) || raidDeadline(row) <= now
  ));
  if (!due.length) return;
  const scope = await lockRaidScope(tx, roots, fruits);
  const ordered = scope.raids.filter(row => belongsToDefense(row) && pendingRaid(row))
    .sort((a, b) => raidDeadline(a) - raidDeadline(b) || a.id.localeCompare(b.id));
  for (const row of ordered) {
    if (row.commit_at > now || (row.state === 'COMMITTED' && raidDeadline(row) > now)) continue;
    const slice = await loadRaidSlice(tx, deps, [row.attacker_id, row.defender_id], [row.plant_id], now);
    const committed = row.state === 'LOCKED' ? commitRaid(slice, row.id, now) : slice;
    if (raidDeadline(row) <= now) {
      await applyRaidResult(tx, slice, resolveRaid(committed, row.id, now), 'raid.timeout');
    } else await saveRaidSlice(tx, slice, committed);
  }
}

export async function settleFruitTerminal(tx: Transaction, deps: AppDeps, input: {
  plantRow: PlantsRow; terminal: TerminalState; fee?: number;
}) {
  const { plantRow, terminal, fee = 0 } = input;
  const now = deps.clock.now();
  const slice = await loadRaidSlice(tx, deps, [plantRow.account_id], [plantRow.id], now);
  // Weather resolves shatters against the pre-strike snapshot supplied by the garden.
  const fruit = raidFruit(plantRow);
  const state = { ...slice, fruits: { ...slice.fruits, [plantRow.id]: fruit } };
  const result = settleRaidFruit(state, plantRow.id, terminal, now, fee);
  await applyRaidResult(tx, slice, result, 'plant.' + terminal);
  return {
    plantRow: (await tx.get('plants', plantRow.id))!,
    postings: result.postings,
    suncoins: result.postings.filter(posting => posting.account === 'wallet:' + plantRow.account_id).reduce((sum, posting) => sum + posting.delta, 0),
  };
}

export async function noteTimedBeacons(tx: Transaction, ownerId: string, plants: Iterable<PlantsRow>, through: number,
  earliest = 0) {
  const rows = [...plants].filter(plant => (plant.kind === 'flora' || plant.kind === 'titan') &&
    (plant.state === 'GROWING' || plant.state === 'LOCKED') && plant.strikes.length >= RAID.lantern.beaconStacks);
  if (!rows.length) return;
  const receipts = await tx.find('revenge_receipts', {
    attacker_id: ownerId, consumed_at: null, expired_at: null, next_beacon_at: null,
  }, { gt: { hard_expires_at: through }, lte: { issued_at: through } });
  if (!receipts.length) return;
  const owner = await tx.get('accounts', ownerId);
  if (owner?.first_voluntary_hold_at == null) return;
  const account: RaidAccount = {
    balance: 0, charges: 0, shields: 0, voluntaryHold: true,
    ...(owner.immunity_until === null ? {} : { immunityUntil: owner.immunity_until }),
    ...(owner.onboarding_immunity_until === null ? {} : { onboardingImmunityUntil: owner.onboarding_immunity_until }),
    ...(owner.lantern_bed_id === null ? {} : { lanternBedId: owner.lantern_bed_id }),
  };
  const clock = beaconClock(owner);
  for (const receipt of receipts) {
    let first: { id: string; at: number } | undefined;
    for (const row of rows) {
      const fruit = raidFruit(row, row.overnight_risk_hold || (await tx.get('beds', row.bed_id))?.overnight_risk_hold === true);
      let at = Math.max(earliest, receipt.issued_at, row.ready_at, row.last_strike_at ?? row.planted_at,
        owner.first_voluntary_hold_at, owner.quiet_edited_at ?? 0, fruit.cloakUntil ?? 0, account.immunityUntil ?? 0,
        account.onboardingImmunityUntil ?? 0);
      if (at > through) continue;
      const initial = raidBeacon(account, fruit, clock, at);
      if (!initial.exposed && initial.overnightWindow !== null && !fruit.overnight) {
        at = initial.overnightWindow + clock.quiet.durationMinutes * 60_000;
      }
      if (at > through || at >= receipt.hard_expires_at || !raidBeacon(account, fruit, clock, at).exposed) continue;
      if (!first || at < first.at) first = { id: row.id, at };
    }
    if (first && revengeValid({ attacker: ownerId, recipient: receipt.recipient_id, issuedAt: receipt.issued_at }, first.at)) {
      await tx.update('revenge_receipts', receipt.id, { next_beacon_at: first.at, next_beacon_plant_id: first.id });
    }
  }
}

export async function noteBeacon(tx: Transaction, deps: AppDeps, plantRow: PlantsRow, at = deps.clock.now()) {
  await noteTimedBeacons(tx, plantRow.account_id, [plantRow], at, at);
}

