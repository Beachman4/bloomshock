import { createHash } from 'node:crypto';
import {
  buildGardenStormPayload, canonicalArtIdV1, isFlora, offlineStream, pieceCell, RAID, REACTIONS, replayOffline, resolveStorm, WEATHER,
} from '@bloomshock/engine';
import type {
  Board, BoardPiece, GardenStormPayload, LoginPrompt, OfflineEpoch, OfflineState, Plant, ReactionId, StormOptions,
  StormResult, TerminalState, Weather,
} from '@bloomshock/engine';
import { deferEvent } from '../deferred-events.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { AccountsRow, PlantsRow, Reader, RowPatch, Transaction, WeatherEpochsRow } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { recordDare } from './challenges.js';
import { collectDiscovery } from './discoveries.js';
import { geneOf } from './genetics.js';
import { presenceLeaseMs, presenceSince, wasOnline } from './presence.js';
import { progressAccountIds, recordVoluntaryHold } from './progress.js';
import { advanceRaids, lockRaidScope, noteBeacon, noteTimedBeacons, raidDeadline, settleFruitTerminal } from './raid-state.js';
import { reserveStormRack } from './storm-racks.js';
import { ensureWeatherEpoch, weatherEpochId, weatherEpochMs } from './weather.js';

const terminalStates = {
  HARVEST: 'harvest', SHATTER: 'shatter', PRESERVE: 'preserve', GRAFT: 'graft',
} as const;
const plantStates = {
  harvest: 'HARVEST', shatter: 'SHATTER', preserve: 'PRESERVE', graft: 'GRAFT',
} as const satisfies Record<TerminalState, PlantsRow['state']>;
const liveStates = ['GROWING', 'LOCKED', 'COMMITTED'] as const;

export function plantFromRow(row: PlantsRow): Plant {
  const terminal = row.state === 'GROWING' || row.state === 'LOCKED' || row.state === 'COMMITTED'
    ? undefined : terminalStates[row.state];
  return {
    id: row.id, rarity: row.rarity, provenance: row.provenance, baseValue: row.base_value, weightGrams: row.weight_grams,
    strikes: row.strikes, checksUsed: row.checks_used, goodReactions: row.good_reactions,
    glassShell: row.glass_shell, overloadUsed: row.overload_used, releasedTransfers: row.cumulative_transfers,
    escrowClaim: row.escrow_claim, noFractureDrop: row.no_fracture_drop, fracturePending: row.fracture_pending,
    eclipseFrame: row.eclipse_frame, readyAtMs: row.ready_at,
    harvestDisabled: row.state === 'COMMITTED' || row.harvest_disabled,
    weatherFrozen: row.state === 'COMMITTED' || row.weather_frozen,
    ...(row.cloak_until === null ? {} : { beaconCloakedUntilMs: row.cloak_until }),
    ...(terminal === undefined ? {} : { terminal }),
    ...geneOf(row),
  };
}

// Preserve the inner 2×2 footprint as new columns open around it.
const expandedCells = [0, 1, 4, 5, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

export function bedCell(number: number, columns: number): number {
  const cell = columns === 2 ? number - 1 : expandedCells[number - 1];
  if (cell === undefined) throw new StoreError('constraint');
  return cell;
}

export async function loadBoard(tx: Reader, accountId: string, options: { forUpdate?: boolean } = {}) {
  const beds = await tx.find('beds', { account_id: accountId }, options);
  const unlocked = beds.filter(bed => bed.unlocked_at !== null);
  const rows = unlocked.some(bed => bed.number > 12) ? 4 : unlocked.some(bed => bed.number > 4) ? 3 : 2;
  const columns = rows === 2 ? 2 : 4;
  const cells = new Map(unlocked.map(bed => [bed.id, bedCell(bed.number, columns)]));
  const plants = (await Promise.all(liveStates.map(state => tx.find('plants', { account_id: accountId, state }))))
    .flat().sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)));
  const pieces: BoardPiece[] = [];
  const plantRows = new Map<string, PlantsRow>();
  for (const current of plants) {
    const row = options.forUpdate ? await tx.get('plants', current.id, options) : current;
    if (!row || plantFromRow(row).terminal) continue;
    const cell = cells.get(row.bed_id);
    if (cell === undefined) throw new StoreError('constraint');
    plantRows.set(row.id, row);
    if (row.kind === 'copper_reed') {
      if (row.redirect === null) throw new StoreError('constraint');
      pieces.push({ kind: row.kind, cell, redirect: row.redirect });
    } else if (row.kind === 'mist_fern' || row.kind === 'canopy') {
      pieces.push({ kind: row.kind, cell });
    } else {
      const footprint = row.kind === 'flora' ? [cell] :
        (await tx.find('plant_cells', { plant_id: row.id, released_at: null })).map(part => {
          const occupied = cells.get(part.bed_id);
          if (occupied === undefined) throw new StoreError('constraint');
          return occupied;
        });
      pieces.push({ kind: row.kind, cells: footprint, plant: plantFromRow(row) });
    }
  }
  const board: Board = { rows, columns, pieces };
  return { board, beds, plants: plantRows };
}

export async function savePlant(tx: Transaction, row: PlantsRow, plant: Plant, extra: RowPatch<'plants'> = {}) {
  const saved = await tx.update('plants', row.id, {
    strikes: plant.strikes, checks_used: plant.checksUsed, good_reactions: plant.goodReactions,
    weight_grams: plant.weightGrams, glass_shell: plant.glassShell, overload_used: plant.overloadUsed,
    fracture_pending: plant.fracturePending ?? false, eclipse_frame: plant.eclipseFrame ?? false,
    cloak_until: plant.beaconCloakedUntilMs ?? null,
    ...(plant.terminal ? { state: plantStates[plant.terminal] } : {}),
    ...extra,
  });
  if (saved.terminal_at !== null) {
    for (const cell of await tx.find('plant_cells', { plant_id: row.id, released_at: null })) {
      await tx.update('plant_cells', { plant_id: row.id, bed_id: cell.bed_id }, { released_at: saved.terminal_at });
    }
  }
  return saved;
}

export function epochFromRow(row: WeatherEpochsRow): OfflineEpoch {
  return {
    id: row.id, seed: row.epoch_seed, atMs: row.starts_at, storm: { weather: row.weather, wind: row.wind },
    season: row.season, ...(row.inversion === null ? {} : { inversion: row.inversion }),
  };
}

export async function loadOfflineState(tx: Reader, accountId: string, board: Board): Promise<OfflineState> {
  const cursor = await tx.get('sync_cursors', accountId);
  const queue: OfflineState['queue'][number][] = [];
  const epochs = new Map<number, WeatherEpochsRow>();
  for (const entry of await tx.find('offline_queue', { account_id: accountId }, { orderBy: [['position', 'asc']] })) {
    const epoch = epochs.get(entry.epoch_id) ?? await tx.get('weather_epochs', entry.epoch_id);
    if (!epoch) throw new StoreError('constraint');
    epochs.set(epoch.id, epoch);
    queue.push({
      epoch: epochFromRow(epoch), plantId: entry.plant_id, cell: entry.cell, weather: entry.weather,
      source: entry.source, ...(entry.from_cell === null ? {} : { from: entry.from_cell }),
    });
  }
  return {
    board, queue,
    ...(cursor?.last_epoch_id == null ? {} : { lastEpochId: cursor.last_epoch_id }),
    ...(cursor?.last_epoch_at == null ? {} : { lastEpochAtMs: cursor.last_epoch_at }),
    ...(cursor?.login_epoch_id == null ? {} : { loginProgress: { epochId: cursor.login_epoch_id, cells: cursor.login_cells } }),
  };
}

function queueIdentity(accountId: string, entry: OfflineState['queue'][number]): string {
  return createHash('sha256').update(JSON.stringify([accountId, entry.epoch.id, entry.plantId, entry.weather, entry.source])).digest('hex');
}

export function promptIdentity(accountId: string, prompt: LoginPrompt): string {
  return createHash('sha256').update(JSON.stringify([
    queueIdentity(accountId, prompt.strike), prompt.strike.cell, prompt.plan.depth,
    prompt.plan.reaction.id, prompt.plan.reaction.class, prompt.shatterPercent, prompt.interceptPercent,
  ])).digest('hex');
}

export async function saveOfflineState(tx: Transaction, accountId: string, state: OfflineState): Promise<void> {
  const updates = {
    last_epoch_id: state.lastEpochId ?? null, last_epoch_at: state.lastEpochAtMs ?? null,
    login_epoch_id: state.loginProgress?.epochId ?? null, login_cells: state.loginProgress?.cells ?? [],
  };
  if (!(await tx.insertIfAbsent('sync_cursors', { account_id: accountId, ...updates }))) {
    await tx.update('sync_cursors', accountId, updates);
  }
  const rows = await tx.find('offline_queue', { account_id: accountId }, { orderBy: [['position', 'asc']] });
  if (state.queue.every((entry, index) => rows[index]?.id === queueIdentity(accountId, entry) && rows[index]?.cell === entry.cell) &&
      state.queue.length === rows.length) return;
  for (const row of rows) await tx.delete('offline_queue', row.id);
  for (const [position, entry] of state.queue.entries()) {
    await tx.insert('offline_queue', {
      id: queueIdentity(accountId, entry), account_id: accountId, plant_id: entry.plantId,
      epoch_id: entry.epoch.id, position, cell: entry.cell, source: entry.source, from_cell: entry.from ?? null, weather: entry.weather,
    });
  }
}

export function liveStormOptions(epoch: Pick<OfflineEpoch, 'seed' | 'season' | 'inversion'>, accountId: string, nowMs: number): StormOptions {
  const stream = (cell: number, plantId: string) => offlineStream(epoch.seed, accountId, cell, plantId);
  return {
    nowMs,
    ...(epoch.season === undefined ? {} : { season: epoch.season }),
    ...(epoch.inversion === undefined ? {} : { inversion: epoch.inversion }),
    decideShatter: ({ cell, plant, plan }) => stream(cell, plant.id).nextDouble() < plan.shatterProbability,
    weightRandom: ({ cell, plant }) => {
      const random = stream(cell, plant.id);
      random.nextDouble();
      return random.nextDouble;
    },
  };
}

export function gardenArt(plants: ReadonlyMap<string, PlantsRow>): NonNullable<StormOptions['openGardenArt']> {
  return plant => {
    const row = plants.get(plant.id);
    if (!row) throw new StoreError('constraint');
    return canonicalArtIdV1(row.species_id, row.rarity);
  };
}

function replayEpoch(state: OfflineState, epoch: OfflineEpoch, accountId: string, online: boolean, armed: readonly number[],
  openGardenArt: ReturnType<typeof gardenArt>) {
  if (!online && state.queue.length === 0) {
    const { events, ...next } = replayOffline(state, [epoch], { userId: accountId, overnightRiskHold: armed, openGardenArt });
    return { next, events: events.map(entry => entry.event) };
  }
  const pending = new Set(state.queue.map(entry => entry.plantId));
  const { board, events } = resolveStorm(state.board, epoch.storm, {
    ...liveStormOptions(epoch, accountId, epoch.atMs), openGardenArt,
    strikeGate: ({ cell, plant, plan }) => {
      if (pending.has(plant.id)) return 'queue';
      if (online) return 'apply';
      if (plan.depth === 2 && plan.reaction.class === 'bad') return 'skip';
      return plan.depth <= WEATHER.offlineStackCap || armed.includes(cell) ? 'apply' : 'queue';
    },
  });
  const additions = events.flatMap(event => {
    if (event.kind !== 'queue') return [];
    const { cell, plant, plan, source, from } = event.candidate;
    return [{ epoch, cell, plantId: plant.id, weather: plan.weather, source, ...(from === undefined ? {} : { from }) }];
  });
  const alive = new Set(board.pieces.filter(isFlora).filter(piece => !piece.plant.terminal).map(piece => piece.plant.id));
  const counts = new Map<string, number>();
  const queue = [...state.queue, ...additions].filter(entry => {
    if (!alive.has(entry.plantId)) return false;
    const key = JSON.stringify([entry.plantId, entry.weather]);
    const count = counts.get(key) ?? 0;
    if (count >= 2) return false;
    counts.set(key, count + 1);
    return true;
  });
  return { next: { ...state, board, queue, lastEpochId: epoch.id, lastEpochAtMs: epoch.atMs }, events };
}

type OnlineStorm = Pick<GardenStormPayload, 'weather' | 'wind' | 'source'> & { identity: readonly (string | number)[] };

export async function persistStorm(tx: Transaction, deps: AppDeps, account: AccountsRow,
  plants: Map<string, PlantsRow>, { board, events }: StormResult, atMs: number, online?: OnlineStorm) {
  const payouts = new Map<string, number>();
  if (events.some(event => event.kind === 'resolution')) await noteTimedBeacons(tx, account.id, plants.values(), atMs);
  const timedDeps = { ...deps, clock: { now: () => atMs } };
  for (const event of events) {
    if (event.kind !== 'resolution') continue;
    const { result, candidate } = event;
    const previous = plants.get(candidate.plant.id);
    if (!previous) throw new StoreError('constraint');
    let row = previous;
    if (!online && previous.overnight_risk_hold && candidate.plan.depth >= RAID.beaconStacks) {
      await recordVoluntaryHold(tx, timedDeps, account.id, candidate.plan.depth);
    }
    if (result.outcome === 'shattered') {
      const settlement = await settleFruitTerminal(tx, timedDeps, { plantRow: previous, terminal: 'shatter', fee: 0 });
      row = settlement.plantRow;
      payouts.set(row.id, settlement.suncoins);
      if (settlement.suncoins > 0) {
        await writeTelemetry(tx, deps.ids, 'app', {
          account_id: account.id, cohort_id: account.cohort_id, ts_ms: atMs, config_version: deps.config.configVersion,
          tx_id: deps.ids.next(), balance_delta: [{ currency: 'suncoins', amount: settlement.suncoins }],
          event: 'currency_minted', properties: {},
        });
      }
    }
    const saved = await savePlant(tx, row, result.plant, {
      // Provenance: the highest shatter odds this specimen has beaten (accepted or intercepted strikes).
      ...(result.outcome !== 'shattered' ? {
        peak_shatter_pp: Math.max(row.peak_shatter_pp ?? 0, Math.round(candidate.plan.shatterProbability * 100)),
      } : {}),
      ...(result.outcome === 'accepted' ? { last_strike_at: atMs } : {}),
      ...(result.outcome === 'shattered' ? { terminal_at: atMs } : {}),
      ...(result.outcome === 'accepted' && result.plant.strikes.length >= RAID.lantern.beaconStacks &&
        account.lantern_bed_id === row.bed_id ? { lantern_frame: true } : {}),
    });
    plants.set(row.id, saved);
    collectDiscovery(tx, account, saved, atMs, result.outcome, candidate.plan.weather);
    await recordDare(tx, deps, account, previous, event, atMs, payouts.get(row.id));
    const reaction = candidate.plan.reaction.id;
    if (result.outcome === 'accepted') {
      await noteBeacon(tx, timedDeps, saved);
      if (!(await tx.find('telemetry_events', { account_id: account.id, event: 'first_mutation' }, { limit: 1 })).length) {
        await writeTelemetry(tx, deps.ids, 'app', {
          account_id: account.id, cohort_id: account.cohort_id, ts_ms: atMs, config_version: deps.config.configVersion,
          tx_id: deps.ids.next(), balance_delta: [], event: 'first_mutation',
          properties: { plant_id: saved.id, ...(reaction ? { reaction } : {}) },
        });
      }
    }
    deferEvent(tx, deps.clock, {
      accountId: account.id, topic: 'garden.strike', payload: {
        plantId: row.id, weather: candidate.plan.weather, reaction, outcome: result.outcome,
        strikes: saved.strikes, checksUsed: saved.checks_used,
        ...(saved.strikes.length >= 2 ? { weightGrams: saved.weight_grams } : {}),
      },
    });
  }
  if (!online) return;
  const { source, identity, weather, wind } = online;
  const stormId = createHash('sha256').update(JSON.stringify([account.id, source, ...identity])).digest('hex');
  const projected = buildGardenStormPayload({ stormId, resolvedAtMs: atMs, weather, wind, source }, { board, events }, id => {
    const row = plants.get(id)!;
    return canonicalArtIdV1(row.species_id, row.rarity);
  });
  // Only replace settlements the engine allowed through the reveal gate.
  const payload: GardenStormPayload = { ...projected, settlements: projected.settlements.map(item => ({
    ...item, netSuncoins: payouts.get(item.plantId)!,
  })) };
  if (events.some(event => event.kind === 'resolution')) {
    const before = new Map<string, GardenStormPayload['preShatterSnapshots'][number]>();
    const cellsByPlant = new Map(board.pieces.filter(isFlora).map(piece => [piece.plant.id, piece.cells]));
    const art = gardenArt(plants);
    for (const event of events) {
      if (event.kind !== 'resolution') continue;
      const { plant, plan } = event.candidate;
      const cells = cellsByPlant.get(plant.id);
      if (cells && !before.has(plant.id)) before.set(plant.id, { plantId: plant.id, cells, artId: art(plant),
        strikes: plant.strikes, shatterProbability: plan.shatterProbability, reactionClass: plan.reaction.class,
        ...(plant.gene ? { gene: plant.gene } : {}), ...(plant.genePattern !== undefined ? { genePattern: plant.genePattern } : {}) });
    }
    const replay = { ...payload, preStormSnapshots: [...before.values()] };
    const previous = await tx.get('garden_replays', account.id);
    if (!previous) await tx.insert('garden_replays', { account_id: account.id, replay });
    else if (previous.replay.resolvedAtMs <= atMs) await tx.update('garden_replays', account.id, { replay });
  }
  deferEvent(tx, deps.clock, { accountId: account.id, topic: 'garden.storm', payload });
  return payload;
}

/** Call before changing the board, renewing presence, or settling garden actions. */
export const replayPageSize = 240;

function canSkipOfflineTail(state: OfflineState, accountId: string, armed: readonly number[], start: number,
  openGardenArt: ReturnType<typeof gardenArt>): boolean {
  const atMs = start * weatherEpochMs;
  if (state.board.pieces.some(piece => isFlora(piece) && !piece.plant.terminal && (piece.plant.readyAtMs ?? 0) > atMs)) return false;
  const inversions = [undefined, ...Object.keys(REACTIONS) as ReactionId[]];
  const seasons = ['S1', 'S2', 'S3'] as const;
  const storms = (Object.keys(WEATHER.odds) as Weather[]).flatMap(weather => WEATHER.winds.map(wind => ({ weather, wind })));
  for (const storm of storms) {
    for (const season of seasons) {
      for (const inversion of inversions) {
        const epoch: OfflineEpoch = {
          id: start, atMs, seed: 0n, storm, season, ...(inversion === undefined ? {} : { inversion }),
        };
        const { next: result, events } = replayEpoch(state, epoch, accountId, false, armed, openGardenArt);
        // A resolution always consumes a check, independent of its random outcome.
        // Existing queue entries are retained by reference when the engine has no change.
        if (events.some(event => event.kind === 'resolution') ||
            result.queue.length !== state.queue.length || result.queue.some((entry, index) => entry !== state.queue[index])) return false;
      }
    }
  }
  return true;
}

export async function resolveDueWeather(tx: Transaction, deps: AppDeps, accountId: string, maxEpochs = Infinity, lockBeds = false) {
  const initial = await loadBoard(tx, accountId);
  const extra = await progressAccountIds(tx, accountId);
  const { accounts, raids } = await lockRaidScope(tx, [accountId], initial.plants.keys(), extra, lockBeds ? accountId : undefined);
  const account = accounts.get(accountId)!;
  const now = deps.clock.now();
  const loaded = await loadBoard(tx, accountId);
  const openGardenArt = gardenArt(loaded.plants);
  if ([...loaded.plants.keys()].some(id => !initial.plants.has(id))) {
    throw Object.assign(new Error('The garden changed while acquiring raid locks.'), { code: '40001' });
  }
  let state = await loadOfflineState(tx, accountId, loaded.board);
  const currentId = weatherEpochId(now);
  // The armed worker can acquire the account lock after a sync has passed its epoch.
  if ((state.lastEpochId ?? -1) > currentId) {
    return { ...loaded, account, catchingUp: false, offline: state };
  }
  const unseen = (state.lastEpochId ?? weatherEpochId(account.created_at) - 1) + 1;
  const reserved = await reserveStormRack(tx, deps, account, now, unseen, Math.min(currentId, unseen + maxEpochs - 1));
  const firstReady = Math.min(...loaded.board.pieces.filter(isFlora).map(piece => piece.plant.readyAtMs ?? 0));
  const start = Math.max(unseen,
    Math.min(currentId + 1, Math.ceil(firstReady / weatherEpochMs)));
  const armed = loaded.board.pieces.filter(isFlora)
    .filter(piece => loaded.plants.get(piece.plant.id)?.overnight_risk_hold).map(pieceCell);
  const intervals = start <= currentId ? await presenceSince(tx, accountId, start * weatherEpochMs) : [];
  const raidTransitions = [...new Set(raids.filter(raid => raid.defender_id === accountId &&
      (raid.state === 'LOCKED' || raid.state === 'COMMITTED'))
    .flatMap(raid => raid.state === 'LOCKED' ? [raid.commit_at, raidDeadline(raid)] : [raidDeadline(raid)]))].sort((a, b) => a - b);
  const historical = start <= currentId ? await tx.find('raids', { defender_id: accountId, state: 'RESOLVED' }, {
    gt: { resolved_at: start * weatherEpochMs }, lte: { commit_at: currentId * weatherEpochMs },
  }) : [];
  let lastDue = Math.min(currentId, start + maxEpochs - 1);
  for (let first = start; first <= lastDue; first += replayPageSize) {
    if (!state.board.pieces.some(piece => isFlora(piece) && !piece.plant.terminal &&
        piece.plant.checksUsed < WEATHER.maxChecks && piece.plant.strikes.length < WEATHER.maxStrikes)) {
      lastDue = currentId;
      break;
    }
    if (currentId - first >= replayPageSize && raidTransitions.length === 0 && historical.length === 0 &&
        !intervals.some(interval => interval.starts_at <= currentId * weatherEpochMs && interval.expires_at > first * weatherEpochMs) &&
        (account.last_foreground_at === null || account.last_foreground_at < first * weatherEpochMs - presenceLeaseMs) &&
        canSkipOfflineTail(state, accountId, armed, first, openGardenArt)) {
      lastDue = currentId;
      break;
    }
    const last = Math.min(lastDue, first + replayPageSize - 1);
    const logged = new Map((await tx.find('weather_epochs', {}, { gt: { id: first - 1 }, lte: { id: last } }))
      .map(row => [row.id, row]));
    const epochs: OfflineEpoch[] = [];
    for (let id = first; id <= last; id++) {
      epochs.push(epochFromRow(logged.get(id) ?? await ensureWeatherEpoch(tx, deps, id)));
    }
    for (const epoch of epochs) {
      if (raidTransitions[0] !== undefined && raidTransitions[0] <= epoch.atMs) {
        while (raidTransitions[0] !== undefined && raidTransitions[0] <= epoch.atMs) {
          const at = raidTransitions.shift()!;
          await noteTimedBeacons(tx, accountId, loaded.plants.values(), at);
          await advanceRaids(tx, { ...deps, clock: { now: () => at } }, [], loaded.plants.keys());
        }
        for (const [plantId] of loaded.plants) {
          const row = await tx.get('plants', plantId);
          if (row) loaded.plants.set(plantId, row);
        }
      }
      if (reserved.has(epoch.id)) continue;
      const board = { ...state.board, pieces: state.board.pieces.map(piece => {
        if (!isFlora(piece) || piece.plant.terminal) return piece;
        const row = loaded.plants.get(piece.plant.id)!;
        const frozen = historical.some(raid => raid.plant_id === row.id && raid.commit_at <= epoch.atMs &&
          (raid.resolved_at ?? Infinity) > epoch.atMs);
        return { ...piece, plant: { ...plantFromRow(row), weatherFrozen: row.weather_frozen || row.state === 'COMMITTED' || frozen } };
      }) };
      const online = wasOnline(account, intervals, epoch.atMs);
      const { next, events } = replayEpoch({ ...state, board }, epoch, accountId, online, armed, openGardenArt);
      const { weather, wind } = epoch.storm;
      await persistStorm(tx, deps, account, loaded.plants, { board: next.board, events }, epoch.atMs,
        online && weather !== 'clear' ? { source: 'epoch', identity: [epoch.id], weather, wind } : undefined);
      state = next;
    }
  }
  if (state.lastEpochId !== lastDue) {
    const epoch = await ensureWeatherEpoch(tx, deps, lastDue);
    state = { ...state, lastEpochId: lastDue, lastEpochAtMs: epoch.starts_at };
  }
  const catchingUp = lastDue < currentId;
  if (!catchingUp && raidTransitions.length > 0 && raidTransitions[0]! <= now) {
    await noteTimedBeacons(tx, accountId, loaded.plants.values(), raidTransitions[0]!);
    await advanceRaids(tx, deps, [], loaded.plants.keys());
  }
  await saveOfflineState(tx, accountId, state);
  const latest = await loadBoard(tx, accountId);
  await noteTimedBeacons(tx, accountId, latest.plants.values(), catchingUp ? lastDue * weatherEpochMs : now);
  return { ...latest, account, catchingUp, offline: { ...state, board: latest.board } };
}
