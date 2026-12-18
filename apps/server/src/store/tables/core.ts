import { table } from './definition.js';
import type { Currency, Json, OAuthProvider, Reaction, ReplayKind, SeasonRules, Subledger, TelemetryFamily } from './definition.js';

export interface AccountsRow {
  id: string;
  created_at: number;
  device_key_hash: string | null;
  handle: string | null;
  invite_code: string;
  link_group_id: string | null;
  cohort_id: string;
  internal_test: boolean;
  active_days: number;
  last_active_day: number | null;
  harvests: number;
  contracts: number;
  quiet_start_minute: number;
  quiet_duration_minutes: number;
  quiet_edited_at: number | null;
  quiet_offset_minutes: number;
  quiet_anchor_set: boolean;
  utc_offset_minutes: number;
  privacy_enabled: boolean;
  ejected_at: number | null;
  deleted_at: number | null;
  purged_at: number | null;
  purge_overdue_alerted_at: number | null;
  active_wing: string | null;
  perched_pet_id: string | null;
  first_voluntary_hold_at: number | null;
  row_id: string | null;
  guild_id: string | null;
  shield_charges: number;
  last_shield_earned_at: number | null;
  last_shield_activated_at: number | null;
  raid_charges: number;
  raid_charge_day: number | null;
  immunity_until: number | null;
  onboarding_immunity_until: number | null;
  lantern_bed_id: string | null;
  greenhouse_pass_until: number | null;
  season_pass_id: string | null;
  last_foreground_at: number | null;
}

export interface WalletsRow {
  account_id: string;
  suncoins: number;
  dewdrops_purchased: number;
  dewdrops_promo: number;
  legacy: number;
  essence: number;
  dust: number;
  hatch_tickets: number;
  purchased_debt: number;
}

export interface AuditLedgerRow {
  id: string;
  tx_id: string;
  posting_index: number;
  account: string;
  account_id: string | null;
  currency: Currency;
  subledger: Subledger | null;
  delta: number;
  created_at: number;
  reason: string;
}

export interface IdempotencyKeysRow {
  account_id: string;
  scope: string;
  key: string;
  request_hash: string;
  status_code: number | null;
  response: Json | null;
  created_at: number;
}

export interface PendingSuncoinIssuanceRow {
  ledger_id: string;
  created_at: number;
  amount: number;
}

export interface FtueEntitlementsRow {
  account_id: string;
  trophy_id: string;
  claimed_at: number;
  tx_id: string;
  welcome_mythic_seed_id: string;
  accelerated_sprout_seed_id: string;
}

export interface AccountActivityDaysRow {
  account_id: string;
  day: number;
  first_active_at: number;
}

export interface EventOutboxRow {
  id: number;
  account_id: string | null;
  topic: string;
  payload: Json;
  created_at: number;
  notified_at: number | null;
}

export interface JobOutboxRow {
  id: string;
  topic: string;
  payload: Json;
  created_at: number;
  available_at: number;
  attempts: number;
  claimed_until: number | null;
  claim_token: string | null;
  dispatched_at: number | null;
  dedupe_key: string | null;
}

export interface TelemetryEventsRow {
  id: string;
  family: TelemetryFamily;
  account_id: string | null;
  event: string;
  payload: Json;
  ts_ms: number;
}

export interface ShareReplaysRow {
  code: string;
  account_id: string;
  kind: ReplayKind;
  event_log: Json;
  media_url: string | null;
  poster_url: string | null;
  created_at: number;
  expires_at: number | null;
}

export interface SeasonsRow {
  id: string;
  starts_at: number;
  resets_at: number;
  rules: SeasonRules;
  inversion: Reaction | null;
  inversion_start_at: number | null;
  inversion_end_at: number | null;
  settled_at: number | null;
}

export interface AccountDeletionRequestsRow {
  id: string;
  email: string | null;
  account_id: string | null;
  handle: string | null;
  reason: string | null;
  received_at: number;
  status: 'received' | 'verified' | 'completed' | 'rejected';
  resolution: 'purged' | 'ownership_unverified' | 'account_not_found' | 'withdrawn' | null;
  verified_at: number | null;
  resolved_at: number | null;
  overdue_alerted_at: number | null;
}

export interface OauthIdentitiesRow {
  provider: OAuthProvider;
  provider_sub: string;
  account_id: string;
  linked_at: number;
}

export const coreTables = {
  service_locks: table<{ name: string }>()({
    key: ['name'],
    columns: { name: { type: 's' } },
  }),
  account_deletion_requests: table<AccountDeletionRequestsRow>()({
    key: ['id'],
    columns: {
      id: { type: 's' },
      email: { type: 's', nullable: true },
      account_id: { type: 's', nullable: true },
      handle: { type: 's', nullable: true },
      reason: { type: 's', nullable: true },
      received_at: { type: 'n' },
      status: { type: 'account_deletion_status', default: 'received' },
      resolution: { type: 'account_deletion_resolution', nullable: true },
      verified_at: { type: 'n', nullable: true },
      resolved_at: { type: 'n', nullable: true },
      overdue_alerted_at: { type: 'n', nullable: true },
    },
  }),
  accounts: table<AccountsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    created_at: { type: "n" },
    device_key_hash: { type: "s", nullable: true },
    handle: { type: "s", nullable: true },
    invite_code: { type: "s" },
    link_group_id: { type: "s", nullable: true },
    cohort_id: { type: "s", default: "organic" },
    internal_test: { type: "b", default: false },
    active_days: { type: "i", default: 0 },
    last_active_day: { type: "n", nullable: true },
    harvests: { type: "i", default: 0 },
    contracts: { type: "i", default: 0 },
    quiet_start_minute: { type: "i", default: 1380 },
    quiet_duration_minutes: { type: "i", default: 510 },
    quiet_edited_at: { type: "n", nullable: true },
    quiet_offset_minutes: { type: "z", default: 0 },
    quiet_anchor_set: { type: "b", default: false },
    utc_offset_minutes: { type: "z", default: 0 },
    privacy_enabled: { type: "b", default: false },
    ejected_at: { type: "n", nullable: true },
    deleted_at: { type: "n", nullable: true },
    purged_at: { type: 'n', nullable: true },
    purge_overdue_alerted_at: { type: 'n', nullable: true },
    active_wing: { type: 's', nullable: true },
    perched_pet_id: { type: 's', nullable: true },
    first_voluntary_hold_at: { type: "n", nullable: true },
    row_id: { type: "s", nullable: true },
    guild_id: { type: "s", nullable: true },
    shield_charges: { type: "i", default: 0 },
    last_shield_earned_at: { type: "n", nullable: true },
    last_shield_activated_at: { type: "n", nullable: true },
    raid_charges: { type: "i", default: 5 },
    raid_charge_day: { type: "n", nullable: true },
    immunity_until: { type: "n", nullable: true },
    onboarding_immunity_until: { type: "n", nullable: true },
    lantern_bed_id: { type: "s", nullable: true },
    greenhouse_pass_until: { type: "n", nullable: true },
    season_pass_id: { type: "s", nullable: true },
    last_foreground_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["device_key_hash"]},{"columns":["invite_code"]},{"columns":["handle"],"lowercase":true}],
  }),
  oauth_identities: table<OauthIdentitiesRow>()({
    key: ['provider', 'provider_sub'],
    columns: {
      provider: { type: 'oauth_provider' },
      provider_sub: { type: 's' },
      account_id: { type: 's', reference: ['accounts', 'id'] },
      linked_at: { type: 'n' },
    },
    unique: [{ columns: ['account_id', 'provider'] }],
  }),
  quiet_hours_history: table<{
    account_id: string; replaced_at: number; quiet_start_minute: number; quiet_duration_minutes: number; quiet_offset_minutes: number;
  }>()({
    key: ["account_id", "replaced_at"],
    columns: {
      account_id: { type: "s", reference: ["accounts", "id"] },
      replaced_at: { type: "n" },
      quiet_start_minute: { type: "i" },
      quiet_duration_minutes: { type: "i" },
      quiet_offset_minutes: { type: "z" },
    },
  }),
  wallets: table<WalletsRow>()({
    key: ["account_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    suncoins: { type: "n", default: 0 },
    dewdrops_purchased: { type: "n", default: 0 },
    dewdrops_promo: { type: "n", default: 0 },
    legacy: { type: "n", default: 0 },
    essence: { type: "n", default: 0 },
    dust: { type: "n", default: 0 },
    hatch_tickets: { type: "n", default: 0 },
    purchased_debt: { type: "n", default: 0 },
    },
  }),
  audit_ledger: table<AuditLedgerRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    tx_id: { type: "s" },
    posting_index: { type: "i" },
    account: { type: "s" },
    account_id: { type: "s", nullable: true, reference: ["accounts", "id"] },
    currency: { type: "currency" },
    subledger: { type: "subledger", nullable: true },
    delta: { type: "z" },
    created_at: { type: "n" },
    reason: { type: "s" },
    },
    unique: [{"columns":["tx_id","posting_index"]}],
    appendOnly: true,
  }),
  idempotency_keys: table<IdempotencyKeysRow>()({
    key: ["account_id","scope","key"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    scope: { type: "s" },
    key: { type: "s" },
    request_hash: { type: "s" },
    status_code: { type: "i", nullable: true },
    response: { type: "j", nullable: true },
    created_at: { type: "n" },
    },
  }),
  pending_suncoin_issuance: table<PendingSuncoinIssuanceRow>()({
    key: ["ledger_id"],
    columns: {
      ledger_id: { type: "s", reference: ["audit_ledger", "id"] },
      created_at: { type: "n" },
      amount: { type: "n" },
    },
  }),
  ftue_entitlements: table<FtueEntitlementsRow>()({
    key: ["account_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    trophy_id: { type: "s", reference: ["trophies", "id"] },
    claimed_at: { type: "n" },
    tx_id: { type: "s" },
    welcome_mythic_seed_id: { type: "s" },
    accelerated_sprout_seed_id: { type: "s" },
    },
    unique: [{"columns":["trophy_id"]}],
    appendOnly: true,
  }),
  account_activity_days: table<AccountActivityDaysRow>()({
    key: ["account_id","day"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    day: { type: "n" },
    first_active_at: { type: "n" },
    },
  }),
  event_outbox: table<EventOutboxRow>()({
    key: ["id"],
    columns: {
    id: { type: "q" },
    account_id: { type: "s", nullable: true, reference: ["accounts", "id"] },
    topic: { type: "s" },
    payload: { type: "j" },
    created_at: { type: "n" },
    notified_at: { type: "n", nullable: true },
    },
  }),
  event_retention: table<{ id: string; pruned_through: number }>()({
    key: ["id"],
    columns: {
      id: { type: "s" },
      pruned_through: { type: "n", default: 0 },
    },
  }),
  job_outbox: table<JobOutboxRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    topic: { type: "s" },
    payload: { type: "j" },
    created_at: { type: "n" },
    available_at: { type: "n" },
    attempts: { type: "i", default: 0 },
    claimed_until: { type: "n", nullable: true },
    claim_token: { type: "s", nullable: true },
    dispatched_at: { type: "n", nullable: true },
    dedupe_key: { type: "s", nullable: true },
    },
    unique: [{"columns":["dedupe_key"]}],
  }),
  telemetry_events: table<TelemetryEventsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    family: { type: "telemetry_family" },
    account_id: { type: "s", nullable: true, reference: ["accounts", "id"] },
    event: { type: "s" },
    payload: { type: "j" },
    ts_ms: { type: "n" },
    },
  }),
  share_replays: table<ShareReplaysRow>()({
    key: ["code"],
    columns: {
    code: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    kind: { type: "replay_kind" },
    event_log: { type: "j" },
    media_url: { type: "s", nullable: true },
    poster_url: { type: "s", nullable: true },
    created_at: { type: "n" },
    expires_at: { type: "n", nullable: true },
    },
  }),
  seasons: table<SeasonsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    starts_at: { type: "n" },
    resets_at: { type: "n" },
    rules: { type: "season_rules" },
    inversion: { type: "reaction", nullable: true },
    inversion_start_at: { type: "n", nullable: true },
    inversion_end_at: { type: "n", nullable: true },
    settled_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["starts_at"]}],
  }),
} as const;
