import type { ChallengeRecord, StrikeWeather } from '@bloomshock/engine';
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
  preview: ChallengeRecord['preview'];
  committed_result: ChallengeRecord['committedResult'];
}

const owner = { type: 's', reference: ['accounts', 'id'] } as const;
export const launchTables = {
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
  recipe_discoveries: table<RecipeDiscoveriesRow>()({
    key: ['account_id', 'recipe_id'],
    columns: {
      account_id: owner, recipe_id: { type: 's', reference: ['recipe_counters', 'recipe_id'] },
      serial: { type: 'n' }, plant_id: { type: 's', reference: ['plants', 'id'] }, discovered_at: { type: 'n' },
    },
    unique: [{ columns: ['recipe_id', 'serial'] }],
    appendOnly: true,
  }),
  challenge_records: table<ChallengeRecordsRow>()({
    key: ['code'],
    columns: {
      code: { type: 's' }, account_id: owner, version: { type: 'i', default: 1 }, created_at: { type: 'n' },
      preview: { type: 'j' }, committed_result: { type: 'j' },
    },
    appendOnly: true,
  }),
} as const;
