import {
  bottleStorm, DAILY_STORM, defaultQuietHours, ECONOMY, editQuietHours, EngineError, growthReadyAt, harvestPlant,
  isFlora, nextLoginPrompt, pieceCell, RAID, raidBeacon, resolveLoginChoice, rollWeight, rollWeightAtLeast, spendableSuncoins, unleashBottle, utcDay,
  FIRST_FRONT, WEATHER, type BoardPiece, type Wind,
} from '@bloomshock/engine';
import { bedCell, footprint, occupiedCells, relocate, resizeBoard, validateBeds } from './beds';
import { advanceFtue, finishWelcomePlanting, ftueAction, newPlant, tutorialSprout, type FtueAction } from './ftue';
import type { GardenDeps, LocalGarden, Seed } from './model';
import { endFirstFront, fireFirstFront, fireStormRack, firstFrontActive, type FirstFrontPick, type JarPick } from './racks';
import { advanceShop, buyLocalBellJar, buyLocalSeed } from './shop';
import { advanceWeather, applyStormLog, DAY_MS, EPOCH_MS, localEpoch, pruneQueue, stormOptions } from './weather';
import { recordStrike } from '../replay/record';

export type GardenAction =
  | { readonly type: 'ftue'; readonly action: FtueAction }
  | { readonly type: 'plant'; readonly seedId: string; readonly bed: number; readonly redirect?: Wind }
  | { readonly type: 'move'; readonly fromBed: number; readonly toBed: number }
  | { readonly type: 'harvest'; readonly plantId: string }
  | { readonly type: 'preserve'; readonly plantId: string }
  | { readonly type: 'graft'; readonly plantId: string; readonly partnerPlantId: string }
  | { readonly type: 'hold'; readonly plantId: string }
  | { readonly type: 'resolvePrompt'; readonly choice: 'harvest' | 'hold'; readonly promptId?: string }
  | { readonly type: 'buySeed'; readonly epochId: number; readonly slot: number }
  | { readonly type: 'buyBellJar'; readonly reservationId: string; readonly useVoucher?: boolean }
  | { readonly type: 'captureBottle' }
  | { readonly type: 'unleashBottle'; readonly wind: Wind }
  | ({ readonly type: 'fireFirstFront' } & FirstFrontPick)
  | ({ readonly type: 'fireStormRack'; readonly day: number; readonly rackNumber: number } & JarPick)
  | { readonly type: 'speedUp'; readonly plantId: string }
  | { readonly type: 'unlockBeds' }
  | { readonly type: 'setOvernight' | 'setLantern'; readonly bed: number; readonly enabled: boolean }
  | { readonly type: 'setQuietHours'; readonly startMinute: number; readonly durationMinutes: number; readonly utcOffsetMinutes?: number };

export function createLocalGarden(deps: GardenDeps, inviteCode?: string): LocalGarden {
  const now = deps.now();
  const userId = deps.id();
  const sproutId = deps.id();
  return {
    mode: 'demo', userId, createdAtMs: now, updatedAtMs: now,
    offline: { board: { rows: 2, columns: 2, pieces: [
      { kind: 'flora', cells: [1], plant: tutorialSprout(sproutId, deps.random) },
    ] }, queue: [] },
    unlockedBeds: 2, suncoins: 0, demoTickets: 0, seeds: [],
    species: { [sproutId]: 'sp_common_01' }, trophies: [], bottle: {}, overnightBeds: [],
    lanternBed: null, hasVoluntaryHold: false, quietHours: defaultQuietHours, utcOffsetMinutes: deps.utcOffsetMinutes?.(now) ?? 0,
    fracture: { day: utcDay(now), seedsDropped: 0 }, bellJar: [], purchasedSlots: [], events: [],
    ftue: { step: 'plant', primaryId: deps.id(), ...(inviteCode ? { inviterCode: inviteCode } : {}) },
  };
}

function gardenDay(garden: LocalGarden, now: number): number {
  return Math.floor((now - garden.createdAtMs) / DAY_MS);
}

function unlockTo(garden: LocalGarden, beds: number, now = garden.updatedAtMs): LocalGarden {
  // First Front plays out on the opening 2×2.
  if (beds <= garden.unlockedBeds || garden.offline.queue.length > 0 || firstFrontActive(garden.firstFront, now)) return garden;
  return { ...garden, unlockedBeds: beds, offline: resizeBoard(garden.offline, beds),
    demoTickets: garden.demoTickets + Number(garden.unlockedBeds < 6 && beds >= 6) };
}

export function enterLocalSession(garden: LocalGarden): LocalGarden {
  if (garden.ftue.step !== 'complete' || garden.unlockedBeds >= 6) return garden;
  return garden.offline.queue.length || firstFrontActive(garden.firstFront, garden.updatedAtMs) ? { ...garden, pendingSessionExpansion: true } : unlockTo(garden, 6);
}

export function tickLocalGarden(initial: LocalGarden, atMs: number, foregroundSinceMs: number | null): LocalGarden {
  const now = Math.max(atMs, initial.updatedAtMs);
  let garden = advanceFtue(initial, now);
  if (garden.ftue.step === 'complete') {
    // Run epochs against the old layout before opening more beds.
    garden = pruneQueue(advanceShop(advanceWeather(garden, now, foregroundSinceMs), now, foregroundSinceMs), now);
    const day = gardenDay(garden, now);
    const beds = day >= 8 ? 16 : day >= 4 ? 12 : day >= 2 ? 9 : day >= 1 || garden.pendingSessionExpansion ? 6 : garden.unlockedBeds;
    garden = unlockTo(endFirstFront(garden, now), beds, now);
    if (garden.unlockedBeds >= 6 && garden.pendingSessionExpansion) {
      const { pendingSessionExpansion: _expanded, ...expanded } = garden;
      garden = expanded;
    }
  }
  const { jar, ...captureRecord } = garden.bottle;
  const bottle = jar && jar.expiresAtMs <= now ? captureRecord : garden.bottle;
  return { ...garden, updatedAtMs: now, bottle };
}

export function localPrompt(garden: LocalGarden, now = garden.updatedAtMs) {
  return nextLoginPrompt(garden.offline, Math.max(now, garden.updatedAtMs)).prompt;
}

function getCell(garden: LocalGarden, bed: number): number {
  if (!Number.isInteger(bed) || bed < 1 || bed > garden.unlockedBeds) {
    throw new EngineError('BED_LOCKED', 'That bed is locked. Pick another.');
  }
  return bedCell(bed, garden.offline.board.columns);
}

function seedPiece(seed: Seed, cell: number, columns: number, now: number, deps: GardenDeps, redirect?: Wind): BoardPiece {
  if (seed.kind === 'flora' || seed.kind === 'titan') {
    const base = seed.provenance === 'first_front' ? FIRST_FRONT.baseValue : ECONOMY.seedClasses[seed.rarity === 'prismatic' ? 'mythic' : seed.rarity].baseValue;
    const plant = newPlant(deps.id(), seed.rarity,
      seed.kind === 'titan' ? base * DAILY_STORM.titanMultiplier : base,
      seed.weightFloorGrams === undefined ? rollWeight(deps.random) : rollWeightAtLeast(deps.random, seed.weightFloorGrams));
    return { kind: seed.kind, cells: footprint(seed.kind, cell, columns), plant: {
      ...plant, readyAtMs: seed.growthOverrideMs === undefined ? growthReadyAt(now, seed.rarity) : now + seed.growthOverrideMs,
      ...(seed.noFractureDrop === undefined ? {} : { noFractureDrop: seed.noFractureDrop }),
      ...(seed.provenance === undefined ? {} : { provenance: seed.provenance }),
    } };
  }
  if (seed.kind === 'copper_reed') {
    if (!redirect || !WEATHER.winds.includes(redirect)) throw new EngineError('INVALID_REDIRECT', 'Pick a direction for the Copper Reed.');
    return { kind: seed.kind, cell, redirect };
  }
  return { kind: seed.kind, cell };
}

function plantSeed(garden: LocalGarden, action: Extract<GardenAction, { type: 'plant' }>, deps: GardenDeps): LocalGarden {
  const now = garden.updatedAtMs;
  const seed = garden.seeds.find(entry => entry.id === action.seedId);
  if (!seed) throw new EngineError('SEED_NOT_FOUND', 'You don’t have that seed.');
  if (seed.kind === 'titan') requireDay(garden, 1);
  const cell = getCell(garden, action.bed);
  const board = garden.offline.board;
  const piece = seedPiece(seed, cell, board.columns, now, deps, action.redirect);
  const next = { ...board, pieces: [...board.pieces, piece] };
  validateBeds(next, garden.unlockedBeds);
  const ftue = garden.ftue.step === 'welcome_plant' ? { ...garden.ftue,
    welcomeBeds: { ...garden.ftue.welcomeBeds, [seed.growthOverrideMs === undefined ? 'mythic' : 'sprout']: action.bed },
  } : garden.ftue;
  return finishWelcomePlanting({
    ...garden, ftue, offline: { ...garden.offline, board: next }, seeds: garden.seeds.filter(entry => entry !== seed),
    species: isFlora(piece) ? { ...garden.species, [piece.plant.id]: seed.speciesId } : garden.species,
  });
}

function settleHarvest(garden: LocalGarden, harvest: ReturnType<typeof harvestPlant>, deps: GardenDeps): LocalGarden {
  const id = harvest.plant.id;
  const seeds = harvest.seeds.map(seed => ({
    id: deps.id(), kind: 'flora' as const, speciesId: 'sp_rare_01', rarity: seed.rarity, noFractureDrop: seed.no_fracture_drop,
  }));
  const { [id]: speciesId = 'flora', ...species } = garden.species;
  return {
    ...garden, species, suncoins: garden.suncoins + harvest.defenderSuncoins, fracture: harvest.fracture,
    seeds: [...garden.seeds, ...seeds],
    trophies: [...garden.trophies, { id, speciesId, appraisal: harvest.appraisal, heirloom: false }],
    offline: { ...garden.offline, queue: garden.offline.queue.filter(strike => strike.plantId !== id),
      board: { ...garden.offline.board, pieces: garden.offline.board.pieces.filter(piece => !isFlora(piece) || piece.plant.id !== id) } },
  };
}

function requireDay(garden: LocalGarden, day: number) {
  if (gardenDay(garden, garden.updatedAtMs) < day) throw new EngineError('NOT_UNLOCKED', `Available on Day ${day}.`);
}

export function applyLocalAction(garden: LocalGarden, action: GardenAction, deps: GardenDeps): LocalGarden {
  const now = garden.updatedAtMs;
  if (action.type === 'ftue') return ftueAction(garden, action.action, deps);
  if (action.type === 'setQuietHours') {
    const offset = action.utcOffsetMinutes ?? deps.utcOffsetMinutes?.(now) ?? garden.utcOffsetMinutes;
    if (!Number.isInteger(offset) || Math.abs(offset) > 14 * 60) {
      throw new EngineError('INVALID_TIME_ZONE', 'Your time zone didn’t work. Check your phone’s clock.');
    }
    return { ...garden, quietHours: editQuietHours(garden.quietHours, action.startMinute, action.durationMinutes,
      now, offset), utcOffsetMinutes: offset };
  }
  if (action.type === 'plant' && garden.ftue.step === 'welcome_plant') return plantSeed(garden, action, deps);
  if (garden.ftue.step !== 'complete') throw new EngineError('FTUE_INCOMPLETE', 'Finish the tutorial first.');
  const board = garden.offline.board;
  switch (action.type) {
    case 'plant': return plantSeed(garden, action, deps);
    case 'move': {
      const from = getCell(garden, action.fromBed);
      const to = getCell(garden, action.toBed);
      const piece = board.pieces.find(piece => occupiedCells(piece).includes(from));
      if (!piece) throw new EngineError('BED_EMPTY', 'There is nothing in that bed.');
      if (from === to) return garden;
      if (isFlora(piece) && garden.offline.queue.some(strike => strike.plantId === piece.plant.id)) {
        throw new EngineError('STRIKE_PENDING', 'A strike is waiting. Harvest or hold before you move this.');
      }
      const next = { ...board, pieces: relocate(board.pieces, from, to, board.columns) };
      validateBeds(next, garden.unlockedBeds);
      return { ...garden, offline: { ...garden.offline, board: next } };
    }
    case 'harvest': {
      const target = board.pieces.filter(isFlora).find(piece => piece.plant.id === action.plantId);
      if (!target) throw new EngineError('PLANT_NOT_FOUND', 'That plant is gone.');
      return settleHarvest(garden, harvestPlant(target.plant, { nowMs: now, account: garden.userId, fracture: garden.fracture }), deps);
    }
    case 'preserve':
    case 'graft': throw new EngineError('SERVER_REQUIRED', 'Go online to graft or preserve plants.');
    case 'hold': {
      const target = board.pieces.filter(isFlora).find(piece => piece.plant.id === action.plantId);
      if (!target) throw new EngineError('PLANT_NOT_FOUND', 'That plant is gone.');
      return target.plant.strikes.length >= RAID.beaconStacks
        ? { ...garden, hasVoluntaryHold: true } : garden;
    }
    case 'resolvePrompt': {
      const { prompt, state } = nextLoginPrompt(garden.offline, now);
      const id = prompt && localPromptId(prompt.strike);
      if (action.promptId !== undefined && id !== action.promptId) throw new EngineError('STALE_PROMPT', 'That strike already passed.');
      const result = resolveLoginChoice(garden.offline, action.choice, { nowMs: now, userId: garden.userId, fracture: garden.fracture });
      const strike = prompt?.strike;
      const replayLog = action.choice === 'hold' && strike && typeof strike.epoch.seed === 'string' ? recordStrike(garden, {
        kind: 'queued', atMs: now, weather: strike.weather, wind: strike.epoch.storm.wind, seed: strike.epoch.seed, target: strike,
        reserved: [...(state.loginProgress?.epochId === strike.epoch.id ? state.loginProgress.cells : []),
          ...state.queue.slice(1).filter(entry => entry.epoch.id === strike.epoch.id).map(entry => entry.cell)],
        ...(strike.epoch.inversion ? { inversion: strike.epoch.inversion } : {}),
      }) : undefined;
      const next = { ...garden, offline: result.state, hasVoluntaryHold: garden.hasVoluntaryHold || action.choice === 'hold',
        ...(replayLog ? { replayLog } : {}) };
      return result.harvest ? settleHarvest(next, result.harvest, deps) : applyStormLog(next, {
        atMs: now, weather: prompt?.strike.weather ?? 'clear', events: result.events,
      });
    }
    case 'buySeed': return buyLocalSeed(garden, deps, action.epochId, action.slot);
    case 'buyBellJar':
      if (action.useVoucher) throw new EngineError('OFFLINE_VOUCHER', 'Go online to use guild vouchers.');
      return buyLocalBellJar(garden, deps, action.reservationId);
    case 'captureBottle': {
      requireDay(garden, 2);
      const epoch = localEpoch(garden.userId, Math.floor(now / EPOCH_MS));
      return { ...garden, bottle: bottleStorm(garden.bottle, epoch.storm, now, 'personal') };
    }
    case 'unleashBottle': {
      if (localPrompt(garden)) throw new EngineError('STRIKE_PENDING', 'A strike is waiting. Harvest or hold before you release this storm.');
      if (firstFrontActive(garden.firstFront, now)) throw new EngineError('FIRST_FRONT_ACTIVE', 'Finish First Front to use bottles.');
      requireDay(garden, 2);
      const weather = garden.bottle.jar?.weather ?? 'clear';
      const epoch = { ...localEpoch(garden.userId, Math.floor(now / EPOCH_MS)), seed: `bottle:${garden.bottle.lastBottledDay}` };
      const result = unleashBottle(garden.bottle, board, action.wind, 'personal', stormOptions(garden.userId, epoch.seed, now));
      const replayLog = result.events.some(event => event.kind === 'resolution') ? recordStrike(garden, {
        kind: 'bottle', atMs: now, weather, wind: action.wind, seed: epoch.seed,
      }) : undefined;
      return applyStormLog({ ...garden, bottle: result.bottle, offline: { ...garden.offline, board: result.board },
        ...(replayLog ? { replayLog } : {}) },
        { atMs: now, weather, wind: action.wind, events: result.events });
    }
    case 'fireFirstFront': return fireFirstFront(garden, action);
    case 'fireStormRack': return fireStormRack(garden, action);
    case 'speedUp': {
      const target = board.pieces.filter(isFlora).find(piece => piece.plant.id === action.plantId);
      if (!target) throw new EngineError('PLANT_NOT_FOUND', 'That plant is gone.');
      const nextReady = Math.max(now, (target.plant.readyAtMs ?? now) - 15 * 60_000);
      const pieces = board.pieces.map(piece =>
        isFlora(piece) && piece.plant.id === action.plantId ? { ...piece, plant: { ...piece.plant, readyAtMs: nextReady } } : piece);
      return { ...garden, offline: { ...garden.offline, board: { ...board, pieces } } };
    }
    case 'unlockBeds': {
      const tiers = [{ beds: 6, cost: 300 }, { beds: 9, cost: 800 }, { beds: 12, cost: 1_600 }, { beds: 16, cost: 3_000 }];
      const next = tiers.find(tier => tier.beds > garden.unlockedBeds);
      if (!next) throw new EngineError('MAX_BEDS', 'All 16 beds are already unlocked.');
      if (garden.suncoins < next.cost) throw new EngineError('INSUFFICIENT_SUNCOINS', `You need ${next.cost} Suncoins to unlock ${next.beds} beds.`);
      return {
        ...garden,
        suncoins: garden.suncoins - next.cost,
        unlockedBeds: next.beds,
        offline: resizeBoard(garden.offline, next.beds),
      };
    }
    case 'setOvernight':
      getCell(garden, action.bed);
      return { ...garden, overnightBeds: [...garden.overnightBeds.filter(bed => bed !== action.bed),
        ...(action.enabled ? [action.bed] : [])], hasVoluntaryHold: garden.hasVoluntaryHold || action.enabled };
    case 'setLantern':
      getCell(garden, action.bed);
      requireDay(garden, 8);
      return { ...garden, lanternBed: action.enabled ? action.bed : garden.lanternBed === action.bed ? null : garden.lanternBed };
  }
}

export function localPromptId(strike: NonNullable<ReturnType<typeof localPrompt>>['strike']): string {
  return [strike.epoch.id, strike.plantId, strike.weather].join(':');
}

export function localBeacon(garden: LocalGarden, bed: number) {
  const cell = getCell(garden, bed);
  const piece = garden.offline.board.pieces.filter(isFlora).find(piece => pieceCell(piece) === cell);
  if (!piece) return null;
  const { plant } = piece;
  return raidBeacon({
    balance: garden.suncoins, charges: 0, shields: 0, voluntaryHold: garden.hasVoluntaryHold,
    ...(garden.lanternBed === null ? {} : { lanternBedId: String(garden.lanternBed) }),
  }, {
    owner: garden.userId, bedId: String(bed), stacks: plant.strikes.length, releasedTransfers: plant.releasedTransfers,
    suncoins: spendableSuncoins(plant.baseValue, plant.strikes.length, plant.goodReactions, plant.weightGrams),
    overnight: garden.overnightBeds.includes(bed),
    ...(plant.beaconCloakedUntilMs === undefined ? {} : { cloakUntil: plant.beaconCloakedUntilMs }),
  }, { quiet: garden.quietHours, offsetMinutes: garden.utcOffsetMinutes }, garden.updatedAtMs);
}
