import { table } from './definition.js';
import type { GuildRole, Json, PushChannel, PushPlatform, PushStatus, ReportStatus, ReservationStatus, RowKind } from './definition.js';

export interface RowsRow {
  id: string;
  kind: RowKind;
  capacity: number;
  sister_row_id: string | null;
  utc_offset_bucket: number;
  install_week: number;
  created_at: number;
  merged_into_id: string | null;
}

export interface RowMembersRow {
  row_id: string;
  account_id: string;
  guest: boolean;
  joined_at: number;
  left_at: number | null;
}

export interface SisterRowInvitesRow {
  account_id: string;
  row_id: string;
  linked_at: number;
}

export interface GuildsRow {
  id: string;
  name: string | null;
  created_at: number;
}

export interface GuildMembersRow {
  guild_id: string;
  account_id: string;
  role: GuildRole;
  joined_at: number;
  left_at: number | null;
}

export interface GuildStormSlotReservationsRow {
  id: string;
  guild_id: string;
  sponsor_id: string;
  sku_id: string;
  slot_at: number;
  created_at: number;
  expires_at: number;
  status: ReservationStatus;
  sponsorship_only: boolean;
  purchase_id: string | null;
  active_until: number | null;
}

export interface GuildMonumentsRow {
  guild_id: string;
  tier: number;
  updated_at: number;
}

export interface GuildMonumentHonorRollRow {
  id: string;
  guild_id: string;
  sponsor_id: string;
  sponsor_handle: string;
  purchase_id: string;
  tier: number;
  sponsorship_only: boolean;
  engraved_at: number;
}

export interface ReferralsRow {
  invitee_id: string;
  inviter_id: string;
  bound_at: number;
  invitee_device_hash: string | null;
  day0_at: number | null;
  qualified_at: number | null;
  qualified_season_id: string | null;
}

export interface ReferralMilestoneClaimsRow {
  inviter_id: string;
  season_id: string;
  milestone: number;
  claimed_at: number;
}

export interface PushDevicesRow {
  id: string;
  account_id: string;
  platform: PushPlatform;
  token: string;
  registered_at: number;
  revoked_at: number | null;
  os_muted: boolean;
  muted_channels: Json;
  segment_slot: number;
  segment_revision: number;
  segment_dirty: boolean;
  segment_refresh_at: number | null;
}

export interface PushPrefsRow {
  account_id: string;
  channel: PushChannel;
  enabled: boolean;
  filters: Json;
}

export interface PushFatigueRow {
  account_id: string;
  consecutive_ignored: number;
  throttled_until: number | null;
  hardcore: boolean;
  evaluated_at: number | null;
}

export interface PushDispatchLogRow {
  id: string;
  account_id: string;
  device_id: string;
  channel: PushChannel;
  status: PushStatus;
  created_at: number;
  opened_at: number | null;
  job_id: string | null;
}

export interface ReportsRow {
  id: string;
  reporter_id: string | null;
  target_account_id: string;
  target_type: string;
  target_id: string;
  reason: string;
  created_at: number;
  due_at: number;
  status: ReportStatus;
  resolved_at: number | null;
  resolution: string | null;
}

export interface BlocksRow {
  account_id: string;
  blocked_id: string;
  created_at: number;
}

export const socialTables = {
  rows: table<RowsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    kind: { type: "row_kind" },
    capacity: { type: "i", default: 8 },
    sister_row_id: { type: "s", nullable: true, reference: ["rows", "id"] },
    utc_offset_bucket: { type: "z" },
    install_week: { type: "n" },
    created_at: { type: "n" },
    merged_into_id: { type: "s", nullable: true, reference: ["rows", "id"] },
    },
  }),
  row_members: table<RowMembersRow>()({
    key: ["row_id","account_id","joined_at"],
    columns: {
    row_id: { type: "s", reference: ["rows", "id"] },
    account_id: { type: "s", reference: ["accounts", "id"] },
    guest: { type: "b", default: false },
    joined_at: { type: "n" },
    left_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["account_id"],"where":"left_at IS NULL"}],
  }),
  sister_row_invites: table<SisterRowInvitesRow>()({
    key: ["account_id","row_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    row_id: { type: "s", reference: ["rows", "id"] },
    linked_at: { type: "n" },
    },
  }),
  guilds: table<GuildsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    name: { type: "s", nullable: true },
    created_at: { type: "n" },
    },
  }),
  guild_members: table<GuildMembersRow>()({
    key: ["guild_id","account_id","joined_at"],
    columns: {
    guild_id: { type: "s", reference: ["guilds", "id"] },
    account_id: { type: "s", reference: ["accounts", "id"] },
    role: { type: "guild_role", default: "member" },
    joined_at: { type: "n" },
    left_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["account_id"],"where":"left_at IS NULL"}],
  }),
  guild_storm_slot_reservations: table<GuildStormSlotReservationsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    guild_id: { type: "s", reference: ["guilds", "id"] },
    sponsor_id: { type: "s", reference: ["accounts", "id"] },
    sku_id: { type: "s" },
    slot_at: { type: "n" },
    created_at: { type: "n" },
    expires_at: { type: "n" },
    status: { type: "reservation_status" },
    sponsorship_only: { type: "b", default: false },
    purchase_id: { type: "s", nullable: true, reference: ["purchases", "id"] },
    active_until: { type: "n", nullable: true },
    },
    unique: [{"columns":["guild_id","slot_at"],"where":"status IN ('reserved', 'active', 'fulfilled')"},{"columns":["purchase_id"]}],
  }),
  guild_monuments: table<GuildMonumentsRow>()({
    key: ["guild_id"],
    columns: {
    guild_id: { type: "s", reference: ["guilds", "id"] },
    tier: { type: "i" },
    updated_at: { type: "n" },
    },
  }),
  guild_monument_honor_roll: table<GuildMonumentHonorRollRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    guild_id: { type: "s", reference: ["guilds", "id"] },
    sponsor_id: { type: "s", reference: ["accounts", "id"] },
    sponsor_handle: { type: "s" },
    purchase_id: { type: "s", reference: ["purchases", "id"] },
    tier: { type: "i" },
    sponsorship_only: { type: "b" },
    engraved_at: { type: "n" },
    },
    unique: [{"columns":["purchase_id"]}],
  }),
  referrals: table<ReferralsRow>()({
    key: ["invitee_id"],
    columns: {
    invitee_id: { type: "s", reference: ["accounts", "id"] },
    inviter_id: { type: "s", reference: ["accounts", "id"] },
    bound_at: { type: "n" },
    invitee_device_hash: { type: "s", nullable: true },
    day0_at: { type: "n", nullable: true },
    qualified_at: { type: "n", nullable: true },
    qualified_season_id: { type: "s", nullable: true, reference: ["seasons", "id"] },
    },
    unique: [{"columns":["invitee_device_hash"]}],
  }),
  referral_milestone_claims: table<ReferralMilestoneClaimsRow>()({
    key: ["inviter_id","season_id","milestone"],
    columns: {
    inviter_id: { type: "s", reference: ["accounts", "id"] },
    season_id: { type: "s", reference: ["seasons", "id"] },
    milestone: { type: "i" },
    claimed_at: { type: "n" },
    },
  }),
  push_devices: table<PushDevicesRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    platform: { type: "push_platform" },
    token: { type: "s" },
    registered_at: { type: "n" },
    revoked_at: { type: "n", nullable: true },
    os_muted: { type: "b", default: false },
    muted_channels: { type: "j", default: [] },
    segment_slot: { type: "q" },
    segment_revision: { type: "n", default: 1 },
    segment_dirty: { type: "b", default: true },
    segment_refresh_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["token"]}, {"columns":["segment_slot"]}],
  }),
  push_prefs: table<PushPrefsRow>()({
    key: ["account_id","channel"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    channel: { type: "push_channel" },
    enabled: { type: "b", default: true },
    filters: { type: "j", nullable: true },
    },
  }),
  push_fatigue: table<PushFatigueRow>()({
    key: ["account_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    consecutive_ignored: { type: "i", default: 0 },
    throttled_until: { type: "n", nullable: true },
    hardcore: { type: "b", default: false },
    evaluated_at: { type: "n", nullable: true },
    },
  }),
  push_dispatch_log: table<PushDispatchLogRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    device_id: { type: "s", reference: ["push_devices", "id"] },
    channel: { type: "push_channel" },
    status: { type: "push_status" },
    created_at: { type: "n" },
    opened_at: { type: "n", nullable: true },
    job_id: { type: "s", nullable: true, reference: ["job_outbox", "id"] },
    },
    unique: [{"columns":["job_id","device_id"]}],
  }),
  reports: table<ReportsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    reporter_id: { type: "s", nullable: true, reference: ["accounts", "id"] },
    target_account_id: { type: "s", reference: ["accounts", "id"] },
    target_type: { type: "s" },
    target_id: { type: "s" },
    reason: { type: "s" },
    created_at: { type: "n" },
    due_at: { type: "n" },
    status: { type: "report_status", default: "open" },
    resolved_at: { type: "n", nullable: true },
    resolution: { type: "s", nullable: true },
    },
  }),
  blocks: table<BlocksRow>()({
    key: ["account_id","blocked_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    blocked_id: { type: "s", reference: ["accounts", "id"] },
    created_at: { type: "n" },
    },
  }),
} as const;
