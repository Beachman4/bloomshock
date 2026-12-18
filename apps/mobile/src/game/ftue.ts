import {
  cutRaidVine, ECONOMY, earnNpcRaidReward, EngineError, isFlora, plantAppraisal, RAID,
  raidAttackerView, resolveRaid, resolveSingleStrike, rollWeight, startRaidGame, uniformDraw,
  type Plant, type RaidState, type StrikeWeather,
} from '@bloomshock/engine';
import { startFirstFront } from './racks';
import type { FtueStep, GardenDeps, LocalGarden, Seed } from './model';
import { recordStrike } from '../replay/record';

const HARVEST_SUNCOINS = 500;
export const FTUE_RAID_SUNCOINS = 100;
const RAID_SUNCOINS = FTUE_RAID_SUNCOINS;
/** Heavy enough to burst the roof. The product matches the original 400 at 5 kg, so every appraisal is unchanged. */
export const FTUE_PLANT = { baseValue: 8, weightGrams: 250_000 } as const;
export const FTUE_SIREN_MS = 10_000;
export const FTUE_WHAT_IF_MS = 8_000;
export const FTUE_CONSIGNMENT_MS = 4_000;
export const FTUE_ACCELERATED_GROWTH_MS = 180_000;
export const FTUE_CONSIGNMENT_SEEDS = [
  { rarity: 'mythic', kind: 'flora', speciesId: 'sp_mythic_01' },
  { rarity: 'common', kind: 'flora', speciesId: 'sp_common_01', growthOverrideMs: FTUE_ACCELERATED_GROWTH_MS },
] as const satisfies readonly Omit<Seed, 'id'>[];
const raidId = 'tutorial:mara';
const npcId = 'npc:mara';
const raidDurationMs = RAID.miniGameSeconds * 1_000;

export type FtueAction =
  | { readonly kind: 'plant' | 'first_storm' | 'lightning' | 'blood_moon' | 'aurora' | 'harvest' | 'north_wing' |
      'start_raid' | 'leave_raid' | 'claim_consignment' | 'complete' }
  | { readonly kind: 'siren_choice'; readonly choice: 'harvest' | 'hold' }
  | { readonly kind: 'cut'; readonly slot: number };

export function newPlant(id: string, rarity: Plant['rarity'], baseValue: number, weightGrams: number): Plant {
  return {
    id, rarity, baseValue, weightGrams, strikes: [], checksUsed: 0, goodReactions: 0,
    glassShell: false, overloadUsed: false, releasedTransfers: 0,
  };
}

function phase(garden: LocalGarden, step: FtueStep, deadlineMs?: number): LocalGarden {
  const { deadlineMs: _old, ...ftue } = garden.ftue;
  return { ...garden, ftue: { ...ftue, step, ...(deadlineMs === undefined ? {} : { deadlineMs }) } };
}

function expect(garden: LocalGarden, step: FtueStep) {
  if (garden.ftue.step !== step) throw new EngineError('FTUE_ORDER', 'Finish this step first.');
}

function scriptedStrike(garden: LocalGarden, weather: StrikeWeather, atMs: number): LocalGarden {
  const { board, events } = resolveSingleStrike(garden.offline.board, { cell: 0, weather, source: 'weather' }, {
    nowMs: atMs, decideShatter: () => false, fixedWeight: true,
  });
  const replayLog = recordStrike(garden, { kind: 'scripted', cell: 0, atMs, weather, wind: 'N' });
  return { ...garden, offline: { ...garden.offline, board }, ...(replayLog ? { replayLog } : {}),
    events: [...garden.events, { atMs, weather, events }] };
}

function tutorialHarvest(garden: LocalGarden): LocalGarden {
  const primary = garden.offline.board.pieces.find(piece => isFlora(piece) && piece.plant.id === garden.ftue.primaryId);
  if (!primary || !isFlora(primary)) throw new EngineError('FTUE_PLANT_MISSING', 'Something went wrong. Restart the game.');
  const granted = garden.trophies.some(trophy => trophy.id === primary.plant.id && trophy.heirloom);
  return phase({
    ...garden,
    suncoins: garden.suncoins + (granted ? 0 : HARVEST_SUNCOINS),
    trophies: granted ? garden.trophies : [...garden.trophies, {
      id: primary.plant.id, appraisal: plantAppraisal(primary.plant), speciesId: 'ftue_starfruit', heirloom: true,
    }],
    offline: { ...garden.offline, board: { ...garden.offline.board,
      pieces: garden.offline.board.pieces.filter(piece => piece !== primary) } },
  }, 'north_wing');
}

function tutorialRaid(garden: LocalGarden, now: number, random: GardenDeps['random']): RaidState {
  const user = { balance: garden.suncoins, charges: 1, shields: 0, voluntaryHold: false };
  const trapSlot = Math.floor(uniformDraw(random) * (RAID.vines.real + RAID.vines.decoy + RAID.vines.trap));
  const state: RaidState = {
    accounts: { [garden.userId]: user, [npcId]: { ...user, voluntaryHold: true } },
    fruits: { [npcId]: { owner: npcId, bedId: 'mara:bed', stacks: RAID.beaconStacks, suncoins: 0, releasedTransfers: 0 } },
    raids: { [raidId]: { status: 'COMMITTED', id: raidId, fruitId: npcId, attacker: garden.userId, defender: npcId,
      baseReserve: 0, lanternEscrow: 0, commitAt: now, extended: false, window: null, randomMatch: false, trapSlot } },
    daily: {}, receipts: {},
  };
  return startRaidGame(state, raidId, now, random);
}

function startTutorialRaidClock(state: RaidState, now: number): RaidState {
  const raid = state.raids[raidId];
  if (raid?.status !== 'COMMITTED' || !raid.game) {
    throw new EngineError('FTUE_RAID_MISSING', 'Something went wrong. Restart the game.');
  }
  // The vines and their tells are already on screen. Only their play window moves.
  return { ...state, raids: { ...state.raids, [raidId]: { ...raid, commitAt: now, game: { ...raid.game, startAt: now } } } };
}

export function tutorialEclipseMultiplier(garden: LocalGarden): number | undefined {
  const original = garden.offline.board.pieces.find(piece => isFlora(piece) && piece.plant.id === garden.ftue.primaryId);
  if (!original || !isFlora(original)) return undefined;
  const { board } = resolveSingleStrike(garden.offline.board, { cell: 0, weather: 'aurora', source: 'weather' }, {
    nowMs: garden.updatedAtMs, decideShatter: () => false, fixedWeight: true,
  });
  const next = board.pieces.find(piece => isFlora(piece) && piece.plant.id === original.plant.id);
  const currentAppraisal = plantAppraisal(original.plant);
  return next && isFlora(next) && currentAppraisal > 0 ? plantAppraisal(next.plant) / currentAppraisal : undefined;
}

function finishTutorialRaid(garden: LocalGarden, state: RaidState, now: number): LocalGarden {
  const reward = earnNpcRaidReward(state, raidId, garden.userId, RAID_SUNCOINS, now).state;
  return phase({ ...garden, suncoins: reward.accounts[garden.userId]?.balance ?? garden.suncoins,
    ftue: { ...garden.ftue, raid: reward } }, 'consignment', now + FTUE_CONSIGNMENT_MS);
}

export function tutorialRaidView(garden: LocalGarden) {
  const raid = garden.ftue.raid?.raids[raidId];
  return raid ? raidAttackerView(raid) : undefined;
}

export function tutorialRaidReveals(garden: LocalGarden) {
  const raid = garden.ftue.raid?.raids[raidId];
  const game = raid?.status === 'COMMITTED' ? raid.game : undefined;
  return Object.fromEntries(game?.cuts.map(slot => [slot, game.vines[slot]?.kind]) ?? []);
}

export function tutorialRaidOutcome(garden: LocalGarden): { trapped: boolean; cuts: number; reward: number } | undefined {
  const raid = garden.ftue.raid?.raids[raidId];
  if (raid?.status !== 'RESOLVED') return undefined;
  return { trapped: Boolean(raid.replay?.trapped), cuts: raid.replay?.cuts.length ?? 0, reward: FTUE_RAID_SUNCOINS };
}

export function advanceFtue(garden: LocalGarden, now: number): LocalGarden {
  const { step, deadlineMs, raid } = garden.ftue;
  if (deadlineMs === undefined || now < deadlineMs) return garden;
  if (step === 'siren') return phase({ ...garden, ftue: { ...garden.ftue, choice: 'hold' } }, 'aurora');
  if (step === 'what_if') return tutorialHarvest(garden);
  if (step === 'raid' && raid) return finishTutorialRaid(garden, resolveRaid(raid, raidId, deadlineMs).state, deadlineMs);
  return garden;
}

export function ftueAction(garden: LocalGarden, action: FtueAction, deps: GardenDeps): LocalGarden {
  const now = Math.max(deps.now(), garden.updatedAtMs);
  switch (action.kind) {
    case 'plant':
      expect(garden, 'plant');
      return phase({ ...garden,
        offline: { ...garden.offline, board: { ...garden.offline.board, pieces: [
          { kind: 'flora', cells: [0], plant: newPlant(garden.ftue.primaryId, 'mythic', FTUE_PLANT.baseValue, FTUE_PLANT.weightGrams) },
          ...garden.offline.board.pieces,
        ] } },
        species: { ...garden.species, [garden.ftue.primaryId]: 'ftue_starfruit' },
      }, 'first_storm');
    case 'first_storm':
      expect(garden, 'first_storm');
      return phase(scriptedStrike(scriptedStrike(garden, 'frost', now), 'rain', now), 'lightning');
    case 'lightning':
      expect(garden, 'lightning');
      return phase(scriptedStrike(garden, 'lightning', now), 'blood_moon');
    case 'blood_moon':
      expect(garden, 'blood_moon');
      return phase(scriptedStrike(garden, 'blood_moon', now), 'siren', now + FTUE_SIREN_MS);
    case 'siren_choice': {
      expect(garden, 'siren');
      const chosen = { ...garden, ftue: { ...garden.ftue, choice: action.choice } };
      if (action.choice === 'hold') return phase(chosen, 'aurora');
      const preview = scriptedStrike(chosen, 'aurora', now);
      const granted = tutorialHarvest(preview);
      return phase({ ...granted, offline: preview.offline }, 'what_if', now + FTUE_WHAT_IF_MS);
    }
    case 'aurora':
      expect(garden, 'aurora');
      return phase(scriptedStrike(garden, 'aurora', now), 'harvest');
    case 'harvest':
      expect(garden, 'harvest');
      return tutorialHarvest(garden);
    case 'north_wing':
      expect(garden, 'north_wing');
      return phase({ ...garden, unlockedBeds: 4,
        ftue: { ...garden.ftue, raid: tutorialRaid(garden, now, deps.random) } }, 'raid_ready');
    case 'start_raid': {
      expect(garden, 'raid_ready');
      const prepared = garden.ftue.raid;
      const raid = prepared ? startTutorialRaidClock(prepared, now) : tutorialRaid(garden, now, deps.random);
      return phase({ ...garden, ftue: { ...garden.ftue, raid } }, 'raid');
    }
    case 'cut': {
      expect(garden, 'raid');
      const paused = garden.ftue.deadlineMs === undefined;
      const state = paused ? startTutorialRaidClock(garden.ftue.raid!, now) : garden.ftue.raid!;
      const raid = cutRaidVine(state, raidId, action.slot, now).state;
      return raid.raids[raidId]?.status === 'RESOLVED'
        ? finishTutorialRaid(garden, raid, now)
        : phase({ ...garden, ftue: { ...garden.ftue, raid } }, 'raid', garden.ftue.deadlineMs ?? now + raidDurationMs);
    }
    case 'leave_raid': {
      expect(garden, 'raid');
      const state = garden.ftue.deadlineMs === undefined
        ? startTutorialRaidClock(garden.ftue.raid!, now) : garden.ftue.raid!;
      return finishTutorialRaid(garden, resolveRaid(state, raidId, now, true).state, now);
    }
    case 'claim_consignment': {
      expect(garden, 'consignment');
      if (now < (garden.ftue.deadlineMs ?? 0)) throw new EngineError('CONSIGNMENT_PENDING', 'Your gift is still opening.');
      const seeds = FTUE_CONSIGNMENT_SEEDS.map(seed => ({ ...seed, id: deps.id() }));
      return phase({ ...garden, seeds: [...garden.seeds, ...seeds] }, 'welcome_plant');
    }
    case 'complete':
      expect(garden, 'push');
      return phase(startFirstFront({ ...garden, gardenStartedAtMs: now }, deps, now), 'complete');
  }
}

export function finishWelcomePlanting(garden: LocalGarden): LocalGarden {
  return garden.ftue.step === 'welcome_plant' && !garden.seeds.length ? phase(garden, 'push') : garden;
}

export function tutorialSprout(id: string, random: GardenDeps['random']): Plant {
  return { ...newPlant(id, 'common', ECONOMY.seedClasses.common.baseValue, rollWeight(random)),
    strikes: ['rain'], checksUsed: 1 };
}
