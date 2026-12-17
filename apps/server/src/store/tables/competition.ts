import { table } from './definition.js';
import type { CancelReason, ClaimState, Json, Medal, RaidState, Vine } from './definition.js';

export interface RaidsRow {
  id: string;
  attacker_id: string;
  defender_id: string;
  plant_id: string;
  state: RaidState;
  locked_at: number;
  commit_at: number;
  game_started_at: number | null;
  resolved_at: number | null;
  cancelled_at: number | null;
  cancellation_reason: CancelReason | null;
  base_reserve: number;
  lantern_escrow: number;
  immediate_transfer: number;
  escrow_claim: number;
  claim_state: ClaimState | null;
  extended: boolean;
  random_match: boolean;
  quiet_window_at: number | null;
  successful: boolean;
  trapped: boolean;
  pending_assist: boolean;
  trap_slot: number | null;
  revenge_receipt_id: string | null;
  season_id: string | null;
}

export interface RaidVinesRow {
  raid_id: string;
  slot: number;
  kind: Vine;
  tell: Vine;
}

export interface RaidCutsRow {
  raid_id: string;
  cut_number: number;
  slot: number;
  cut_at: number;
}

export interface LossReceiptsRow {
  raid_id: string;
  attacker_id: string;
  defender_id: string;
  immediate_transfer: number;
  escrow_claim: number;
  created_at: number;
  season_id: string | null;
}

export interface RevengeReceiptsRow {
  id: string;
  loss_raid_id: string;
  attacker_id: string;
  recipient_id: string;
  issued_at: number;
  expires_at: number;
  hard_expires_at: number;
  next_beacon_at: number | null;
  next_beacon_plant_id: string | null;
  consumed_at: number | null;
  expired_at: number | null;
  assist: boolean;
}

export interface RaidPairsRow {
  first_id: string;
  second_id: string;
  last_completed_at: number;
  raid_id: string;
}

export interface PactsRow {
  id: string;
  starts_at: number;
  ends_at: number;
  broken_at: number | null;
  broken_by_id: string | null;
  cooldown_until: number;
}

export interface PactMembersRow {
  pact_id: string;
  account_id: string;
  released_at: number | null;
}

export interface DailyContractsRow {
  account_id: string;
  window_id: number;
  harvests: number;
  completed_at: number | null;
  pact_bonus: number;
  shield_earned: boolean;
}

export interface PactCompletionsRow {
  id: string;
  account_id: string;
  pact_id: string;
  day: number;
  bonus: number;
  completed_at: number;
}

export interface WantedPostersRow {
  id: string;
  oathbreaker_id: string;
  pact_id: string;
  created_at: number;
  expires_at: number;
  bounty: string;
}

export interface StandingGuardsRow {
  id: string;
  defender_id: string;
  guard_account_id: string | null;
  token_id: string | null;
  installed: boolean;
  armed_at: number;
  expires_at: number;
  fired_raid_id: string | null;
}

export interface SosLedgerRow {
  raid_id: string;
  defender_id: string;
  day: number;
  day_slot: number;
  extended_at: number;
  guard_id: string | null;
  token_id: string | null;
}

export interface RaidDailyAllowancesRow {
  account_id: string;
  day: number;
  used: number;
  rewarded: number;
  npc: number;
  pact: number;
}

export interface NpcRaidRewardsRow {
  id: string;
  account_id: string;
  day: number;
  amount: number;
  created_at: number;
}

export interface SosTokensRow {
  id: string;
  token_hash: string;
  defender_id: string;
  raid_id: string | null;
  created_at: number;
  expires_at: number;
}

export interface SosWebTapsRow {
  id: string;
  token_id: string;
  cookie_hash: string;
  ip_hash: string;
  asn: number | null;
  hold_start_at: number;
  held_ms: number | null;
  tapped_at: number | null;
  verified: boolean;
}

export interface AccountNetworkObservationsRow {
  id: string;
  account_id: string;
  ip_hash: string;
  asn: number | null;
  observed_at: number;
}

export interface DailyStormDaysRow {
  day: number;
  seed: string;
  published_at: number;
  par: number | null;
  closed_at: number | null;
}

export interface DailyStormAttemptsRow {
  id: string;
  account_id: string;
  day: number;
  ranked: boolean;
  ranked_device_hash: string | null;
  revealed_at: number;
  updated_at: number;
  submitted_at: number | null;
  finished_at: number | null;
  placement: Json;
  board: Json;
  pending: Json;
  storms: Json;
  score: number | null;
  realized_appraisal: number | null;
  medal: Medal | null;
  share_code: string | null;
}

export interface DailyStormLedgerRow {
  account_id: string;
  attempted_day: number | null;
  completed_day: number | null;
  streak: number;
  longest_streak: number;
}

export interface ContractSetsRow {
  id: string;
  account_id: string;
  completed_at: number;
  rewards: string;
  pact_bonus: number;
  shield_earned: boolean;
}

export interface NpcRaidSessionsRow {
  id: string;
  account_id: string;
  created_at: number;
  commit_at: number;
  trap_slot: number;
  game_started_at: number | null;
  resolved_at: number | null;
  amount: number;
  vines: readonly { readonly kind: Vine; readonly tell: Vine }[];
  cuts: readonly number[];
  replay: Json;
}

export const competitionTables = {
  npc_raid_sessions: table<NpcRaidSessionsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    created_at: { type: "n" },
    commit_at: { type: "n" },
    trap_slot: { type: "i" },
    game_started_at: { type: "n", nullable: true },
    resolved_at: { type: "n", nullable: true },
    amount: { type: "n", default: 0 },
    vines: { type: "j", default: [] },
    cuts: { type: "ints", default: [] },
    replay: { type: "j", nullable: true },
    },
  }),
  daily_contracts: table<DailyContractsRow>()({
    key: ["account_id","window_id"],
    columns: {
      account_id: { type: "s", reference: ["accounts", "id"] },
      window_id: { type: "n" },
      harvests: { type: "n" },
      completed_at: { type: "n", nullable: true },
      pact_bonus: { type: "n", default: 0 },
      shield_earned: { type: "b", default: false },
    },
  }),
  contract_sets: table<ContractSetsRow>()({
    key: ["account_id","id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    completed_at: { type: "n" },
    rewards: { type: "s" },
    pact_bonus: { type: "n" },
    shield_earned: { type: "b" },
    },
    appendOnly: true,
  }),
  raids: table<RaidsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    attacker_id: { type: "s", reference: ["accounts", "id"] },
    defender_id: { type: "s", reference: ["accounts", "id"] },
    plant_id: { type: "s", reference: ["plants", "id"] },
    state: { type: "raid_state", default: "LOCKED" },
    locked_at: { type: "n" },
    commit_at: { type: "n" },
    game_started_at: { type: "n", nullable: true },
    resolved_at: { type: "n", nullable: true },
    cancelled_at: { type: "n", nullable: true },
    cancellation_reason: { type: "cancel_reason", nullable: true },
    base_reserve: { type: "n" },
    lantern_escrow: { type: "n" },
    immediate_transfer: { type: "n", default: 0 },
    escrow_claim: { type: "n", default: 0 },
    claim_state: { type: "claim_state", nullable: true },
    extended: { type: "b", default: false },
    random_match: { type: "b", default: false },
    quiet_window_at: { type: "n", nullable: true },
    successful: { type: "b", default: false },
    trapped: { type: "b", default: false },
    pending_assist: { type: "b", default: false },
    trap_slot: { type: "i", nullable: true },
    revenge_receipt_id: { type: "s", nullable: true, reference: ["revenge_receipts", "id"] },
    season_id: { type: "s", nullable: true, reference: ["seasons", "id"] },
    },
    unique: [{"columns":["plant_id"],"where":"state IN ('LOCKED', 'COMMITTED')"},{"columns":["plant_id"],"where":"successful"}],
  }),
  raid_vines: table<RaidVinesRow>()({
    key: ["raid_id","slot"],
    columns: {
    raid_id: { type: "s", reference: ["raids", "id"] },
    slot: { type: "i" },
    kind: { type: "vine" },
    tell: { type: "vine" },
    },
  }),
  raid_cuts: table<RaidCutsRow>()({
    key: ["raid_id","cut_number"],
    columns: {
    raid_id: { type: "s", reference: ["raids", "id"] },
    cut_number: { type: "i" },
    slot: { type: "i" },
    cut_at: { type: "n" },
    },
    unique: [{"columns":["raid_id","slot"]}],
  }),
  loss_receipts: table<LossReceiptsRow>()({
    key: ["raid_id"],
    columns: {
    raid_id: { type: "s", reference: ["raids", "id"] },
    attacker_id: { type: "s", reference: ["accounts", "id"] },
    defender_id: { type: "s", reference: ["accounts", "id"] },
    immediate_transfer: { type: "n" },
    escrow_claim: { type: "n" },
    created_at: { type: "n" },
    season_id: { type: "s", nullable: true, reference: ["seasons", "id"] },
    },
    appendOnly: true,
  }),
  revenge_receipts: table<RevengeReceiptsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    loss_raid_id: { type: "s", reference: ["loss_receipts", "raid_id"] },
    attacker_id: { type: "s", reference: ["accounts", "id"] },
    recipient_id: { type: "s", reference: ["accounts", "id"] },
    issued_at: { type: "n" },
    expires_at: { type: "n" },
    hard_expires_at: { type: "n" },
    next_beacon_at: { type: "n", nullable: true },
    next_beacon_plant_id: { type: "s", nullable: true, reference: ["plants", "id"] },
    consumed_at: { type: "n", nullable: true },
    expired_at: { type: "n", nullable: true },
    assist: { type: "b", default: false },
    },
    unique: [{"columns":["loss_raid_id"]}],
  }),
  raid_pairs: table<RaidPairsRow>()({
    key: ["first_id","second_id"],
    columns: {
    first_id: { type: "s", reference: ["accounts", "id"] },
    second_id: { type: "s", reference: ["accounts", "id"] },
    last_completed_at: { type: "n" },
    raid_id: { type: "s", reference: ["raids", "id"] },
    },
  }),
  pacts: table<PactsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    starts_at: { type: "n" },
    ends_at: { type: "n" },
    broken_at: { type: "n", nullable: true },
    broken_by_id: { type: "s", nullable: true, reference: ["accounts", "id"] },
    cooldown_until: { type: "n" },
    },
  }),
  pact_members: table<PactMembersRow>()({
    key: ["pact_id","account_id"],
    columns: {
    pact_id: { type: "s", reference: ["pacts", "id"] },
    account_id: { type: "s", reference: ["accounts", "id"] },
    released_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["account_id"],"where":"released_at IS NULL"}],
  }),
  pact_completions: table<PactCompletionsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    pact_id: { type: "s", reference: ["pacts", "id"] },
    day: { type: "n" },
    bonus: { type: "n" },
    completed_at: { type: "n" },
    },
  }),
  wanted_posters: table<WantedPostersRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    oathbreaker_id: { type: "s", reference: ["accounts", "id"] },
    pact_id: { type: "s", reference: ["pacts", "id"] },
    created_at: { type: "n" },
    expires_at: { type: "n" },
    bounty: { type: "s" },
    },
    unique: [{"columns":["pact_id"]}],
  }),
  standing_guards: table<StandingGuardsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    defender_id: { type: "s", reference: ["accounts", "id"] },
    guard_account_id: { type: "s", nullable: true, reference: ["accounts", "id"] },
    token_id: { type: "s", nullable: true, reference: ["sos_tokens", "id"] },
    installed: { type: "b" },
    armed_at: { type: "n" },
    expires_at: { type: "n" },
    fired_raid_id: { type: "s", nullable: true, reference: ["raids", "id"] },
    },
    unique: [{"columns":["fired_raid_id"]}],
  }),
  sos_ledger: table<SosLedgerRow>()({
    key: ["raid_id"],
    columns: {
    raid_id: { type: "s", reference: ["raids", "id"] },
    defender_id: { type: "s", reference: ["accounts", "id"] },
    day: { type: "n" },
    day_slot: { type: "i" },
    extended_at: { type: "n" },
    guard_id: { type: "s", nullable: true, reference: ["standing_guards", "id"] },
    token_id: { type: "s", nullable: true, reference: ["sos_tokens", "id"] },
    },
    unique: [{"columns":["defender_id","day","day_slot"]}],
  }),
  raid_daily_allowances: table<RaidDailyAllowancesRow>()({
    key: ["account_id","day"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    day: { type: "n" },
    used: { type: "n", default: 0 },
    rewarded: { type: "i", default: 0 },
    npc: { type: "n", default: 0 },
    pact: { type: "n", default: 0 },
    },
  }),
  npc_raid_rewards: table<NpcRaidRewardsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    day: { type: "n" },
    amount: { type: "n" },
    created_at: { type: "n" },
    },
  }),
  sos_tokens: table<SosTokensRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    token_hash: { type: "s" },
    defender_id: { type: "s", reference: ["accounts", "id"] },
    raid_id: { type: "s", nullable: true, reference: ["raids", "id"] },
    created_at: { type: "n" },
    expires_at: { type: "n" },
    },
    unique: [{"columns":["token_hash"]}],
  }),
  sos_web_taps: table<SosWebTapsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    token_id: { type: "s", reference: ["sos_tokens", "id"] },
    cookie_hash: { type: "s" },
    ip_hash: { type: "s" },
    asn: { type: "i", nullable: true },
    hold_start_at: { type: "n" },
    held_ms: { type: "n", nullable: true },
    tapped_at: { type: "n", nullable: true },
    verified: { type: "b", default: false },
    },
    unique: [{"columns":["token_id","cookie_hash"]}],
  }),
  account_network_observations: table<AccountNetworkObservationsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    ip_hash: { type: "s" },
    asn: { type: "i", nullable: true },
    observed_at: { type: "n" },
    },
  }),
  daily_storm_days: table<DailyStormDaysRow>()({
    key: ["day"],
    columns: {
    day: { type: "n" },
    seed: { type: "s" },
    published_at: { type: "n" },
    par: { type: "f", nullable: true },
    closed_at: { type: "n", nullable: true },
    },
  }),
  daily_storm_attempts: table<DailyStormAttemptsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    day: { type: "n", reference: ["daily_storm_days", "day"] },
    ranked: { type: "b" },
    ranked_device_hash: { type: "s", nullable: true },
    revealed_at: { type: "n" },
    updated_at: { type: "n" },
    submitted_at: { type: "n", nullable: true },
    finished_at: { type: "n", nullable: true },
    placement: { type: "j" },
    board: { type: "j" },
    pending: { type: "j" },
    storms: { type: "j" },
    score: { type: "f", nullable: true },
    realized_appraisal: { type: "n", nullable: true },
    medal: { type: "medal", nullable: true },
    share_code: { type: "s", nullable: true, reference: ["share_replays", "code"] },
    },
    unique: [{"columns":["account_id","day"],"where":"ranked"},{"columns":["day","ranked_device_hash"],"where":"ranked"},{"columns":["share_code"]}],
  }),
  daily_storm_ledger: table<DailyStormLedgerRow>()({
    key: ["account_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    attempted_day: { type: "n", nullable: true, reference: ["daily_storm_days", "day"] },
    completed_day: { type: "n", nullable: true, reference: ["daily_storm_days", "day"] },
    streak: { type: "i", default: 0 },
    longest_streak: { type: "i", default: 0 },
    },
  }),
} as const;
