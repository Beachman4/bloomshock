import { createHash, createHmac } from 'node:crypto';
import {
  assertCanGraft, bottleStorm, DAILY_STORM, ECONOMY, EngineError, FIRST_FRONT, growthReadyAt, harvestPlant, isFlora, matchReaction, nextLoginPrompt,
  plantAppraisal, RAID, raidHazardAppraisal, REACTIONS, resolveLoginChoice, rollWeightAtLeast, unleashBottle, unleashJar, utcDay, validateBoard,
  WEIGHT_TIERS,
} from '@bloomshock/engine';
import type { BoardPiece, BottleState, OfflineState, TerminalState, Wind } from '@bloomshock/engine';
import { HttpError } from '../errors.js';
import { deferEvent, flushEvents } from '../deferred-events.js';
import { weatherEpochSeed } from '../events.js';
import { provisional } from '../game-config.js';
import { withIdempotency } from '../idempotency.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { AccountsRow, BedsRow, Json, PlantsRow, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { addBed } from './accounts.js';
import { reconcileMissedAdRewards, pendingAdCompensations } from './ads.js';
import { collectDiscovery } from './discoveries.js';
import { eventPageSize, readEvents } from './events.js';
import { drawFirstFront, firstFrontActive, firstFrontView, type FirstFrontInput } from './first-front.js';
import { assignGene, mysteryBulbSource, recordHerbarium, revealedGene, trophyProvenance } from './genetics.js';
import {
  bedCell, epochFromRow, gardenArt, liveStormOptions, loadBoard, persistStorm, plantFromRow, promptIdentity, replayPageSize, resolveDueWeather,
  saveOfflineState, savePlant,
} from './plants.js';
import { renewPresence } from './presence.js';
import { recordActiveDay, recordHarvest, recordVoluntaryHold } from './progress.js';
import { noteBeacon, raidDeadline, raidFruit, settleFruitTerminal } from './raid-state.js';
import { availableRacks, drawStormRack, type RackInput } from './storm-racks.js';
import { ensureWeatherEpoch, weatherEpochId } from './weather.js';
import { applyPostings, lockEconomyAccounts, walletAccount } from './wallet.js';


type Garden = Awaited<ReturnType<typeof resolveDueWeather>>;
type PlantAction = { plantId: string };
type PlantInput = { seedId: string; bedId: string; redirect?: Wind; fertilizerId?: string };
type BedToggle = { bedId: string; enabled: boolean };
type BottleAction = { action: 'capture' } | { action: 'unleash'; wind: Wind };
type MoveAction = PlantAction & { targetBedId: string };
type GraftAction = PlantAction & { partnerPlantId: string };
type QueuedChoice = { promptId: string; choice: 'harvest' | 'hold' };
type GardenAction =
  | { kind: 'plant'; input: PlantInput }
  | { kind: 'harvest' | 'preserve'; input: PlantAction }
  | { kind: 'move'; input: MoveAction }
  | { kind: 'graft'; input: GraftAction }
  | { kind: 'bottle-storm'; input: BottleAction }
  | { kind: 'first-front'; input: FirstFrontInput }
  | { kind: 'storm-rack'; input: RackInput }
  | { kind: 'speed-up'; input: PlantAction }
  | { kind: 'unlock-beds'; input: Record<string, never> }
  | { kind: 'black-lantern' | 'overnight-risk-hold'; input: BedToggle };

export const BED_EXPANSION_TIERS = [
  { beds: 6, suncoins: 300, label: '3×2 Glasshouse Extension' },
  { beds: 9, suncoins: 800, label: '3×3 Conservatory Wing' },
  { beds: 12, suncoins: 1_600, label: '3×4 Grand Glasshouse' },
  { beds: 16, suncoins: 3_000, label: '4×4 Royal Conservatory' },
] as const;

const SPEED_UP_MS = 15 * 60_000;

const replayPending = {
  status: 409,
  body: { error: { code: 'GARDEN_CATCH_UP', message: 'Your garden is catching up on the weather. Try again in a moment.' } },
};

function gardenAge(account: AccountsRow, now: number): number {
  return utcDay(now - account.created_at);
}

function ensureUnlocked(account: AccountsRow, feature: keyof typeof provisional.garden.unlockDay, now: number): void {
  if (gardenAge(account, now) < provisional.garden.unlockDay[feature]) {
    throw new HttpError(409, 'FEATURE_LOCKED', 'This unlocks later. Keep growing!');
  }
}

async function unlockBeds(tx: Transaction, deps: AppDeps, garden: Garden): Promise<Garden> {
  const accountId = garden.account.id;
  if (!(await tx.get('ftue_entitlements', accountId))) return garden;
  const now = deps.clock.now();
  // Keep the opening 2x2 intact. The starter occupies one bed until it is banked.
  if (firstFrontActive(await tx.get('first_front', accountId), now)) return garden;
  const age = gardenAge(garden.account, now);
  const max = provisional.garden.expansion.filter(phase => age >= phase.day).at(-1)?.beds ??
    (age > 0 || garden.account.active_days > 0 ? provisional.garden.dayZeroBeds : 4);
  // The engine includes the anchor cell in a queued strike's deterministic roll.
  // Finish pending decisions before the two-column board is remapped.
  if (max > 4 && garden.board.columns === 2 && promptFor(garden.offline, now).state.queue.length > 0) return garden;
  const byNumber = new Map(garden.beds.map(bed => [bed.number, bed]));
  let updated = false;
  for (let number = 1; number <= max; number++) {
    const bed = byNumber.get(number);
    if (bed?.unlocked_at != null) continue;
    if (bed) await tx.update('beds', bed.id, { unlocked_at: now });
    else await addBed(tx, accountId, number, now);
    updated = true;
  }
  if (!updated) return garden;
  const loaded = await loadBoard(tx, accountId);
  const state = garden.board.columns === loaded.board.columns ? garden.offline : {
    board: loaded.board, queue: [],
    ...(garden.offline.lastEpochId === undefined ? {} : { lastEpochId: garden.offline.lastEpochId }),
    ...(garden.offline.lastEpochAtMs === undefined ? {} : { lastEpochAtMs: garden.offline.lastEpochAtMs }),
  };
  const offline = { ...state, board: loaded.board };
  await saveOfflineState(tx, accountId, offline);
  deferEvent(tx, deps.clock, {
    accountId, topic: 'garden.beds-unlocked',
    payload: { beds: loaded.beds.filter(bed => bed.unlocked_at !== null).map(bed => bed.number) },
  });
  return { ...garden, ...loaded, offline };
}

function ownedBed(garden: Garden, id: string): BedsRow {
  const bed = garden.beds.find(candidate => candidate.id === id && candidate.unlocked_at !== null);
  if (!bed) throw new HttpError(404, 'BED_NOT_FOUND', 'This garden bed is unavailable.');
  return bed;
}

function ownedPlant(garden: Garden, id: string, now: number): PlantsRow {
  const row = garden.plants.get(id);
  if (!row) throw new HttpError(404, 'PLANT_NOT_FOUND', 'This plant is unavailable.');
  if (row.state === 'COMMITTED' || row.harvest_disabled) {
    throw new HttpError(409, 'PLANT_COMMITTED', 'This plant is being raided. Wait for the raid to end.');
  }
  if (row.ready_at > now) throw new HttpError(409, 'PLANT_GROWING', 'This plant is still growing.');
  return row;
}

function weightView(row: PlantsRow, now: number) {
  if (row.kind !== 'flora' && row.kind !== 'titan' || now < row.ready_at || row.strikes.length < 2) return null;
  const index = WEIGHT_TIERS.findIndex(tier => row.weight_grams < tier.upperKg * 1_000);
  const tierIndex = index < 0 ? WEIGHT_TIERS.length - 1 : index;
  const tier = WEIGHT_TIERS[tierIndex]!;
  return { minKg: tier.lowerKg, maxKg: tier.upperKg };
}

function plantView(row: PlantsRow, now: number) {
  const weightRange = weightView(row, now);
  return {
    plantId: row.id, bedId: row.bed_id, speciesId: row.species_id, rarity: row.rarity,
    kind: row.kind, state: row.state, plantedAtMs: row.planted_at, readyAtMs: row.ready_at, redirect: row.redirect,
    strikes: row.strikes, checksUsed: row.checks_used, goodReactions: row.good_reactions, glassShell: row.glass_shell,
    provenance: row.provenance, weightRange, ...(weightRange ? { weightGrams: row.weight_grams } : {}),
    overnightRiskHold: row.overnight_risk_hold, peakShatterPercent: row.peak_shatter_pp ?? 0,
    ...revealedGene(row, now), ...(row.gene && now >= row.ready_at && row.gene_source === 'day1_intro' ? { geneIntro: true } : {}),
  };
}

function placementFootprint(garden: Garden, bed: BedsRow, kind: PlantsRow['kind'], pieces: readonly BoardPiece[]) {
  const { board } = garden;
  const cell = bedCell(bed.number, board.columns);
  const footprint = kind === 'titan' ? [cell, cell + 1, cell + board.columns, cell + board.columns + 1] : [cell];
  const beds = new Map(garden.beds.filter(b => b.unlocked_at !== null).map(b => [bedCell(b.number, board.columns), b]));
  const occupied = new Set(pieces.flatMap(piece => isFlora(piece) ? [...piece.cells] : [piece.cell]));
  if (footprint.some(part => !beds.has(part) || occupied.has(part)) ||
      (kind === 'titan' && cell % board.columns === board.columns - 1)) {
    throw new HttpError(409, 'BED_UNAVAILABLE', 'That won’t fit. Pick an empty, unlocked bed.');
  }
  return { cell, footprint, beds };
}

function plantCells(garden: Garden, row: PlantsRow): readonly number[] {
  const bed = ownedBed(garden, row.bed_id);
  return row.kind === 'titan'
    ? garden.board.pieces.flatMap(piece => piece.kind === 'titan' && piece.plant.id === row.id ? piece.cells : []).sort((a, b) => a - b)
    : [bedCell(bed.number, garden.board.columns)];
}

async function movePlant(tx: Transaction, deps: AppDeps, garden: Garden, input: MoveAction): Promise<Json> {
  const row = garden.plants.get(input.plantId);
  if (!row) throw new HttpError(404, 'PLANT_NOT_FOUND', 'This plant is unavailable.');
  if (row.state === 'COMMITTED' || row.harvest_disabled) {
    throw new HttpError(409, 'PLANT_COMMITTED', 'This plant is being raided. Wait for the raid to end.');
  }
  const target = garden.beds.find(bed => bed.id === input.targetBedId && bed.unlocked_at !== null);
  if (!target) throw new HttpError(409, 'BED_UNAVAILABLE', 'You can’t use that bed.');
  let updated = row;
  let cells = plantCells(garden, row);
  if (row.bed_id !== target.id) {
    if (garden.offline.queue.some(strike => strike.plantId === row.id)) {
      throw new HttpError(409, 'QUEUED_STRIKE_PENDING', 'A strike is waiting on this plant. Deal with it first.');
    }
    const sourceCell = bedCell(ownedBed(garden, row.bed_id).number, garden.board.columns);
    const pieces = garden.board.pieces.filter(piece => isFlora(piece) ? piece.plant.id !== row.id : piece.cell !== sourceCell);
    const { cell, footprint, beds } = placementFootprint(garden, target, row.kind, pieces);
    const piece: BoardPiece = row.kind === 'flora' || row.kind === 'titan'
      ? { kind: row.kind, plant: plantFromRow(row), cells: footprint }
      : row.kind === 'copper_reed' ? { kind: row.kind, cell, redirect: row.redirect! } : { kind: row.kind, cell };
    validateBoard({ ...garden.board, pieces: [...pieces, piece] });
    const targetIds = footprint.map(part => beds.get(part)!.id);
    const previous = await tx.find('plant_cells', { plant_id: row.id });
    for (const part of previous) {
      if (part.released_at === null && !targetIds.includes(part.bed_id)) {
        await tx.delete('plant_cells', { plant_id: row.id, bed_id: part.bed_id });
      }
    }
    for (const bed_id of targetIds) {
      const key = { plant_id: row.id, bed_id };
      const part = previous.find(entry => entry.bed_id === bed_id);
      if (!part) await tx.insert('plant_cells', key);
      else if (part.released_at !== null) await tx.update('plant_cells', key, { released_at: null });
    }
    updated = await tx.update('plants', row.id, { bed_id: target.id, overnight_risk_hold: target.overnight_risk_hold });
    if (garden.account.lantern_bed_id === target.id && row.strikes.length >= RAID.lantern.beaconStacks) {
      updated = await tx.update('plants', row.id, { lantern_frame: true });
      await noteBeacon(tx, deps, updated);
    }
    cells = footprint;
  }
  const payload = { ...plantView(updated, deps.clock.now()), cells };
  deferEvent(tx, deps.clock, { accountId: garden.account.id, topic: 'garden.moved', payload });
  return payload;
}

async function plantSeed(tx: Transaction, deps: AppDeps, garden: Garden, input: PlantInput): Promise<Json> {
  const { account, board } = garden;
  const now = deps.clock.now();
  const bed = ownedBed(garden, input.bedId);
  const seed = await tx.get('seed_inventory', input.seedId, { forUpdate: true });
  if (!seed || seed.account_id !== account.id || seed.provenance === 'experiment' ||
      (seed.provenance === 'first_front' && !firstFrontActive(await tx.get('first_front', account.id), now)) ||
      seed.revoked_at !== null || seed.redeemed_at !== null) {
    throw new HttpError(404, 'SEED_NOT_FOUND', 'This seed is unavailable.');
  }
  if ((seed.kind === 'copper_reed') !== (input.redirect !== undefined)) {
    throw new HttpError(422, 'INVALID_REDIRECT', 'Pick a direction for your Copper Reed.');
  }
  if (seed.kind === 'titan') ensureUnlocked(account, 'titan', now);
  const flora = seed.kind === 'flora' || seed.kind === 'titan';
  const weight_grams = flora ? rollWeightAtLeast(deps.random, seed.weight_floor_grams ?? 0) : DAILY_STORM.weightGrams;
  const base = ECONOMY.seedClasses[flora ? (seed.rarity === 'prismatic' ? 'mythic' : seed.rarity) : 'support'];
  const { cell, footprint, beds } = placementFootprint(garden, bed, seed.kind, board.pieces);
  const fertilizer = input.fertilizerId === undefined ? undefined : await tx.get('item_inventory', input.fertilizerId, { forUpdate: true });
  if (input.fertilizerId !== undefined) {
    ensureUnlocked(account, 'fertilizer', now);
    if (!flora || seed.growth_override_ms !== null || !fertilizer || fertilizer.account_id !== account.id ||
        fertilizer.item_id !== 'speed_grow_fertilizer' || fertilizer.revoked_at !== null ||
        fertilizer.redeemed_at !== null || fertilizer.quantity < 1) {
      throw new HttpError(409, 'FERTILIZER_UNAVAILABLE', 'That fertilizer won’t work on this seed.');
    }
  }
  const ready_at = !flora ? now : seed.growth_override_ms !== null ? now + seed.growth_override_ms :
    growthReadyAt(now, seed.rarity, fertilizer !== undefined);
  // Genes roll server-side at planting on an isolated stream; the client learns them only when the sprout unfurls.
  const genetics = flora ? await assignGene(tx, deps, account, seed, now) : null;
  const row = await tx.insert('plants', {
    id: deps.ids.next(), account_id: account.id, bed_id: bed.id, species_id: seed.species_id, rarity: seed.rarity,
    kind: seed.kind, provenance: seed.provenance, planted_at: now, ready_at, weight_grams,
    base_value: seed.provenance === 'first_front' ? FIRST_FRONT.baseValue :
      base.baseValue * (seed.kind === 'titan' ? DAILY_STORM.titanMultiplier : 1),
    no_fracture_drop: seed.no_fracture_drop || seed.exhibition_only, overnight_risk_hold: bed.overnight_risk_hold,
    purchased_provenance: seed.purchased_entitlement, exhibition_only: seed.exhibition_only,
    // The scripted Day-1 Half-Moon is account-bound and never reaches auctions.
    bound: seed.bound || genetics?.gene_source === 'day1_intro',
    redirect: input.redirect ?? null,
    ...(genetics ?? {}),
  });
  const piece: BoardPiece = seed.kind === 'flora' || seed.kind === 'titan'
    ? { kind: seed.kind, plant: plantFromRow(row), cells: footprint }
    : seed.kind === 'copper_reed' ? { kind: seed.kind, cell, redirect: input.redirect! } : { kind: seed.kind, cell };
  validateBoard({ ...board, pieces: [...board.pieces, piece] });
  for (const part of footprint) await tx.insert('plant_cells', { plant_id: row.id, bed_id: beds.get(part)!.id });
  await tx.update('seed_inventory', seed.id, { redeemed_at: now });
  if (fertilizer) await tx.update('item_inventory', fertilizer.id,
    fertilizer.quantity === 1 ? { redeemed_at: now } : { quantity: fertilizer.quantity - 1 });
  const payload = plantView(row, now);
  deferEvent(tx, deps.clock, { accountId: account.id, topic: 'garden.planted', payload });
  return payload;
}

async function trophy(tx: Transaction, deps: AppDeps, account: AccountsRow, row: PlantsRow, appraisal: number, preserved: boolean) {
  const frame = row.eclipse_frame ? REACTIONS.eclipse.frame : row.lantern_frame ? 'black_lantern' : null;
  const provenance = row.purchased_provenance ? 'purchased' : row.exhibition_only ? 'exhibition' : 'earned';
  const tradeable = !preserved && provenance === 'earned' && !row.bound && row.gene_source !== 'day1_intro';
  const saved = await tx.insert('trophies', {
    id: deps.ids.next(), account_id: account.id, plant_id: row.id, species_id: row.species_id,
    appraisal: raidHazardAppraisal(raidFruit(row), appraisal),
    provenance, tradeable, ladder_eligible: tradeable, frame, created_at: deps.clock.now(),
    ...await trophyProvenance(tx, account, row, plantFromRow(row)),
  });
  if (row.lantern_frame && !(await tx.find('item_inventory', { account_id: account.id, item_id: 'black_lantern_frame' }, { limit: 1 })).length) {
    await tx.insert('item_inventory', {
      id: deps.ids.next(), account_id: account.id, item_id: 'black_lantern_frame', bound: true,
      source: 'black_lantern', acquired_at: deps.clock.now(),
    });
  }
  return { trophyId: saved.id, appraisal: saved.appraisal, frame, provenance, serial: saved.serial,
    ...(saved.gene ? { gene: saved.gene, ...(saved.gene_pattern !== null ? { genePattern: saved.gene_pattern } : {}) } : {}) };
}

async function terminalTelemetry(tx: Transaction, deps: AppDeps, account: AccountsRow, row: PlantsRow,
  terminal: TerminalState, suncoins: number, fee: number) {
  const envelope = {
    account_id: account.id, cohort_id: account.cohort_id, ts_ms: deps.clock.now(), config_version: deps.config.configVersion,
    tx_id: deps.ids.next(), balance_delta: suncoins === 0 ? [] : [{ currency: 'suncoins' as const, amount: suncoins }],
  };
  if (terminal === 'harvest' && account.harvests === 0 && (row.kind === 'flora' || row.kind === 'titan')) {
    await writeTelemetry(tx, deps.ids, 'app', { ...envelope, event: 'first_harvest', properties: { plant_id: row.id } });
  }
  if (suncoins > 0 || fee > 0) {
    await writeTelemetry(tx, deps.ids, 'app', {
      ...envelope, event: suncoins > 0 ? 'currency_minted' : 'currency_burned', properties: {},
      balance_delta: [{ currency: 'suncoins', amount: suncoins > 0 ? suncoins : -fee }],
    });
  }
}

async function finishPlant(tx: Transaction, deps: AppDeps, account: AccountsRow, row: PlantsRow,
  terminal: Exclude<TerminalState, 'shatter'>, fee = 0) {
  const now = deps.clock.now();
  const flora = row.kind === 'flora' || row.kind === 'titan';
  const plant = plantFromRow(row);
  const settlement = await settleFruitTerminal(tx, deps, { plantRow: row, terminal, fee });
  const seedIds: string[] = [];
  let specimen = null;
  if (terminal === 'harvest' && flora) {
    const day = utcDay(now);
    const key = { account_id: account.id, day };
    const fracture = await tx.get('fracture_daily', key);
    // The raid seam already settled all wallet and escrow legs. The harvest reducer supplies the trophy and seed entitlements.
    const harvested = harvestPlant({ ...plant, escrowClaim: 0 }, {
      nowMs: now, account: walletAccount(account.id), fracture: { day, seedsDropped: fracture?.seeds ?? 0 },
    });
    if (harvested.seeds.length) {
      if (fracture) await tx.update('fracture_daily', key, { seeds: harvested.fracture.seedsDropped });
      else await tx.insert('fracture_daily', { ...key, seeds: harvested.fracture.seedsDropped });
    }
    for (const seed of harvested.seeds) {
      const item = await tx.insert('seed_inventory', {
        id: deps.ids.next(), account_id: account.id, species_id: 'sp_rare_01', kind: 'flora',
        ...seed, source: 'fracture', acquired_at: now,
      });
      seedIds.push(item.id);
    }
    collectDiscovery(tx, account, row, now, 'harvest');
    specimen = await trophy(tx, deps, account, row, harvested.appraisal, false);
    await recordHarvest(tx, deps, account.id, row.strikes.length);
  } else if (terminal === 'preserve') {
    specimen = await trophy(tx, deps, account, row, plantAppraisal(plant), true);
  }
  // Harvest and preserve both keep permanent visual proof of a genetic specimen; Preserve is never required.
  const herbarium = terminal === 'harvest' || terminal === 'preserve'
    ? await recordHerbarium(tx, deps, account, row, terminal, specimen && { id: specimen.trophyId, appraisal: specimen.appraisal }, now)
    : null;
  await savePlant(tx, settlement.plantRow, { ...plantFromRow(settlement.plantRow), terminal }, { terminal_at: now });
  await terminalTelemetry(tx, deps, account, row, terminal, settlement.suncoins, fee);
  const payload = {
    plantId: row.id, terminal, suncoins: settlement.suncoins, trophy: specimen, fractureSeedIds: seedIds,
    ...(flora && row.strikes.length >= 2 ? { weightGrams: row.weight_grams } : {}),
    ...(herbarium ? { herbariumEntryId: herbarium.id } : {}),
  };
  deferEvent(tx, deps.clock, { accountId: account.id, topic: 'garden.terminal', payload });
  return payload;
}

async function graft(tx: Transaction, deps: AppDeps, garden: Garden, input: GraftAction): Promise<Json> {
  const now = deps.clock.now();
  ensureUnlocked(garden.account, 'graft', now);
  if (input.plantId === input.partnerPlantId) throw new HttpError(422, 'INVALID_GRAFT', 'Pick two different plants.');
  const a = ownedPlant(garden, input.plantId, now);
  const b = ownedPlant(garden, input.partnerPlantId, now);
  const parents = [a, b];
  if (parents.some(parent => parent.provenance !== 'ordinary' || (parent.kind !== 'flora' && parent.kind !== 'titan'))) {
    throw new HttpError(409, 'INVALID_GRAFT', 'You need two plants with fruit to graft.');
  }
  try {
    assertCanGraft(plantFromRow(a), plantFromRow(b));
  } catch (error) {
    if (error instanceof EngineError && error.code === 'GHOST_STERILE') {
      throw new HttpError(409, 'GHOST_STERILE', 'Ghost specimens are sterile and can’t be grafted.');
    }
    throw error;
  }
  const rarityOrder = ['common', 'rare', 'epic', 'mythic', 'prismatic'];
  const rarity = rarityOrder.indexOf(a.rarity) <= rarityOrder.indexOf(b.rarity) ? a.rarity : b.rarity;
  const hash = createHash('sha256').update(JSON.stringify([a.species_id, b.species_id].sort())).digest('hex');
  const aResult = await finishPlant(tx, deps, garden.account, a, 'graft', provisional.graftFee);
  const bResult = await finishPlant(tx, deps, garden.account, b, 'graft');
  const seed = await tx.insert('seed_inventory', {
    id: deps.ids.next(), account_id: garden.account.id, kind: 'flora', species_id: 'sp_hybrid_' + hash.slice(0, 20),
    rarity, source: 'graft', acquired_at: now, purchased_entitlement: a.purchased_provenance || b.purchased_provenance,
    exhibition_only: a.exhibition_only || b.exhibition_only, bound: a.bound || b.bound,
    no_fracture_drop: a.no_fracture_drop || b.no_fracture_drop,
  });
  const payload = { seedId: seed.id, speciesId: seed.species_id, rarity, suncoins: aResult.suncoins + bResult.suncoins };
  deferEvent(tx, deps.clock, { accountId: garden.account.id, topic: 'garden.grafted', payload });
  return payload;
}

function guardQueued(garden: Garden) {
  const pending = new Set(garden.offline.queue.map(strike => strike.plantId));
  return ({ plant }: { plant: { id: string } }) => {
    if (pending.has(plant.id)) {
      throw new HttpError(409, 'QUEUED_STRIKE_PENDING', 'Resolve the waiting strike on this plant first.');
    }
    return 'apply' as const;
  };
}

async function fireJar(tx: Transaction, deps: AppDeps, garden: Garden,
  action: Extract<GardenAction, { kind: 'first-front' | 'storm-rack' }>): Promise<Json> {
  const now = deps.clock.now();
  const id = garden.account.id;
  const draw = action.kind === 'first-front'
    ? await drawFirstFront(tx, id, action.input, now)
    : await drawStormRack(tx, id, action.input, now);
  const { weather, provenance, identity } = draw;
  const seed = createHmac('sha256', deps.config.serverSecret).update('garden-jar\0')
    .update(JSON.stringify([id, ...identity])).digest('hex');
  const storm = { weather, wind: action.input.wind };
  const discard = action.input.discard === true;
  const result = discard ? { board: garden.board, events: [] } : unleashJar(garden.board, storm, {
    ...liveStormOptions({ seed }, id, now), provenance, strikeGate: guardQueued(garden), openGardenArt: gardenArt(garden.plants),
  });
  if (!discard && !result.events.some(event => event.kind === 'resolution')) {
    const message = action.kind === 'first-front'
      ? 'Plant a Sprint Seed in the free bed, wait until it is ready, or choose another jar or wind.'
      : 'Wait for a plant to be ready, or choose another jar or wind.';
    throw new HttpError(409, 'NO_ELIGIBLE_STRIKES', message);
  }
  const payload = await persistStorm(tx, deps, garden.account, garden.plants, result, now, {
    ...storm, source: 'jar', identity,
  });
  return { ...draw.view, storm: payload! };
}

async function bottle(tx: Transaction, deps: AppDeps, garden: Garden, input: BottleAction): Promise<Json> {
  const now = deps.clock.now();
  const id = garden.account.id;
  const front = await tx.get('first_front', id);
  if (firstFrontActive(front, now)) throw new HttpError(409, 'FIRST_FRONT_ACTIVE', 'Finish First Front to use bottles.');
  if (!front) ensureUnlocked(garden.account, 'bottle', now);
  const current = await tx.get('bottle_state', id);
  const bottleState: BottleState = {
    ...(current?.last_bottled_day == null ? {} : { lastBottledDay: current.last_bottled_day }),
    ...(current?.weather == null || current.expires_at === null ? {} : {
      jar: { weather: current.weather, expiresAtMs: current.expires_at },
    }),
  };
  const epoch = epochFromRow(await ensureWeatherEpoch(tx, deps, weatherEpochId(now)));
  let next: BottleState;
  if (input.action === 'capture') {
    next = bottleStorm(bottleState, epoch.storm, now, 'personal');
  } else {
    const seed = weatherEpochSeed(deps.config.serverSecret, -(bottleState.lastBottledDay ?? 0) - 1);
    const result = unleashBottle(bottleState, garden.board, input.wind, 'personal', {
      ...liveStormOptions({ ...epoch, seed }, id, now), strikeGate: guardQueued(garden), openGardenArt: gardenArt(garden.plants),
    });
    await persistStorm(tx, deps, garden.account, garden.plants, result, now, {
      source: 'bottle', identity: [bottleState.jar!.expiresAtMs], weather: bottleState.jar!.weather, wind: input.wind,
    });
    next = result.bottle;
  }
  const fields = {
    last_bottled_day: next.lastBottledDay ?? null, weather: next.jar?.weather ?? null, expires_at: next.jar?.expiresAtMs ?? null,
  };
  if (current) await tx.update('bottle_state', id, fields);
  else await tx.insert('bottle_state', { account_id: id, ...fields });
  const payload = { action: input.action, bottle: next.jar ?? null };
  deferEvent(tx, deps.clock, { accountId: id, topic: 'garden.bottled-storm', payload });
  return payload;
}

async function toggle(tx: Transaction, deps: AppDeps, garden: Garden, input: BedToggle, lantern: boolean): Promise<Json> {
  const accountId = garden.account.id;
  const bed = ownedBed(garden, input.bedId);
  const row = [...garden.plants.values()].find(plant => plant.bed_id === bed.id);
  if (lantern) {
    ensureUnlocked(garden.account, 'lantern', deps.clock.now());
    const current = (await tx.get('accounts', accountId))?.lantern_bed_id ?? null;
    const next = input.enabled ? bed.id : current === bed.id ? null : current;
    await tx.update('accounts', accountId, { lantern_bed_id: next });
    if (input.enabled && row && row.strikes.length >= RAID.lantern.beaconStacks) {
      const updated = await tx.update('plants', row.id, { lantern_frame: true });
      await noteBeacon(tx, deps, updated);
    }
  } else {
    await tx.update('beds', bed.id, { overnight_risk_hold: input.enabled });
    if (row) await tx.update('plants', row.id, { overnight_risk_hold: input.enabled });
  }
  const payload = { bedId: bed.id, enabled: input.enabled };
  deferEvent(tx, deps.clock, { accountId, topic: lantern ? 'garden.black-lantern' : 'garden.overnight-risk-hold', payload });
  return payload;
}

async function speedUpPlant(tx: Transaction, deps: AppDeps, garden: Garden, input: PlantAction): Promise<Json> {
  const now = deps.clock.now();
  const row = garden.plants.get(input.plantId);
  if (!row) throw new HttpError(404, 'PLANT_NOT_FOUND', 'This plant is unavailable.');
  if (row.state === 'COMMITTED' || row.harvest_disabled) {
    throw new HttpError(409, 'PLANT_COMMITTED', 'This plant is being raided. Wait for the raid to end.');
  }
  if (row.ready_at <= now) throw new HttpError(409, 'PLANT_ALREADY_READY', 'This plant is already ready.');
  const items = await tx.find('item_inventory', {
    account_id: garden.account.id, item_id: 'speed_grow_fertilizer', redeemed_at: null, revoked_at: null,
  }, { gt: { quantity: 0 }, orderBy: [['acquired_at', 'asc']], forUpdate: true });
  const fertilizer = items[0];
  if (!fertilizer) {
    throw new HttpError(409, 'FERTILIZER_UNAVAILABLE', 'No Speed-Grow Fertilizer in your bag. Win a Gauntlet chest or watch an ad.');
  }
  await tx.update('item_inventory', fertilizer.id,
    fertilizer.quantity === 1 ? { redeemed_at: now } : { quantity: fertilizer.quantity - 1 });
  const nextReadyAt = Math.max(now, row.ready_at - SPEED_UP_MS);
  const updated = await tx.update('plants', row.id, { ready_at: nextReadyAt });
  const remaining = items.reduce((sum, item) => sum + item.quantity, 0) - 1;
  const payload = { ...plantView(updated, now), reducedMs: row.ready_at - nextReadyAt, remainingFertilizers: remaining };
  deferEvent(tx, deps.clock, { accountId: garden.account.id, topic: 'garden.sped-up', payload });
  return payload;
}

async function unlockNextBeds(tx: Transaction, deps: AppDeps, garden: Garden): Promise<Json> {
  const now = deps.clock.now();
  const accountId = garden.account.id;
  if (!(await tx.get('ftue_entitlements', accountId))) {
    throw new HttpError(409, 'FTUE_REQUIRED', 'Finish the tutorial to expand your conservatory.');
  }
  const currentUnlocked = garden.beds.filter(bed => bed.unlocked_at !== null).length;
  const nextTier = BED_EXPANSION_TIERS.find(tier => tier.beds > currentUnlocked);
  if (!nextTier) {
    throw new HttpError(409, 'MAX_BEDS_UNLOCKED', 'All 16 conservatory beds are already unlocked.');
  }
  if (nextTier.beds > 4 && garden.board.columns === 2 && promptFor(garden.offline, now).state.queue.length > 0) {
    throw new HttpError(409, 'QUEUED_STRIKE_PENDING', 'Resolve your waiting strike before expanding the board.');
  }
  const { wallets } = await lockEconomyAccounts(tx, [accountId]);
  const wallet = wallets.get(accountId)!;
  if (wallet.suncoins < nextTier.suncoins) {
    throw new HttpError(409, 'INSUFFICIENT_SUNCOINS', `You need ${nextTier.suncoins} Suncoins to unlock ${nextTier.beds} beds.`);
  }
  await applyPostings(tx, { txId: deps.ids.next(), nowMs: now, reason: 'garden.bed-expansion' }, [
    { account: walletAccount(accountId), currency: 'suncoins', delta: -nextTier.suncoins },
    { account: 'sink:bed-expansion', currency: 'suncoins', delta: nextTier.suncoins },
  ]);
  const byNumber = new Map(garden.beds.map(bed => [bed.number, bed]));
  for (let number = 1; number <= nextTier.beds; number++) {
    const bed = byNumber.get(number);
    if (bed?.unlocked_at != null) continue;
    if (bed) await tx.update('beds', bed.id, { unlocked_at: now });
    else await addBed(tx, accountId, number, now);
  }
  const loaded = await loadBoard(tx, accountId);
  const state = garden.board.columns === loaded.board.columns ? garden.offline : {
    board: loaded.board, queue: [],
    ...(garden.offline.lastEpochId === undefined ? {} : { lastEpochId: garden.offline.lastEpochId }),
    ...(garden.offline.lastEpochAtMs === undefined ? {} : { lastEpochAtMs: garden.offline.lastEpochAtMs }),
  };
  await saveOfflineState(tx, accountId, { ...state, board: loaded.board });
  const unlockedBeds = loaded.beds.filter(bed => bed.unlocked_at !== null).map(bed => bed.number);
  const following = BED_EXPANSION_TIERS.find(tier => tier.beds > unlockedBeds.length) ?? null;
  const payload = { unlockedBeds, paidSuncoins: nextTier.suncoins, label: nextTier.label, nextTier: following };
  deferEvent(tx, deps.clock, { accountId, topic: 'garden.beds-unlocked', payload: { beds: unlockedBeds } });
  return payload;
}

export async function mutateGarden(deps: AppDeps, accountId: string, key: string, action: GardenAction) {
  if (action.kind === 'harvest' || action.kind === 'preserve' || action.kind === 'graft') {
    const prepared = await deps.store.transaction(tx => resolveDueWeather(tx, deps, accountId, replayPageSize));
    if (prepared.catchingUp) return replayPending;
  }
  return deps.store.transaction(async tx => {
    const resolved = await resolveDueWeather(tx, deps, accountId, replayPageSize, action.kind === 'move');
    if (resolved.catchingUp) return replayPending;
    return withIdempotency(tx, { accountId, key, body: action.input, nowMs: deps.clock.now(), scope: 'garden.' + action.kind }, async () => {
      const garden = await unlockBeds(tx, deps, resolved);
      let body: Json;
      switch (action.kind) {
        case 'plant': body = await plantSeed(tx, deps, garden, action.input); break;
        case 'move': body = await movePlant(tx, deps, garden, action.input); break;
        case 'graft': body = await graft(tx, deps, garden, action.input); break;
        case 'bottle-storm': body = await bottle(tx, deps, garden, action.input); break;
        case 'first-front':
        case 'storm-rack': body = await fireJar(tx, deps, garden, action); break;
        case 'speed-up': body = await speedUpPlant(tx, deps, garden, action.input); break;
        case 'unlock-beds': body = await unlockNextBeds(tx, deps, garden); break;
        case 'black-lantern':
        case 'overnight-risk-hold': body = await toggle(tx, deps, garden, action.input, action.kind === 'black-lantern'); break;
        default: {
          const row = ownedPlant(garden, action.input.plantId, deps.clock.now());
          if (action.kind === 'preserve' && row.kind !== 'flora' && row.kind !== 'titan') {
            throw new HttpError(409, 'PRESERVE_UNAVAILABLE', 'You can only preserve a plant with fruit.');
          }
          body = await finishPlant(tx, deps, garden.account, row, action.kind, action.kind === 'preserve' ? provisional.preserveFee : 0);
        }
      }
      return { status: 200, body };
    });
  });
}

function promptFor(state: OfflineState, now: number) {
  const next = nextLoginPrompt(state, now);
  const index = next.prompt ? state.queue.indexOf(next.prompt.strike) : state.queue.length;
  const blocked = state.queue.slice(0, index).some(entry => state.board.pieces.some(piece =>
    isFlora(piece) && piece.plant.id === entry.plantId && piece.plant.harvestDisabled));
  return blocked ? { state, prompt: null } : next;
}

function frozenQueue(state: OfflineState) {
  const committed = new Set(state.board.pieces.filter(isFlora).filter(piece => piece.plant.harvestDisabled)
    .map(piece => piece.plant.id));
  return state.queue.filter(entry => committed.has(entry.plantId));
}

function promptView(accountId: string, prompt: ReturnType<typeof promptFor>['prompt']) {
  if (!prompt) return null;
  return {
    promptId: promptIdentity(accountId, prompt), plantId: prompt.strike.plantId, epochId: prompt.strike.epoch.id,
    weather: prompt.strike.weather, depth: prompt.plan.depth, reaction: prompt.plan.reaction.id, reactionClass: prompt.plan.reaction.class,
    shatterPercent: prompt.shatterPercent, interceptPercent: prompt.interceptPercent,
  };
}

export async function resolveQueuedStrike(deps: AppDeps, accountId: string, action: QueuedChoice) {
  return deps.store.transaction(async tx => {
    const garden = await resolveDueWeather(tx, deps, accountId, replayPageSize);
    if (garden.catchingUp) return replayPending;
    const now = deps.clock.now();
    const scope = 'garden.queued-strike';
    const { state, prompt } = promptFor(garden.offline, now);
    if ((!prompt || promptIdentity(accountId, prompt) !== action.promptId) &&
        !await tx.get('idempotency_keys', { account_id: accountId, scope, key: action.promptId })) {
      return { status: 409, body: {
        error: { code: 'STALE_PROMPT', message: 'That strike already passed.' },
        nextPrompt: promptView(accountId, prompt),
      } };
    }
    return withIdempotency(tx, {
      accountId, scope, key: action.promptId, body: action, nowMs: now,
    }, async () => {
      if (!prompt) throw new StoreError('constraint');
      const row = ownedPlant(garden, prompt.strike.plantId, now);
      let next: OfflineState;
      let harvest = null;
      if (action.choice === 'harvest') {
        harvest = await finishPlant(tx, deps, garden.account, row, 'harvest');
        next = { ...state, queue: state.queue.filter(strike => strike.plantId !== row.id), board: (await loadBoard(tx, accountId)).board };
      } else {
        await recordVoluntaryHold(tx, deps, accountId, prompt.plan.depth);
        const resolved = resolveLoginChoice(state, 'hold', { userId: accountId, nowMs: now, openGardenArt: gardenArt(garden.plants) });
        await persistStorm(tx, deps, garden.account, garden.plants,
          { events: resolved.events, board: resolved.state.board }, now, {
            source: 'queued', identity: [action.promptId], weather: prompt.strike.weather, wind: prompt.strike.epoch.storm.wind,
          });
        const queue = [...new Set([...resolved.state.queue, ...frozenQueue(state)])];
        const position = new Map(state.queue.map((strike, index) => [strike, index]));
        queue.sort((a, b) => a.epoch.id - b.epoch.id ||
          (position.get(a) ?? state.queue.length) - (position.get(b) ?? state.queue.length));
        next = { ...resolved.state, queue };
      }
      const result = promptFor(next, now);
      await saveOfflineState(tx, accountId, result.state);
      return { status: 200, body: { resolvedPromptId: action.promptId, harvest, nextPrompt: promptView(accountId, result.prompt) } };
    });
  });
}

async function displayedTrophies(tx: Transaction, accountId: string) {
  const owned = { account_id: accountId, retired_at: null };
  const preserved = new Map((await tx.find('plants', { account_id: accountId, state: 'PRESERVE' })).map(row => [row.id, row]));
  const trophies = (await Promise.all([
    tx.find('trophies', { ...owned, provenance: 'heirloom' }),
    tx.find('trophies', { ...owned, provenance: 'auction_purchase' }),
    ...[...preserved.keys()].map(plant_id => tx.find('trophies', { ...owned, plant_id })),
  ])).flat().sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));
  const display = [];
  for (const trophy of new Map(trophies.map(row => [row.id, row])).values()) {
    const plant = trophy.plant_id === null ? undefined : preserved.get(trophy.plant_id) ?? await tx.get('plants', trophy.plant_id);
    const strikes = plant?.strikes ?? [];
    const reactions = strikes.slice(1).flatMap((weather, index) => {
      const { id } = matchReaction(strikes[index], weather, 0);
      return id === null ? [] : [id];
    });
    display.push({ trophyId: trophy.id, speciesId: trophy.species_id, rarity: plant?.rarity ?? null,
      kind: plant?.kind ?? null, appraisal: trophy.appraisal, weightGrams: strikes.length >= 2 ? plant!.weight_grams : null,
      strikes, reactions, goodReactions: plant?.good_reactions ?? null, provenance: trophy.provenance,
      frame: trophy.frame, tradeable: trophy.tradeable, createdAtMs: trophy.created_at,
      gene: trophy.gene, genePattern: trophy.gene_pattern, peakShatterPercent: trophy.peak_shatter_pp,
      stormsSurvived: trophy.storms_survived, cultivatedBy: trophy.cultivated_by, serial: trophy.serial });
  }
  return display;
}

export async function syncDelta(deps: AppDeps, accountId: string, cursor: number) {
  const now = deps.clock.now();
  await reconcileMissedAdRewards(deps, now, accountId).catch(() => undefined);
  const outgoing = await deps.store.read(async tx => {
    const [locked, committed] = await Promise.all([
      tx.find('raids', { attacker_id: accountId, state: 'LOCKED' }, { lte: { commit_at: now } }),
      tx.find('raids', { attacker_id: accountId, state: 'COMMITTED' }, { lte: { commit_at: now } }),
    ]);
    return [...new Set([...locked, ...committed.filter(raid => raidDeadline(raid) <= now)].map(raid => raid.defender_id))];
  });
  for (const defender of outgoing) {
    await deps.store.transaction(tx => resolveDueWeather(tx, deps, defender, replayPageSize));
  }
  return deps.store.transaction(async tx => {
    const garden = await resolveDueWeather(tx, deps, accountId, replayPageSize);
    const now = deps.clock.now();
    const progress = await recordActiveDay(tx, deps, accountId);
    const expanded = garden.catchingUp ? garden : await unlockBeds(tx, deps, { ...garden, account: progress });
    const { state, prompt } = garden.catchingUp ? { state: expanded.offline, prompt: null } : promptFor(expanded.offline, now);
    if (state.queue.length !== expanded.offline.queue.length) await saveOfflineState(tx, accountId, state);
    await renewPresence(tx, accountId, now);
    const plants = [...expanded.plants.values()].map(row => ({
      ...plantView(row, now),
      cells: plantCells(expanded, row),
    }));
    const wallet = await tx.get('wallets', accountId);
    if (!wallet) throw new StoreError('missing');
    const [seeds, items] = await Promise.all([
      tx.find('seed_inventory', { account_id: accountId, redeemed_at: null, revoked_at: null }),
      tx.find('item_inventory', { account_id: accountId, redeemed_at: null, revoked_at: null }, { gt: { quantity: 0 } }),
    ]);
    const firstFront = firstFrontView(await tx.get('first_front', accountId), now);
    const stormRacks = await availableRacks(tx, accountId, now);
    const inventory = {
      seeds: seeds.filter(seed => seed.provenance !== 'first_front' || firstFront?.active)
        .map(seed => ({ seedId: seed.id, speciesId: seed.species_id, rarity: seed.rarity, kind: seed.kind,
          source: seed.source, provenance: seed.provenance, growthOverrideMs: seed.growth_override_ms, bound: seed.bound,
          ...(seed.source === mysteryBulbSource ? { mysteryBulb: true } : {}) })),
      items: items.map(item => ({ inventoryId: item.id, itemId: item.item_id, quantity: item.quantity })),
    };
    await flushEvents(tx);
    const events = await readEvents(tx, accountId, cursor);
    const compensations = await pendingAdCompensations(tx, accountId);
    const bottle = await tx.get('bottle_state', accountId);
    const bottledStorm = bottle?.weather != null && bottle.expires_at !== null && bottle.expires_at > now
      ? { weather: bottle.weather, expiresAtMs: bottle.expires_at } : null;
    return {
      cursor: events.at(-1)?.id ?? cursor, hasMore: events.length === eventPageSize, events, catchingUp: garden.catchingUp,
      pendingAdCompensations: compensations, bottledStorm, ownedTrophies: await displayedTrophies(tx, accountId),
      weatherEpochId: state.lastEpochId ?? null, nextPrompt: promptView(accountId, prompt),
      garden: { rows: expanded.board.rows, columns: expanded.board.columns, plants, firstFront, stormRacks,
        beds: expanded.beds.filter(bed => bed.unlocked_at !== null).map(bed => ({
          bedId: bed.id, number: bed.number, cell: bedCell(bed.number, expanded.board.columns), overnightRiskHold: bed.overnight_risk_hold,
        })), lanternBedId: progress.lantern_bed_id },
      suncoins: wallet.suncoins, inventory,
    };
  });
}
