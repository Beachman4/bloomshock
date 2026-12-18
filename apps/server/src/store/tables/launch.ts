import type { ChallengeRecord, GardenStormPayload, StrikeWeather } from '@bloomshock/engine';
import { table } from './definition.js';

export interface FirstFrontRow {
  account_id: string;
  started_at: number;
  expires_at: number;
  completed_at: number | null;
  next_jar_at: number;
  deck: readonly StrikeWeather[];
  hand: readonly StrikeWeather[];
  draw_index: number;
  hand_revision: number;
}

export interface StormRacksRow {
  account_id: string;
  day: number;
  rack_number: number;
  created_at: number;
  epoch_ids: readonly number[];
  jars: readonly StrikeWeather[];
  hand_revision: number;
}

export interface RecipeCountersRow {
  recipe_id: string;
  last_serial: number;
}

export interface RecipeDiscoveriesRow {
  account_id: string;
  recipe_id: string;
  serial: number;
  plant_id: string;
  discovered_at: number;
}

export interface ChallengeRecordsRow {
  code: string;
  account_id: string;
  version: ChallengeRecord['version'];
  created_at: number;
  appraisal: number | null;
  preview: ChallengeRecord['preview'];
  committed_result: ChallengeRecord['committedResult'];
}

export interface AccountClaimsRow {
  account_id: string;
  claim_key: string;
  claimed_at: number;
  tx_id: string | null;
  reward_payload: import('./definition.js').Json;
}

const owner = { type: 's', reference: ['accounts', 'id'] } as const;
export const launchTables = {
  garden_replays: table<{ account_id: string; replay: GardenStormPayload }>()({
    key: ['account_id'], columns: { account_id: owner, replay: { type: 'j' } },
  }),
  first_front: table<FirstFrontRow>()({
    key: ['account_id'],
    columns: {
      account_id: owner, started_at: { type: 'n' }, expires_at: { type: 'n' },
      completed_at: { type: 'n', nullable: true }, next_jar_at: { type: 'n' },
      deck: { type: 'strikes' }, hand: { type: 'strikes' },
      draw_index: { type: 'i', default: 3 }, hand_revision: { type: 'i', default: 0 },
    },
  }),
  storm_racks: table<StormRacksRow>()({
    key: ['account_id', 'day', 'rack_number'],
    columns: {
      account_id: owner, day: { type: 'n' }, rack_number: { type: 'i' }, created_at: { type: 'n' },
      epoch_ids: { type: 'ints' }, jars: { type: 'strikes' }, hand_revision: { type: 'i', default: 0 },
    },
  }),
  recipe_counters: table<RecipeCountersRow>()({
    key: ['recipe_id'],
    columns: { recipe_id: { type: 's' }, last_serial: { type: 'n', default: 0 } },
  }),
  retired_recipe_serials: table<{ recipe_id: string; serial: number }>()({
    key: ['recipe_id', 'serial'], appendOnly: true,
    columns: { recipe_id: { type: 's', reference: ['recipe_counters', 'recipe_id'] }, serial: { type: 'n' } },
  }),
  recipe_discoveries: table<RecipeDiscoveriesRow>()({
    key: ['account_id', 'recipe_id'],
    columns: {
      account_id: owner, recipe_id: { type: 's', reference: ['recipe_counters', 'recipe_id'] },
      serial: { type: 'n' }, plant_id: { type: 's', reference: ['plants', 'id'] }, discovered_at: { type: 'n' },
    },
    unique: [{ columns: ['recipe_id', 'serial'] }],
    appendOnly: true,
  }),
  founding_discoveries: table<{ account_id: string; discovered_at: number }>()({
    key: ['account_id'], columns: { account_id: owner, discovered_at: { type: 'n' } },
  }),
  dare_choices: table<{ code: string; recipient_hash: string; choice: 'harvest' | 'hold'; created_at: number }>()({
    key: ['code', 'recipient_hash'], appendOnly: true,
    columns: {
      code: { type: 's', reference: ['challenge_records', 'code'] }, recipient_hash: { type: 's' },
      choice: { type: 's' }, created_at: { type: 'n' },
    },
  }),
  dare_tallies: table<{ code: string; held_count: number; cashed_count: number; survived_count: number }>()({
    key: ['code'],
    columns: {
      code: { type: 's', reference: ['challenge_records', 'code'] },
      held_count: { type: 'n', default: 0 }, cashed_count: { type: 'n', default: 0 }, survived_count: { type: 'n', default: 0 },
    },
  }),
  challenge_records: table<ChallengeRecordsRow>()({
    key: ['code'],
    columns: {
      code: { type: 's' }, account_id: owner, version: { type: 'i', default: 1 }, created_at: { type: 'n' },
      appraisal: { type: 'n', nullable: true }, preview: { type: 'j' }, committed_result: { type: 'j' },
    },
    appendOnly: true,
  }),
  account_claims: table<AccountClaimsRow>()({
    key: ['account_id', 'claim_key'],
    columns: {
      account_id: owner,
      claim_key: { type: 's' },
      claimed_at: { type: 'n' },
      tx_id: { type: 's', nullable: true },
      reward_payload: { type: 'j', default: {} },
    },
  }),
} as const;
