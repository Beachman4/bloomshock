-- Times are UTC epoch milliseconds. Season/day/epoch identifiers are counters.
CREATE DOMAIN safe_uint AS bigint CHECK (VALUE BETWEEN 0 AND 9007199254740991);
CREATE DOMAIN safe_int AS bigint CHECK (VALUE BETWEEN -9007199254740991 AND 9007199254740991);

CREATE TYPE bs_currency AS ENUM ('suncoins', 'dewdrops', 'legacy', 'essence', 'dust', 'hatch_ticket', 'guild_voucher', 'appraisal', 'purchased_debt');
CREATE TYPE bs_subledger AS ENUM ('promo', 'purchased');
CREATE TYPE bs_telemetry_family AS ENUM ('app', 'web');
CREATE TYPE bs_replay_kind AS ENUM ('harvest', 'shatter', 'raid', 'trap', 'daily_storm');
CREATE TYPE bs_season_rules AS ENUM ('S1', 'S2', 'S3');
CREATE TYPE bs_reaction AS ENUM ('conducted', 'glasswort', 'overload', 'eclipse', 'black_ice', 'fracture', 'short_circuit');
CREATE TYPE bs_rarity AS ENUM ('common', 'rare', 'epic', 'mythic', 'prismatic');
CREATE TYPE bs_piece AS ENUM ('flora', 'titan', 'copper_reed', 'mist_fern', 'canopy');
CREATE TYPE bs_plant_state AS ENUM ('GROWING', 'LOCKED', 'COMMITTED', 'HARVEST', 'SHATTER', 'PRESERVE', 'GRAFT');
CREATE TYPE bs_wind AS ENUM ('N', 'S', 'E', 'W');
CREATE TYPE bs_provenance AS ENUM ('earned', 'purchased', 'auction_purchase', 'exhibition', 'heirloom', 'ineligible');
CREATE TYPE bs_weather AS ENUM ('clear', 'rain', 'frost', 'lightning', 'blood_moon', 'aurora');
CREATE TYPE bs_strike_weather AS ENUM ('rain', 'frost', 'lightning', 'blood_moon', 'aurora');
CREATE TYPE bs_strike_source AS ENUM ('weather', 'fern', 'arc');
CREATE TYPE bs_shop_source AS ENUM ('live', 'bell_jar');
CREATE TYPE bs_row_kind AS ENUM ('standard', 'starter', 'sister');
CREATE TYPE bs_guild_role AS ENUM ('member', 'officer', 'owner');
CREATE TYPE bs_reservation_status AS ENUM ('reserved', 'active', 'fulfilled', 'expired', 'refunded', 'cancelled');
CREATE TYPE bs_push_platform AS ENUM ('ios', 'android');
CREATE TYPE bs_push_channel AS ENUM ('prismatic_drops', 'bell_jar_catchup', 'weather_storms', 'guild_totems', 'raids_revenge');
CREATE TYPE bs_push_status AS ENUM ('queued', 'sent', 'failed', 'suppressed');
CREATE TYPE bs_report_status AS ENUM ('open', 'resolved', 'dismissed');
CREATE TYPE bs_raid_state AS ENUM ('LOCKED', 'COMMITTED', 'RESOLVED', 'CANCELLED');
CREATE TYPE bs_cancel_reason AS ENUM ('harvest', 'shatter', 'preserve', 'graft', 'shield');
CREATE TYPE bs_claim_state AS ENUM ('pending', 'paid', 'void');
CREATE TYPE bs_vine AS ENUM ('real', 'decoy', 'trap');
CREATE TYPE bs_medal AS ENUM ('Bronze', 'Silver', 'Gold', 'Storm', 'No Medal');
CREATE TYPE bs_pet_rarity AS ENUM ('common', 'rare', 'epic', 'mythic');
CREATE TYPE bs_roster AS ENUM ('launch', 'season2', 'season3', 'season4', 'year1');
CREATE TYPE bs_auction_status AS ENUM ('open', 'disputed', 'sold', 'unsold');
CREATE TYPE bs_dispute_decision AS ENUM ('honor', 'void');
CREATE TYPE bs_purchase_store AS ENUM ('apple', 'google');
CREATE TYPE bs_purchase_status AS ENUM ('verified', 'refunded');

CREATE TABLE accounts (
  "id" text NOT NULL,
  "created_at" safe_uint NOT NULL,
  "device_key_hash" text,
  "handle" text,
  "invite_code" text NOT NULL,
  "link_group_id" text,
  "cohort_id" text NOT NULL DEFAULT 'organic',
  "active_days" integer NOT NULL DEFAULT 0 CHECK ("active_days" >= 0),
  "last_active_day" safe_uint,
  "harvests" integer NOT NULL DEFAULT 0 CHECK ("harvests" >= 0),
  "contracts" integer NOT NULL DEFAULT 0 CHECK ("contracts" >= 0),
  "quiet_start_minute" integer NOT NULL DEFAULT 1380 CHECK ("quiet_start_minute" >= 0),
  "quiet_duration_minutes" integer NOT NULL DEFAULT 510 CHECK ("quiet_duration_minutes" >= 0),
  "quiet_edited_at" safe_uint,
  "quiet_offset_minutes" safe_int NOT NULL DEFAULT 0 CHECK (quiet_offset_minutes BETWEEN -840 AND 840),
  "quiet_anchor_set" boolean NOT NULL DEFAULT false,
  "utc_offset_minutes" safe_int NOT NULL DEFAULT 0,
  "privacy_enabled" boolean NOT NULL DEFAULT false,
  "ejected_at" safe_uint,
  "first_voluntary_hold_at" safe_uint,
  "row_id" text,
  "guild_id" text,
  "shield_charges" integer NOT NULL DEFAULT 0 CHECK ("shield_charges" >= 0),
  "last_shield_earned_at" safe_uint,
  "last_shield_activated_at" safe_uint,
  "raid_charges" integer NOT NULL DEFAULT 5 CHECK ("raid_charges" >= 0),
  "raid_charge_day" safe_uint,
  "immunity_until" safe_uint,
  "lantern_bed_id" text,
  "greenhouse_pass_until" safe_uint,
  "season_pass_id" text,
  "last_foreground_at" safe_uint,
  PRIMARY KEY ("id"),
  CHECK (quiet_start_minute BETWEEN 0 AND 1439),
  CHECK (quiet_duration_minutes BETWEEN 0 AND 510),
  CHECK (utc_offset_minutes BETWEEN -840 AND 840),
  CHECK (shield_charges <= 2),
  CHECK (handle IS NULL OR handle ~ '^[A-Za-z0-9_]{3,20}$')
);

CREATE TABLE quiet_hours_history (
  "account_id" text NOT NULL REFERENCES accounts (id),
  "replaced_at" safe_uint NOT NULL,
  "quiet_start_minute" integer NOT NULL CHECK (quiet_start_minute BETWEEN 0 AND 1439),
  "quiet_duration_minutes" integer NOT NULL CHECK (quiet_duration_minutes BETWEEN 0 AND 510),
  "quiet_offset_minutes" safe_int NOT NULL CHECK (quiet_offset_minutes BETWEEN -840 AND 840),
  PRIMARY KEY ("account_id", "replaced_at")
);

CREATE TABLE wallets (
  "account_id" text NOT NULL,
  "suncoins" safe_uint NOT NULL DEFAULT 0,
  "dewdrops_purchased" safe_uint NOT NULL DEFAULT 0,
  "dewdrops_promo" safe_uint NOT NULL DEFAULT 0,
  "legacy" safe_uint NOT NULL DEFAULT 0,
  "essence" safe_uint NOT NULL DEFAULT 0,
  "dust" safe_uint NOT NULL DEFAULT 0,
  "hatch_tickets" safe_uint NOT NULL DEFAULT 0,
  "purchased_debt" safe_uint NOT NULL DEFAULT 0,
  PRIMARY KEY ("account_id")
);

CREATE TABLE audit_ledger (
  "id" text NOT NULL,
  "tx_id" text NOT NULL,
  "posting_index" integer NOT NULL CHECK ("posting_index" >= 0),
  "account" text NOT NULL,
  "account_id" text,
  "currency" bs_currency NOT NULL,
  "subledger" bs_subledger,
  "delta" safe_int NOT NULL,
  "created_at" safe_uint NOT NULL,
  "reason" text NOT NULL,
  PRIMARY KEY ("id"),
  CHECK ((currency = 'dewdrops') = (subledger IS NOT NULL))
);

CREATE TABLE idempotency_keys (
  "account_id" text NOT NULL,
  "scope" text NOT NULL,
  "key" text NOT NULL,
  "request_hash" text NOT NULL,
  "status_code" integer CHECK ("status_code" >= 0),
  "response" jsonb,
  "created_at" safe_uint NOT NULL,
  PRIMARY KEY ("account_id", "scope", "key"),
  CHECK ((status_code IS NULL) = (response IS NULL))
);

CREATE TABLE pending_suncoin_issuance (
  "ledger_id" text PRIMARY KEY REFERENCES audit_ledger ("id"),
  "created_at" safe_uint NOT NULL,
  "amount" safe_uint NOT NULL
);

CREATE INDEX pending_suncoin_issuance_by_time ON pending_suncoin_issuance ("created_at", "ledger_id");

CREATE FUNCTION queue_suncoin_issuance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO pending_suncoin_issuance (ledger_id, created_at, amount) VALUES (NEW.id, NEW.created_at, -NEW.delta);
  RETURN NEW;
END;
$$;

CREATE TRIGGER audit_ledger_queue_suncoin_issuance AFTER INSERT ON audit_ledger
FOR EACH ROW WHEN (NEW.currency = 'suncoins' AND NEW.delta < 0 AND
  (NEW.account LIKE 'issuance:%' OR NEW.account LIKE 'plant-gross:%' OR NEW.account LIKE 'npc-raid-pool:%'))
EXECUTE FUNCTION queue_suncoin_issuance();

CREATE TABLE ftue_entitlements (
  "account_id" text NOT NULL,
  "trophy_id" text NOT NULL,
  "claimed_at" safe_uint NOT NULL,
  "tx_id" text NOT NULL,
  "welcome_mythic_seed_id" text NOT NULL,
  "accelerated_sprout_seed_id" text NOT NULL,
  PRIMARY KEY ("account_id")
);

CREATE TABLE account_activity_days (
  "account_id" text NOT NULL,
  "day" safe_uint NOT NULL,
  "first_active_at" safe_uint NOT NULL,
  PRIMARY KEY ("account_id", "day")
);

CREATE TABLE event_outbox (
  "id" safe_uint NOT NULL,
  "account_id" text,
  "topic" text NOT NULL,
  "payload" jsonb NOT NULL,
  "created_at" safe_uint NOT NULL,
  "notified_at" safe_uint,
  PRIMARY KEY ("id")
);

CREATE TABLE event_retention (
  "id" text PRIMARY KEY,
  "pruned_through" safe_uint NOT NULL DEFAULT 0
);

CREATE TABLE job_outbox (
  "id" text NOT NULL,
  "topic" text NOT NULL,
  "payload" jsonb NOT NULL,
  "created_at" safe_uint NOT NULL,
  "available_at" safe_uint NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  "claimed_until" safe_uint,
  "claim_token" text,
  "dispatched_at" safe_uint,
  "dedupe_key" text,
  PRIMARY KEY ("id")
);

CREATE TABLE telemetry_events (
  "id" text NOT NULL,
  "family" bs_telemetry_family NOT NULL,
  "account_id" text,
  "event" text NOT NULL,
  "payload" jsonb NOT NULL,
  "ts_ms" safe_uint NOT NULL,
  PRIMARY KEY ("id"),
  CHECK ((family = 'app') = (account_id IS NOT NULL))
);

CREATE TABLE share_replays (
  "code" text NOT NULL,
  "account_id" text NOT NULL,
  "kind" bs_replay_kind NOT NULL,
  "event_log" jsonb NOT NULL,
  "media_url" text,
  "poster_url" text,
  "created_at" safe_uint NOT NULL,
  "expires_at" safe_uint,
  PRIMARY KEY ("code")
);

CREATE TABLE seasons (
  "id" text NOT NULL,
  "starts_at" safe_uint NOT NULL,
  "resets_at" safe_uint NOT NULL,
  "rules" bs_season_rules NOT NULL,
  "inversion" bs_reaction,
  "inversion_start_at" safe_uint,
  "inversion_end_at" safe_uint,
  "settled_at" safe_uint,
  PRIMARY KEY ("id"),
  CHECK (resets_at > starts_at)
);

CREATE TABLE beds (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "number" integer NOT NULL CHECK ("number" >= 0),
  "unlocked_at" safe_uint,
  "raid_trap_slot" integer CHECK (raid_trap_slot BETWEEN 0 AND 5),
  "overnight_risk_hold" boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("id"),
  CHECK (number BETWEEN 1 AND 16)
);

CREATE TABLE plants (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "bed_id" text NOT NULL,
  "species_id" text NOT NULL,
  "rarity" bs_rarity NOT NULL,
  "kind" bs_piece NOT NULL,
  "state" bs_plant_state NOT NULL DEFAULT 'GROWING',
  "planted_at" safe_uint NOT NULL,
  "last_strike_at" safe_uint,
  "ready_at" safe_uint NOT NULL,
  "base_value" safe_uint NOT NULL,
  "weight_grams" integer NOT NULL CHECK ("weight_grams" >= 0),
  "strikes" text[] NOT NULL DEFAULT '{}' CHECK ("strikes" <@ ARRAY['rain', 'frost', 'lightning', 'blood_moon', 'aurora']::text[] AND array_position("strikes", NULL) IS NULL),
  "checks_used" integer NOT NULL DEFAULT 0 CHECK ("checks_used" >= 0),
  "good_reactions" integer NOT NULL DEFAULT 0 CHECK ("good_reactions" >= 0),
  "cumulative_transfers" safe_uint NOT NULL DEFAULT 0,
  "escrow_claim" safe_uint NOT NULL DEFAULT 0,
  "lantern_escrow" safe_uint NOT NULL DEFAULT 0,
  "glass_shell" boolean NOT NULL DEFAULT false,
  "overload_used" boolean NOT NULL DEFAULT false,
  "no_fracture_drop" boolean NOT NULL DEFAULT false,
  "fracture_pending" boolean NOT NULL DEFAULT false,
  "eclipse_frame" boolean NOT NULL DEFAULT false,
  "cloak_until" safe_uint,
  "harvest_disabled" boolean NOT NULL DEFAULT false,
  "weather_frozen" boolean NOT NULL DEFAULT false,
  "overnight_risk_hold" boolean NOT NULL DEFAULT false,
  "hazard_bonus" boolean NOT NULL DEFAULT false,
  "terminal_at" safe_uint,
  "purchased_provenance" boolean NOT NULL DEFAULT false,
  "redirect" bs_wind,
  PRIMARY KEY ("id"),
  CHECK (checks_used <= 6),
  CHECK (cardinality(strikes) <= 5),
  CHECK (good_reactions <= 3),
  CHECK (weight_grams BETWEEN 1 AND 4500000),
  CHECK (ready_at >= planted_at),
  CHECK ((kind = 'copper_reed') = (redirect IS NOT NULL))
);

CREATE TABLE plant_cells (
  "plant_id" text NOT NULL,
  "bed_id" text NOT NULL,
  "released_at" safe_uint,
  PRIMARY KEY ("plant_id", "bed_id")
);

CREATE TABLE seed_inventory (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "species_id" text NOT NULL,
  "rarity" bs_rarity NOT NULL,
  "kind" bs_piece NOT NULL,
  "buy_price" safe_uint NOT NULL DEFAULT 0,
  "growth_override_ms" safe_uint,
  "purchased_entitlement" boolean NOT NULL DEFAULT false,
  "no_fracture_drop" boolean NOT NULL DEFAULT false,
  "bound" boolean NOT NULL DEFAULT false,
  "exhibition_only" boolean NOT NULL DEFAULT false,
  "source" text NOT NULL,
  "acquired_at" safe_uint NOT NULL,
  "redeemed_at" safe_uint,
  "revoked_at" safe_uint,
  "purchase_id" text,
  PRIMARY KEY ("id")
);

CREATE TABLE item_inventory (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "item_id" text NOT NULL,
  "quantity" integer NOT NULL DEFAULT 1 CHECK ("quantity" >= 0),
  "purchased_entitlement" boolean NOT NULL DEFAULT false,
  "no_fracture_drop" boolean NOT NULL DEFAULT false,
  "bound" boolean NOT NULL DEFAULT false,
  "source" text NOT NULL,
  "acquired_at" safe_uint NOT NULL,
  "redeemed_at" safe_uint,
  "revoked_at" safe_uint,
  "purchase_id" text,
  PRIMARY KEY ("id"),
  CHECK (quantity > 0)
);

CREATE TABLE trophies (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "plant_id" text,
  "species_id" text NOT NULL,
  "appraisal" safe_uint NOT NULL,
  "provenance" bs_provenance NOT NULL,
  "tradeable" boolean NOT NULL DEFAULT true,
  "ladder_eligible" boolean NOT NULL DEFAULT true,
  "frame" text,
  "discovery_name" text,
  "created_at" safe_uint NOT NULL,
  "retired_at" safe_uint,
  PRIMARY KEY ("id"),
  CHECK (provenance <> 'heirloom' OR (NOT tradeable AND NOT ladder_eligible))
);

CREATE TABLE armed_weather_cursor (
  "id" text PRIMARY KEY,
  "epoch_id" safe_uint NOT NULL,
  "account_id" text,
  "complete" boolean NOT NULL DEFAULT false
);

CREATE TABLE weather_epochs (
  "id" safe_uint NOT NULL,
  "starts_at" safe_uint NOT NULL,
  "epoch_seed" text NOT NULL,
  "weather" bs_weather NOT NULL,
  "wind" bs_wind NOT NULL,
  "season" bs_season_rules NOT NULL DEFAULT 'S1',
  "inversion" bs_reaction,
  PRIMARY KEY ("id"),
  CHECK (epoch_seed ~ '^[0-9a-f]{64}$')
);

CREATE TABLE offline_queue (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "plant_id" text NOT NULL,
  "epoch_id" safe_uint NOT NULL,
  "position" integer NOT NULL CHECK ("position" >= 0),
  "cell" integer NOT NULL CHECK ("cell" >= 0),
  "source" bs_strike_source NOT NULL,
  "from_cell" integer CHECK ("from_cell" >= 0),
  "weather" bs_strike_weather NOT NULL,
  PRIMARY KEY ("id"),
  CHECK (cell <= 15),
  CHECK (from_cell <= 15)
);

CREATE TABLE sync_cursors (
  "account_id" text NOT NULL,
  "last_epoch_id" safe_uint,
  "last_epoch_at" safe_uint,
  "login_epoch_id" safe_uint,
  "login_cells" integer[] NOT NULL DEFAULT '{}',
  PRIMARY KEY ("account_id")
);

CREATE TABLE bottle_state (
  "account_id" text NOT NULL,
  "last_bottled_day" safe_uint,
  "weather" bs_strike_weather,
  "expires_at" safe_uint,
  PRIMARY KEY ("account_id"),
  CHECK ((weather IS NULL) = (expires_at IS NULL))
);

CREATE TABLE fracture_daily (
  "account_id" text NOT NULL,
  "day" safe_uint NOT NULL,
  "seeds" integer NOT NULL DEFAULT 0 CHECK ("seeds" >= 0),
  PRIMARY KEY ("account_id", "day"),
  CHECK (seeds <= 4)
);

CREATE TABLE shop_epochs (
  "id" safe_uint NOT NULL,
  "starts_at" safe_uint NOT NULL,
  "expires_at" safe_uint NOT NULL,
  PRIMARY KEY ("id"),
  CHECK (expires_at > starts_at)
);

CREATE TABLE shop_slots (
  "shop_epoch_id" safe_uint NOT NULL,
  "slot_id" integer NOT NULL CHECK ("slot_id" >= 0),
  "species_id" text NOT NULL,
  "rarity" bs_rarity NOT NULL,
  "kind" bs_piece NOT NULL,
  "base_price" safe_uint NOT NULL,
  PRIMARY KEY ("shop_epoch_id", "slot_id")
);

CREATE TABLE shop_purchases (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "shop_epoch_id" safe_uint NOT NULL,
  "slot_id" integer NOT NULL CHECK ("slot_id" >= 0),
  "source" bs_shop_source NOT NULL,
  "paid_suncoins" safe_uint NOT NULL,
  "seed_id" text NOT NULL,
  "purchased_at" safe_uint NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE bell_jar_reservations (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "shop_epoch_id" safe_uint NOT NULL,
  "slot_id" integer NOT NULL CHECK ("slot_id" >= 0),
  "locked_base_price" safe_uint NOT NULL,
  "reserved_at" safe_uint NOT NULL,
  "expires_at" safe_uint NOT NULL,
  "claimed_at" safe_uint,
  "replaced_at" safe_uint,
  PRIMARY KEY ("id"),
  CHECK (expires_at > reserved_at)
);

CREATE TABLE rows (
  "id" text NOT NULL,
  "kind" bs_row_kind NOT NULL,
  "capacity" integer NOT NULL DEFAULT 8 CHECK ("capacity" BETWEEN 5 AND 8),
  "sister_row_id" text,
  "utc_offset_bucket" safe_int NOT NULL,
  "install_week" safe_uint NOT NULL,
  "created_at" safe_uint NOT NULL,
  "merged_into_id" text,
  PRIMARY KEY ("id")
);

CREATE TABLE row_members (
  "row_id" text NOT NULL,
  "account_id" text NOT NULL,
  "guest" boolean NOT NULL DEFAULT false,
  "joined_at" safe_uint NOT NULL,
  "left_at" safe_uint,
  PRIMARY KEY ("row_id", "account_id", "joined_at")
);

CREATE TABLE sister_row_invites (
  "account_id" text NOT NULL,
  "row_id" text NOT NULL,
  "linked_at" safe_uint NOT NULL,
  PRIMARY KEY ("account_id", "row_id")
);

CREATE TABLE guilds (
  "id" text NOT NULL,
  "name" text,
  "created_at" safe_uint NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE guild_members (
  "guild_id" text NOT NULL,
  "account_id" text NOT NULL,
  "role" bs_guild_role NOT NULL DEFAULT 'member',
  "joined_at" safe_uint NOT NULL,
  "left_at" safe_uint,
  PRIMARY KEY ("guild_id", "account_id", "joined_at")
);

CREATE TABLE guild_storm_slot_reservations (
  "id" text NOT NULL,
  "guild_id" text NOT NULL,
  "sponsor_id" text NOT NULL,
  "sku_id" text NOT NULL,
  "slot_at" safe_uint NOT NULL,
  "created_at" safe_uint NOT NULL,
  "expires_at" safe_uint NOT NULL,
  "status" bs_reservation_status NOT NULL,
  "sponsorship_only" boolean NOT NULL DEFAULT false,
  "purchase_id" text,
  "active_until" safe_uint,
  PRIMARY KEY ("id"),
  CHECK (expires_at > created_at)
);

CREATE TABLE guild_monuments (
  "guild_id" text NOT NULL,
  "tier" integer NOT NULL CHECK ("tier" >= 0),
  "updated_at" safe_uint NOT NULL,
  PRIMARY KEY ("guild_id"),
  CHECK (tier BETWEEN 1 AND 10)
);

CREATE TABLE guild_monument_honor_roll (
  "id" text NOT NULL,
  "guild_id" text NOT NULL,
  "sponsor_id" text NOT NULL,
  "sponsor_handle" text NOT NULL,
  "purchase_id" text NOT NULL,
  "tier" integer NOT NULL CHECK ("tier" >= 0),
  "sponsorship_only" boolean NOT NULL,
  "engraved_at" safe_uint NOT NULL,
  PRIMARY KEY ("id"),
  CHECK (tier BETWEEN 1 AND 10),
  CHECK (NOT sponsorship_only OR tier = 10)
);

CREATE TABLE referrals (
  "invitee_id" text NOT NULL,
  "inviter_id" text NOT NULL,
  "bound_at" safe_uint NOT NULL,
  "invitee_device_hash" text,
  "day0_at" safe_uint,
  "qualified_at" safe_uint,
  "qualified_season_id" text,
  PRIMARY KEY ("invitee_id"),
  CHECK (invitee_id <> inviter_id)
);

CREATE TABLE referral_milestone_claims (
  "inviter_id" text NOT NULL,
  "season_id" text NOT NULL,
  "milestone" integer NOT NULL CHECK ("milestone" >= 0),
  "claimed_at" safe_uint NOT NULL,
  PRIMARY KEY ("inviter_id", "season_id", "milestone"),
  CHECK (milestone IN (1, 3, 5))
);

CREATE TABLE push_devices (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "platform" bs_push_platform NOT NULL,
  "token" text NOT NULL,
  "registered_at" safe_uint NOT NULL,
  "revoked_at" safe_uint,
  "os_muted" boolean NOT NULL DEFAULT false,
  "muted_channels" jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY ("id")
);

CREATE TABLE push_prefs (
  "account_id" text NOT NULL,
  "channel" bs_push_channel NOT NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "filters" jsonb,
  PRIMARY KEY ("account_id", "channel")
);

CREATE TABLE push_fatigue (
  "account_id" text NOT NULL,
  "consecutive_ignored" integer NOT NULL DEFAULT 0 CHECK ("consecutive_ignored" >= 0),
  "throttled_until" safe_uint,
  "hardcore" boolean NOT NULL DEFAULT false,
  "evaluated_at" safe_uint,
  PRIMARY KEY ("account_id")
);

CREATE TABLE push_dispatch_log (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "device_id" text NOT NULL,
  "channel" bs_push_channel NOT NULL,
  "status" bs_push_status NOT NULL,
  "created_at" safe_uint NOT NULL,
  "opened_at" safe_uint,
  "job_id" text,
  PRIMARY KEY ("id")
);

CREATE TABLE reports (
  "id" text NOT NULL,
  "reporter_id" text,
  "target_account_id" text NOT NULL,
  "target_type" text NOT NULL,
  "target_id" text NOT NULL,
  "reason" text NOT NULL,
  "created_at" safe_uint NOT NULL,
  "due_at" safe_uint NOT NULL,
  "status" bs_report_status NOT NULL DEFAULT 'open',
  "resolved_at" safe_uint,
  "resolution" text,
  PRIMARY KEY ("id"),
  CHECK (due_at - created_at = 86400000)
);

CREATE TABLE blocks (
  "account_id" text NOT NULL,
  "blocked_id" text NOT NULL,
  "created_at" safe_uint NOT NULL,
  PRIMARY KEY ("account_id", "blocked_id"),
  CHECK (account_id <> blocked_id)
);

CREATE TABLE raids (
  "id" text NOT NULL,
  "attacker_id" text NOT NULL,
  "defender_id" text NOT NULL,
  "plant_id" text NOT NULL,
  "state" bs_raid_state NOT NULL DEFAULT 'LOCKED',
  "locked_at" safe_uint NOT NULL,
  "commit_at" safe_uint NOT NULL,
  "game_started_at" safe_uint,
  "resolved_at" safe_uint,
  "cancelled_at" safe_uint,
  "cancellation_reason" bs_cancel_reason,
  "base_reserve" safe_uint NOT NULL,
  "lantern_escrow" safe_uint NOT NULL,
  "immediate_transfer" safe_uint NOT NULL DEFAULT 0,
  "escrow_claim" safe_uint NOT NULL DEFAULT 0,
  "claim_state" bs_claim_state,
  "extended" boolean NOT NULL DEFAULT false,
  "random_match" boolean NOT NULL DEFAULT false,
  "quiet_window_at" safe_uint,
  "successful" boolean NOT NULL DEFAULT false,
  "trapped" boolean NOT NULL DEFAULT false,
  "pending_assist" boolean NOT NULL DEFAULT false,
  "trap_slot" integer CHECK ("trap_slot" >= 0),
  "revenge_receipt_id" text,
  "season_id" text,
  PRIMARY KEY ("id"),
  CHECK (attacker_id <> defender_id),
  CHECK (trap_slot <= 5)
);

CREATE TABLE raid_vines (
  "raid_id" text NOT NULL,
  "slot" integer NOT NULL CHECK ("slot" >= 0),
  "kind" bs_vine NOT NULL,
  "tell" bs_vine NOT NULL,
  PRIMARY KEY ("raid_id", "slot"),
  CHECK (slot <= 5)
);

CREATE TABLE raid_cuts (
  "raid_id" text NOT NULL,
  "cut_number" integer NOT NULL CHECK ("cut_number" >= 0),
  "slot" integer NOT NULL CHECK ("slot" >= 0),
  "cut_at" safe_uint NOT NULL,
  PRIMARY KEY ("raid_id", "cut_number"),
  CHECK (cut_number BETWEEN 1 AND 3),
  CHECK (slot <= 5)
);

CREATE TABLE loss_receipts (
  "raid_id" text NOT NULL,
  "attacker_id" text NOT NULL,
  "defender_id" text NOT NULL,
  "immediate_transfer" safe_uint NOT NULL,
  "escrow_claim" safe_uint NOT NULL,
  "created_at" safe_uint NOT NULL,
  "season_id" text,
  PRIMARY KEY ("raid_id")
);

CREATE TABLE revenge_receipts (
  "id" text NOT NULL,
  "loss_raid_id" text NOT NULL,
  "attacker_id" text NOT NULL,
  "recipient_id" text NOT NULL,
  "issued_at" safe_uint NOT NULL,
  "expires_at" safe_uint NOT NULL,
  "hard_expires_at" safe_uint NOT NULL,
  "next_beacon_at" safe_uint,
  "next_beacon_plant_id" text,
  "consumed_at" safe_uint,
  "expired_at" safe_uint,
  "assist" boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("id")
);

CREATE TABLE raid_pairs (
  "first_id" text NOT NULL,
  "second_id" text NOT NULL,
  "last_completed_at" safe_uint NOT NULL,
  "raid_id" text NOT NULL,
  PRIMARY KEY ("first_id", "second_id"),
  CHECK (first_id COLLATE "C" < second_id COLLATE "C")
);

CREATE TABLE pacts (
  "id" text NOT NULL,
  "starts_at" safe_uint NOT NULL,
  "ends_at" safe_uint NOT NULL,
  "broken_at" safe_uint,
  "broken_by_id" text,
  "cooldown_until" safe_uint NOT NULL,
  PRIMARY KEY ("id"),
  CHECK (ends_at > starts_at)
);

CREATE TABLE pact_members (
  "pact_id" text NOT NULL,
  "account_id" text NOT NULL,
  "released_at" safe_uint,
  PRIMARY KEY ("pact_id", "account_id")
);

CREATE TABLE daily_contracts (
  "account_id" text NOT NULL REFERENCES accounts ("id"),
  "window_id" safe_uint NOT NULL,
  "harvests" safe_uint NOT NULL,
  "completed_at" safe_uint,
  "pact_bonus" safe_uint NOT NULL DEFAULT 0,
  "shield_earned" boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("account_id", "window_id")
);

CREATE TABLE contract_sets (
  "account_id" text NOT NULL REFERENCES accounts ("id"),
  "id" text NOT NULL,
  "completed_at" safe_uint NOT NULL,
  "rewards" text NOT NULL,
  "pact_bonus" safe_uint NOT NULL,
  "shield_earned" boolean NOT NULL,
  PRIMARY KEY ("account_id", "id")
);

CREATE TABLE pact_completions (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "pact_id" text NOT NULL,
  "day" safe_uint NOT NULL,
  "bonus" safe_uint NOT NULL,
  "completed_at" safe_uint NOT NULL,
  PRIMARY KEY ("id"),
  CHECK (bonus <= 100)
);

CREATE TABLE wanted_posters (
  "id" text NOT NULL,
  "oathbreaker_id" text NOT NULL,
  "pact_id" text NOT NULL,
  "created_at" safe_uint NOT NULL,
  "expires_at" safe_uint NOT NULL,
  "bounty" text NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE standing_guards (
  "id" text NOT NULL,
  "defender_id" text NOT NULL,
  "guard_account_id" text,
  "token_id" text,
  "installed" boolean NOT NULL,
  "armed_at" safe_uint NOT NULL,
  "expires_at" safe_uint NOT NULL,
  "fired_raid_id" text,
  PRIMARY KEY ("id"),
  CHECK (expires_at > armed_at)
);

CREATE TABLE sos_ledger (
  "raid_id" text NOT NULL,
  "defender_id" text NOT NULL,
  "day" safe_uint NOT NULL,
  "day_slot" integer NOT NULL CHECK ("day_slot" >= 0),
  "extended_at" safe_uint NOT NULL,
  "guard_id" text,
  "token_id" text,
  PRIMARY KEY ("raid_id"),
  CHECK (day_slot BETWEEN 1 AND 2),
  CHECK (day = extended_at / 86400000)
);

CREATE TABLE raid_daily_allowances (
  "account_id" text NOT NULL,
  "day" safe_uint NOT NULL,
  "used" safe_uint NOT NULL DEFAULT 0,
  "rewarded" integer NOT NULL DEFAULT 0 CHECK ("rewarded" >= 0),
  "npc" safe_uint NOT NULL DEFAULT 0,
  "pact" safe_uint NOT NULL DEFAULT 0,
  PRIMARY KEY ("account_id", "day"),
  CHECK (used <= 1000),
  CHECK (rewarded <= 5),
  CHECK (npc <= 500),
  CHECK (pact <= 100)
);

CREATE TABLE npc_raid_sessions (
  "id" text PRIMARY KEY,
  "account_id" text NOT NULL REFERENCES accounts ("id"),
  "created_at" safe_uint NOT NULL,
  "commit_at" safe_uint NOT NULL,
  "trap_slot" integer NOT NULL CHECK (trap_slot BETWEEN 0 AND 5),
  "game_started_at" safe_uint,
  "resolved_at" safe_uint,
  "amount" safe_uint NOT NULL DEFAULT 0,
  "vines" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "cuts" integer[] NOT NULL DEFAULT '{}'::integer[],
  "replay" jsonb
);
CREATE INDEX npc_raid_sessions_due ON npc_raid_sessions (commit_at) WHERE resolved_at IS NULL;

CREATE TABLE npc_raid_rewards (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "day" safe_uint NOT NULL,
  "amount" safe_uint NOT NULL,
  "created_at" safe_uint NOT NULL,
  PRIMARY KEY ("id"),
  CHECK (amount <= 500)
);

CREATE TABLE sos_tokens (
  "id" text NOT NULL,
  "token_hash" text NOT NULL,
  "defender_id" text NOT NULL,
  "raid_id" text,
  "created_at" safe_uint NOT NULL,
  "expires_at" safe_uint NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE sos_web_taps (
  "id" text NOT NULL,
  "token_id" text NOT NULL,
  "cookie_hash" text NOT NULL,
  "ip_hash" text NOT NULL,
  "asn" integer CHECK ("asn" >= 0),
  "hold_start_at" safe_uint NOT NULL,
  "held_ms" safe_uint,
  "tapped_at" safe_uint,
  "verified" boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("id")
);

CREATE TABLE account_network_observations (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "ip_hash" text NOT NULL,
  "asn" integer CHECK ("asn" >= 0),
  "observed_at" safe_uint NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE daily_storm_days (
  "day" safe_uint NOT NULL,
  "seed" text NOT NULL,
  "published_at" safe_uint NOT NULL,
  "par" double precision,
  "closed_at" safe_uint,
  PRIMARY KEY ("day")
);

CREATE TABLE daily_storm_attempts (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "day" safe_uint NOT NULL,
  "ranked" boolean NOT NULL,
  "ranked_device_hash" text,
  "revealed_at" safe_uint NOT NULL,
  "updated_at" safe_uint NOT NULL,
  "submitted_at" safe_uint,
  "finished_at" safe_uint,
  "placement" jsonb NOT NULL,
  "board" jsonb NOT NULL,
  "pending" jsonb NOT NULL,
  "storms" jsonb NOT NULL,
  "score" double precision,
  "realized_appraisal" safe_uint,
  "medal" bs_medal,
  "share_code" text,
  PRIMARY KEY ("id")
);

CREATE TABLE daily_storm_ledger (
  "account_id" text NOT NULL,
  "attempted_day" safe_uint,
  "completed_day" safe_uint,
  "streak" integer NOT NULL DEFAULT 0 CHECK ("streak" >= 0),
  "longest_streak" integer NOT NULL DEFAULT 0 CHECK ("longest_streak" >= 0),
  PRIMARY KEY ("account_id"),
  CHECK (longest_streak >= streak)
);

CREATE TABLE pets (
  "account_id" text NOT NULL,
  "pet_id" text NOT NULL,
  "rarity" bs_pet_rarity NOT NULL,
  "copies" integer NOT NULL CHECK ("copies" >= 0),
  "acquired_at" safe_uint NOT NULL,
  "equipped_slot" integer CHECK ("equipped_slot" >= 0),
  PRIMARY KEY ("account_id", "pet_id"),
  CHECK (copies BETWEEN 1 AND 16),
  CHECK (equipped_slot BETWEEN 1 AND 3)
);

CREATE TABLE pity (
  "account_id" text NOT NULL,
  "roster_version" bs_roster NOT NULL DEFAULT 'launch',
  "c" integer NOT NULL DEFAULT 0 CHECK ("c" >= 0),
  "target_pet_id" text,
  "updated_at" safe_uint NOT NULL,
  PRIMARY KEY ("account_id"),
  CHECK (c <= 79)
);

CREATE TABLE hatch_receipts (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "request" jsonb NOT NULL,
  "pulls" jsonb NOT NULL,
  "tx_id" text NOT NULL,
  "created_at" safe_uint NOT NULL,
  PRIMARY KEY ("id")
);

CREATE TABLE auctions (
  "id" text NOT NULL,
  "season_id" text NOT NULL,
  "trophy_id" text NOT NULL,
  "seller_id" text NOT NULL,
  "reserve" safe_uint NOT NULL,
  "price" safe_uint NOT NULL DEFAULT 0,
  "status" bs_auction_status NOT NULL DEFAULT 'open',
  "created_at" safe_uint NOT NULL,
  "original_end_at" safe_uint NOT NULL,
  "end_at" safe_uint NOT NULL,
  "settled_at" safe_uint,
  "buyer_id" text,
  "npc_buyer_id" text,
  "leader_bid_id" text,
  PRIMARY KEY ("id"),
  CHECK (original_end_at >= created_at),
  CHECK (end_at >= original_end_at),
  CHECK (buyer_id IS NULL OR npc_buyer_id IS NULL)
);

CREATE TABLE auction_bids (
  "id" text NOT NULL,
  "auction_id" text NOT NULL,
  "bidder_id" text,
  "npc_id" text,
  "max_bid" safe_uint NOT NULL,
  "created_at" safe_uint NOT NULL,
  PRIMARY KEY ("id"),
  CHECK ((bidder_id IS NULL) <> (npc_id IS NULL))
);

CREATE TABLE auction_escrow (
  "auction_id" text NOT NULL,
  "bid_id" text NOT NULL,
  "amount" safe_uint NOT NULL,
  "frozen" boolean NOT NULL DEFAULT false,
  "reserved_at" safe_uint NOT NULL,
  "released_at" safe_uint,
  PRIMARY KEY ("auction_id", "bid_id")
);

CREATE TABLE auction_treasury (
  "season_id" text NOT NULL,
  "balance" safe_uint NOT NULL DEFAULT 0,
  "seasonal_supply" safe_uint NOT NULL,
  "updated_at" safe_uint NOT NULL,
  PRIMARY KEY ("season_id")
);

CREATE TABLE auction_disputes (
  "auction_id" text NOT NULL,
  "opened_at" safe_uint NOT NULL,
  "resolved_at" safe_uint,
  "decision" bs_dispute_decision,
  PRIMARY KEY ("auction_id")
);

CREATE TABLE auction_dispute_balances (
  "season_id" text NOT NULL,
  "account_id" text NOT NULL,
  "original_balance" safe_uint NOT NULL,
  "cumulative_released" safe_uint NOT NULL DEFAULT 0,
  "credited_legacy" safe_uint NOT NULL DEFAULT 0,
  PRIMARY KEY ("season_id", "account_id"),
  CHECK (credited_legacy <= 100)
);

CREATE TABLE revenuecat_events (
  "id" text NOT NULL,
  "account_id" text,
  "event_type" text NOT NULL,
  "payload" jsonb NOT NULL,
  "received_at" safe_uint NOT NULL,
  "processed_at" safe_uint,
  PRIMARY KEY ("id")
);

CREATE TABLE purchases (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "event_id" text,
  "store" bs_purchase_store NOT NULL,
  "store_transaction_id" text NOT NULL,
  "sku_id" text NOT NULL,
  "season_id" text,
  "item_id" text,
  "purchase_scope" text,
  "purchased_at" safe_uint NOT NULL,
  "status" bs_purchase_status NOT NULL DEFAULT 'verified',
  "purchased_dewdrops" safe_uint NOT NULL DEFAULT 0,
  PRIMARY KEY ("id")
);

CREATE TABLE refunds (
  "id" text NOT NULL,
  "purchase_id" text NOT NULL,
  "event_id" text NOT NULL,
  "refunded_at" safe_uint NOT NULL,
  "dewdrops_revoked" safe_uint NOT NULL DEFAULT 0,
  "debt_recorded" safe_uint NOT NULL DEFAULT 0,
  PRIMARY KEY ("id")
);

CREATE TABLE entitlements (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "purchase_id" text,
  "item_id" text NOT NULL,
  "kind" text NOT NULL,
  "quantity" integer NOT NULL DEFAULT 1 CHECK ("quantity" >= 0),
  "granted_at" safe_uint NOT NULL,
  "expires_at" safe_uint,
  "redeemed_at" safe_uint,
  "revoked_at" safe_uint,
  "permanent" boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("id"),
  CHECK (quantity > 0),
  CHECK (NOT permanent OR expires_at IS NULL)
);

CREATE TABLE mailbox (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "entitlement_id" text NOT NULL,
  "created_at" safe_uint NOT NULL,
  "expires_at" safe_uint,
  "claimed_at" safe_uint,
  PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX accounts_uq_1 ON accounts ("device_key_hash");
CREATE UNIQUE INDEX accounts_uq_2 ON accounts ("invite_code");
CREATE UNIQUE INDEX accounts_uq_3 ON accounts (lower(handle));
CREATE INDEX accounts_idx_1 ON accounts ("link_group_id");
CREATE INDEX accounts_idx_2 ON accounts ("row_id");
CREATE INDEX accounts_idx_3 ON accounts ("guild_id");
ALTER TABLE wallets ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE UNIQUE INDEX audit_ledger_uq_1 ON audit_ledger ("tx_id", "posting_index");
ALTER TABLE audit_ledger ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX audit_ledger_idx_1 ON audit_ledger ("account_id", "currency", "created_at");
CREATE INDEX audit_ledger_idx_2 ON audit_ledger ("created_at");
ALTER TABLE idempotency_keys ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX idempotency_keys_idx_1 ON idempotency_keys ("created_at");
CREATE UNIQUE INDEX ftue_entitlements_uq_1 ON ftue_entitlements ("trophy_id");
ALTER TABLE ftue_entitlements ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE ftue_entitlements ADD FOREIGN KEY ("trophy_id") REFERENCES trophies ("id");
ALTER TABLE account_activity_days ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE event_outbox ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX event_outbox_idx_1 ON event_outbox ("account_id", "id");
CREATE INDEX event_outbox_idx_2 ON event_outbox ("created_at");
CREATE INDEX event_outbox_pending_notification ON event_outbox ("id") WHERE notified_at IS NULL;
CREATE UNIQUE INDEX job_outbox_uq_1 ON job_outbox ("dedupe_key");
CREATE INDEX job_outbox_idx_1 ON job_outbox ("available_at", "id") WHERE dispatched_at IS NULL;
ALTER TABLE telemetry_events ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX telemetry_events_idx_1 ON telemetry_events ("event", "ts_ms");
CREATE INDEX telemetry_events_idx_2 ON telemetry_events ("account_id", "ts_ms");
ALTER TABLE share_replays ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX share_replays_idx_1 ON share_replays ("account_id", "created_at");
CREATE UNIQUE INDEX seasons_uq_1 ON seasons ("starts_at");
CREATE INDEX seasons_idx_1 ON seasons ("resets_at");
CREATE UNIQUE INDEX beds_uq_1 ON beds ("account_id", "number");
CREATE UNIQUE INDEX beds_uq_2 ON beds ("account_id", "id");
ALTER TABLE beds ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE plants ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE plants ADD FOREIGN KEY ("bed_id") REFERENCES beds ("id");
CREATE INDEX plants_idx_1 ON plants ("account_id", "state");
CREATE INDEX plants_idx_2 ON plants ("bed_id", "state");
CREATE INDEX plants_armed_weather ON plants ("state", "account_id" COLLATE "C", "ready_at") WHERE overnight_risk_hold;
CREATE INDEX plants_raid_beacon_candidates ON plants (md5(id) COLLATE "C", id COLLATE "C")
  WHERE state = 'GROWING' AND kind IN ('flora', 'titan') AND cardinality(strikes) >= 2;
CREATE UNIQUE INDEX plants_one_active_per_bed ON plants ("bed_id")
  WHERE state IN ('GROWING', 'LOCKED', 'COMMITTED');
CREATE UNIQUE INDEX plant_cells_uq_1 ON plant_cells ("bed_id") WHERE released_at IS NULL;
ALTER TABLE plant_cells ADD FOREIGN KEY ("plant_id") REFERENCES plants ("id");
ALTER TABLE plant_cells ADD FOREIGN KEY ("bed_id") REFERENCES beds ("id");
ALTER TABLE seed_inventory ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE seed_inventory ADD FOREIGN KEY ("purchase_id") REFERENCES purchases ("id");
CREATE INDEX seed_inventory_idx_1 ON seed_inventory ("account_id", "id") WHERE redeemed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX seed_inventory_idx_2 ON seed_inventory ("purchase_id");
ALTER TABLE item_inventory ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE item_inventory ADD FOREIGN KEY ("purchase_id") REFERENCES purchases ("id");
CREATE INDEX item_inventory_idx_1 ON item_inventory ("account_id", "item_id") WHERE redeemed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX item_inventory_idx_2 ON item_inventory ("purchase_id");
CREATE UNIQUE INDEX trophies_uq_1 ON trophies ("plant_id");
ALTER TABLE trophies ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE trophies ADD FOREIGN KEY ("plant_id") REFERENCES plants ("id");
CREATE INDEX trophies_idx_1 ON trophies ("account_id", "created_at");
CREATE UNIQUE INDEX weather_epochs_uq_1 ON weather_epochs ("starts_at");
CREATE UNIQUE INDEX offline_queue_uq_1 ON offline_queue ("account_id", "position");
ALTER TABLE offline_queue ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE offline_queue ADD FOREIGN KEY ("plant_id") REFERENCES plants ("id");
ALTER TABLE offline_queue ADD FOREIGN KEY ("epoch_id") REFERENCES weather_epochs ("id");
CREATE INDEX offline_queue_idx_1 ON offline_queue ("plant_id", "epoch_id");
ALTER TABLE sync_cursors ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE sync_cursors ADD FOREIGN KEY ("last_epoch_id") REFERENCES weather_epochs ("id");
ALTER TABLE sync_cursors ADD FOREIGN KEY ("login_epoch_id") REFERENCES weather_epochs ("id");
ALTER TABLE bottle_state ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX bottle_state_idx_1 ON bottle_state ("expires_at");
ALTER TABLE fracture_daily ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE UNIQUE INDEX shop_epochs_uq_1 ON shop_epochs ("starts_at");
ALTER TABLE shop_slots ADD FOREIGN KEY ("shop_epoch_id") REFERENCES shop_epochs ("id");
CREATE UNIQUE INDEX shop_purchases_uq_1 ON shop_purchases ("account_id", "shop_epoch_id", "slot_id");
CREATE UNIQUE INDEX shop_purchases_uq_2 ON shop_purchases ("seed_id");
ALTER TABLE shop_purchases ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE shop_purchases ADD FOREIGN KEY ("seed_id") REFERENCES seed_inventory ("id");
CREATE UNIQUE INDEX bell_jar_reservations_uq_1 ON bell_jar_reservations ("account_id", "shop_epoch_id", "slot_id");
ALTER TABLE bell_jar_reservations ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX bell_jar_reservations_idx_1 ON bell_jar_reservations ("account_id", "expires_at") WHERE claimed_at IS NULL AND replaced_at IS NULL;
ALTER TABLE rows ADD FOREIGN KEY ("sister_row_id") REFERENCES rows ("id");
ALTER TABLE rows ADD FOREIGN KEY ("merged_into_id") REFERENCES rows ("id");
CREATE INDEX rows_idx_1 ON rows ("utc_offset_bucket", "install_week");
CREATE INDEX rows_idx_2 ON rows ("sister_row_id");
CREATE UNIQUE INDEX row_members_uq_1 ON row_members ("account_id") WHERE left_at IS NULL;
ALTER TABLE row_members ADD FOREIGN KEY ("row_id") REFERENCES rows ("id");
ALTER TABLE row_members ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX row_members_idx_1 ON row_members ("row_id", "joined_at") WHERE left_at IS NULL;
ALTER TABLE sister_row_invites ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE sister_row_invites ADD FOREIGN KEY ("row_id") REFERENCES rows ("id");
CREATE UNIQUE INDEX guild_members_uq_1 ON guild_members ("account_id") WHERE left_at IS NULL;
ALTER TABLE guild_members ADD FOREIGN KEY ("guild_id") REFERENCES guilds ("id");
ALTER TABLE guild_members ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX guild_members_idx_1 ON guild_members ("guild_id", "joined_at") WHERE left_at IS NULL;
CREATE INDEX guild_members_idx_2 ON guild_members ("account_id", "left_at");
CREATE UNIQUE INDEX guild_storm_slot_reservations_uq_1 ON guild_storm_slot_reservations ("guild_id", "slot_at") WHERE status IN ('reserved', 'active', 'fulfilled');
CREATE UNIQUE INDEX guild_storm_slot_reservations_uq_2 ON guild_storm_slot_reservations ("purchase_id");
ALTER TABLE guild_storm_slot_reservations ADD FOREIGN KEY ("guild_id") REFERENCES guilds ("id");
ALTER TABLE guild_storm_slot_reservations ADD FOREIGN KEY ("sponsor_id") REFERENCES accounts ("id");
ALTER TABLE guild_storm_slot_reservations ADD FOREIGN KEY ("purchase_id") REFERENCES purchases ("id");
CREATE INDEX guild_storm_slot_reservations_idx_1 ON guild_storm_slot_reservations ("status", "expires_at");
CREATE INDEX guild_storm_slot_reservations_idx_2 ON guild_storm_slot_reservations ("active_until");
ALTER TABLE guild_monuments ADD FOREIGN KEY ("guild_id") REFERENCES guilds ("id");
CREATE UNIQUE INDEX guild_monument_honor_roll_uq_1 ON guild_monument_honor_roll ("purchase_id");
ALTER TABLE guild_monument_honor_roll ADD FOREIGN KEY ("guild_id") REFERENCES guilds ("id");
ALTER TABLE guild_monument_honor_roll ADD FOREIGN KEY ("sponsor_id") REFERENCES accounts ("id");
ALTER TABLE guild_monument_honor_roll ADD FOREIGN KEY ("purchase_id") REFERENCES purchases ("id");
CREATE INDEX guild_monument_honor_roll_idx_1 ON guild_monument_honor_roll ("guild_id", "engraved_at");
CREATE UNIQUE INDEX referrals_uq_1 ON referrals ("invitee_device_hash");
ALTER TABLE referrals ADD FOREIGN KEY ("invitee_id") REFERENCES accounts ("id");
ALTER TABLE referrals ADD FOREIGN KEY ("inviter_id") REFERENCES accounts ("id");
ALTER TABLE referrals ADD FOREIGN KEY ("qualified_season_id") REFERENCES seasons ("id");
CREATE INDEX referrals_idx_1 ON referrals ("inviter_id", "qualified_season_id", "qualified_at");
ALTER TABLE referral_milestone_claims ADD FOREIGN KEY ("inviter_id") REFERENCES accounts ("id");
ALTER TABLE referral_milestone_claims ADD FOREIGN KEY ("season_id") REFERENCES seasons ("id");
CREATE UNIQUE INDEX push_devices_uq_1 ON push_devices ("token");
ALTER TABLE push_devices ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX push_devices_idx_1 ON push_devices ("account_id") WHERE revoked_at IS NULL;
ALTER TABLE push_prefs ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE push_fatigue ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE UNIQUE INDEX push_dispatch_log_uq_1 ON push_dispatch_log ("job_id", "device_id");
ALTER TABLE push_dispatch_log ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE push_dispatch_log ADD FOREIGN KEY ("device_id") REFERENCES push_devices ("id");
ALTER TABLE push_dispatch_log ADD FOREIGN KEY ("job_id") REFERENCES job_outbox ("id");
CREATE INDEX push_dispatch_log_idx_1 ON push_dispatch_log ("account_id", "created_at");
ALTER TABLE reports ADD FOREIGN KEY ("reporter_id") REFERENCES accounts ("id");
ALTER TABLE reports ADD FOREIGN KEY ("target_account_id") REFERENCES accounts ("id");
CREATE INDEX reports_idx_1 ON reports ("due_at", "id") WHERE status = 'open';
CREATE INDEX reports_idx_2 ON reports ("target_account_id", "created_at");
ALTER TABLE blocks ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE blocks ADD FOREIGN KEY ("blocked_id") REFERENCES accounts ("id");
CREATE INDEX blocks_idx_1 ON blocks ("blocked_id");
CREATE UNIQUE INDEX raids_uq_1 ON raids ("plant_id") WHERE state IN ('LOCKED', 'COMMITTED');
CREATE UNIQUE INDEX raids_uq_2 ON raids ("plant_id") WHERE successful;
ALTER TABLE raids ADD FOREIGN KEY ("attacker_id") REFERENCES accounts ("id");
ALTER TABLE raids ADD FOREIGN KEY ("defender_id") REFERENCES accounts ("id");
ALTER TABLE raids ADD FOREIGN KEY ("plant_id") REFERENCES plants ("id");
ALTER TABLE raids ADD FOREIGN KEY ("revenge_receipt_id") REFERENCES revenge_receipts ("id");
ALTER TABLE raids ADD FOREIGN KEY ("season_id") REFERENCES seasons ("id");
CREATE INDEX raids_idx_1 ON raids ("state", "commit_at");
CREATE INDEX raids_idx_2 ON raids ("attacker_id", "resolved_at");
CREATE INDEX raids_idx_3 ON raids ("defender_id", "resolved_at");
CREATE INDEX raids_idx_4 ON raids ("defender_id", "quiet_window_at");
ALTER TABLE raid_vines ADD FOREIGN KEY ("raid_id") REFERENCES raids ("id");
CREATE UNIQUE INDEX raid_cuts_uq_1 ON raid_cuts ("raid_id", "slot");
ALTER TABLE raid_cuts ADD FOREIGN KEY ("raid_id") REFERENCES raids ("id");
ALTER TABLE loss_receipts ADD FOREIGN KEY ("raid_id") REFERENCES raids ("id");
ALTER TABLE loss_receipts ADD FOREIGN KEY ("attacker_id") REFERENCES accounts ("id");
ALTER TABLE loss_receipts ADD FOREIGN KEY ("defender_id") REFERENCES accounts ("id");
ALTER TABLE loss_receipts ADD FOREIGN KEY ("season_id") REFERENCES seasons ("id");
CREATE INDEX loss_receipts_idx_1 ON loss_receipts ("defender_id", "created_at");
CREATE UNIQUE INDEX revenge_receipts_uq_1 ON revenge_receipts ("loss_raid_id");
ALTER TABLE revenge_receipts ADD FOREIGN KEY ("loss_raid_id") REFERENCES loss_receipts ("raid_id");
ALTER TABLE revenge_receipts ADD FOREIGN KEY ("attacker_id") REFERENCES accounts ("id");
ALTER TABLE revenge_receipts ADD FOREIGN KEY ("recipient_id") REFERENCES accounts ("id");
ALTER TABLE revenge_receipts ADD FOREIGN KEY ("next_beacon_plant_id") REFERENCES plants ("id");
CREATE INDEX revenge_receipts_idx_1 ON revenge_receipts ("recipient_id", "expires_at") WHERE consumed_at IS NULL;
ALTER TABLE raid_pairs ADD FOREIGN KEY ("first_id") REFERENCES accounts ("id");
ALTER TABLE raid_pairs ADD FOREIGN KEY ("second_id") REFERENCES accounts ("id");
ALTER TABLE raid_pairs ADD FOREIGN KEY ("raid_id") REFERENCES raids ("id");
ALTER TABLE pacts ADD FOREIGN KEY ("broken_by_id") REFERENCES accounts ("id");
CREATE INDEX pacts_idx_1 ON pacts ("ends_at");
CREATE UNIQUE INDEX pact_members_uq_1 ON pact_members ("account_id") WHERE released_at IS NULL;
ALTER TABLE pact_members ADD FOREIGN KEY ("pact_id") REFERENCES pacts ("id");
ALTER TABLE pact_members ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE pact_completions ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE pact_completions ADD FOREIGN KEY ("pact_id") REFERENCES pacts ("id");
CREATE INDEX pact_completions_idx_1 ON pact_completions ("account_id", "day");
CREATE UNIQUE INDEX wanted_posters_uq_1 ON wanted_posters ("pact_id");
ALTER TABLE wanted_posters ADD FOREIGN KEY ("oathbreaker_id") REFERENCES accounts ("id");
ALTER TABLE wanted_posters ADD FOREIGN KEY ("pact_id") REFERENCES pacts ("id");
CREATE INDEX wanted_posters_idx_1 ON wanted_posters ("oathbreaker_id", "expires_at");
CREATE UNIQUE INDEX standing_guards_uq_1 ON standing_guards ("fired_raid_id");
ALTER TABLE standing_guards ADD FOREIGN KEY ("defender_id") REFERENCES accounts ("id");
ALTER TABLE standing_guards ADD FOREIGN KEY ("guard_account_id") REFERENCES accounts ("id");
ALTER TABLE standing_guards ADD FOREIGN KEY ("token_id") REFERENCES sos_tokens ("id");
ALTER TABLE standing_guards ADD FOREIGN KEY ("fired_raid_id") REFERENCES raids ("id");
CREATE INDEX standing_guards_idx_1 ON standing_guards ("defender_id", "expires_at") WHERE fired_raid_id IS NULL;
CREATE UNIQUE INDEX sos_ledger_uq_1 ON sos_ledger ("defender_id", "day", "day_slot");
ALTER TABLE sos_ledger ADD FOREIGN KEY ("raid_id") REFERENCES raids ("id");
ALTER TABLE sos_ledger ADD FOREIGN KEY ("defender_id") REFERENCES accounts ("id");
ALTER TABLE sos_ledger ADD FOREIGN KEY ("guard_id") REFERENCES standing_guards ("id");
ALTER TABLE sos_ledger ADD FOREIGN KEY ("token_id") REFERENCES sos_tokens ("id");
ALTER TABLE raid_daily_allowances ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE npc_raid_rewards ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX npc_raid_rewards_idx_1 ON npc_raid_rewards ("account_id", "day");
CREATE UNIQUE INDEX sos_tokens_uq_1 ON sos_tokens ("token_hash");
ALTER TABLE sos_tokens ADD FOREIGN KEY ("defender_id") REFERENCES accounts ("id");
ALTER TABLE sos_tokens ADD FOREIGN KEY ("raid_id") REFERENCES raids ("id");
CREATE INDEX sos_tokens_idx_1 ON sos_tokens ("raid_id");
CREATE INDEX sos_tokens_idx_2 ON sos_tokens ("defender_id", "expires_at");
CREATE UNIQUE INDEX sos_web_taps_uq_1 ON sos_web_taps ("token_id", "cookie_hash");
ALTER TABLE sos_web_taps ADD FOREIGN KEY ("token_id") REFERENCES sos_tokens ("id");
CREATE INDEX sos_web_taps_idx_1 ON sos_web_taps ("token_id", "hold_start_at");
ALTER TABLE account_network_observations ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX account_network_observations_idx_1 ON account_network_observations ("account_id", "observed_at");
CREATE INDEX account_network_observations_expiry ON account_network_observations ("observed_at", "id");
CREATE UNIQUE INDEX daily_storm_attempts_uq_1 ON daily_storm_attempts ("account_id", "day") WHERE ranked;
CREATE UNIQUE INDEX daily_storm_attempts_uq_2 ON daily_storm_attempts ("share_code");
CREATE UNIQUE INDEX daily_storm_attempts_uq_device ON daily_storm_attempts ("day", "ranked_device_hash") WHERE ranked;
CREATE INDEX daily_storm_attempts_pending ON daily_storm_attempts ("revealed_at") WHERE finished_at IS NULL;
ALTER TABLE daily_storm_attempts ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE daily_storm_attempts ADD FOREIGN KEY ("day") REFERENCES daily_storm_days ("day");
ALTER TABLE daily_storm_attempts ADD FOREIGN KEY ("share_code") REFERENCES share_replays ("code");
CREATE INDEX daily_storm_attempts_idx_1 ON daily_storm_attempts ("day", "score") WHERE ranked AND finished_at IS NOT NULL;
CREATE INDEX daily_storm_attempts_idx_2 ON daily_storm_attempts ("account_id", "day");
ALTER TABLE daily_storm_ledger ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE daily_storm_ledger ADD FOREIGN KEY ("attempted_day") REFERENCES daily_storm_days ("day");
ALTER TABLE daily_storm_ledger ADD FOREIGN KEY ("completed_day") REFERENCES daily_storm_days ("day");
CREATE UNIQUE INDEX pets_uq_1 ON pets ("account_id", "equipped_slot");
ALTER TABLE pets ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE pity ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE UNIQUE INDEX hatch_receipts_uq_1 ON hatch_receipts ("account_id", "idempotency_key");
CREATE UNIQUE INDEX hatch_receipts_uq_2 ON hatch_receipts ("tx_id");
ALTER TABLE hatch_receipts ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE UNIQUE INDEX auctions_uq_1 ON auctions ("trophy_id") WHERE status IN ('open', 'disputed');
ALTER TABLE auctions ADD FOREIGN KEY ("season_id") REFERENCES seasons ("id");
ALTER TABLE auctions ADD FOREIGN KEY ("trophy_id") REFERENCES trophies ("id");
ALTER TABLE auctions ADD FOREIGN KEY ("seller_id") REFERENCES accounts ("id");
ALTER TABLE auctions ADD FOREIGN KEY ("buyer_id") REFERENCES accounts ("id");
ALTER TABLE auctions ADD FOREIGN KEY ("leader_bid_id") REFERENCES auction_bids ("id");
CREATE INDEX auctions_idx_1 ON auctions ("status", "end_at");
CREATE INDEX auctions_open_by_season ON auctions ("season_id", "end_at") WHERE status = 'open';
CREATE INDEX auctions_idx_2 ON auctions ("seller_id", "created_at");
CREATE INDEX auctions_idx_3 ON auctions ("buyer_id", "settled_at");
ALTER TABLE auction_bids ADD FOREIGN KEY ("auction_id") REFERENCES auctions ("id");
ALTER TABLE auction_bids ADD FOREIGN KEY ("bidder_id") REFERENCES accounts ("id");
CREATE INDEX auction_bids_idx_1 ON auction_bids ("auction_id", "created_at");
CREATE INDEX auction_bids_idx_2 ON auction_bids ("bidder_id", "created_at");
CREATE UNIQUE INDEX auction_escrow_uq_1 ON auction_escrow ("auction_id") WHERE released_at IS NULL;
ALTER TABLE auction_escrow ADD FOREIGN KEY ("auction_id") REFERENCES auctions ("id");
ALTER TABLE auction_escrow ADD FOREIGN KEY ("bid_id") REFERENCES auction_bids ("id");
ALTER TABLE auction_treasury ADD FOREIGN KEY ("season_id") REFERENCES seasons ("id");
ALTER TABLE auction_disputes ADD FOREIGN KEY ("auction_id") REFERENCES auctions ("id");
ALTER TABLE auction_dispute_balances ADD FOREIGN KEY ("season_id") REFERENCES seasons ("id");
ALTER TABLE auction_dispute_balances ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE revenuecat_events ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
CREATE INDEX revenuecat_events_idx_1 ON revenuecat_events ("received_at") WHERE processed_at IS NULL;
CREATE UNIQUE INDEX purchases_uq_1 ON purchases ("store", "store_transaction_id");
CREATE UNIQUE INDEX purchases_uq_2 ON purchases ("account_id", "purchase_scope");
ALTER TABLE purchases ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE purchases ADD FOREIGN KEY ("event_id") REFERENCES revenuecat_events ("id");
ALTER TABLE purchases ADD FOREIGN KEY ("season_id") REFERENCES seasons ("id");
CREATE INDEX purchases_idx_1 ON purchases ("account_id", "purchased_at");
CREATE UNIQUE INDEX refunds_uq_1 ON refunds ("purchase_id");
CREATE UNIQUE INDEX refunds_uq_2 ON refunds ("event_id");
ALTER TABLE refunds ADD FOREIGN KEY ("purchase_id") REFERENCES purchases ("id");
ALTER TABLE refunds ADD FOREIGN KEY ("event_id") REFERENCES revenuecat_events ("id");
CREATE UNIQUE INDEX entitlements_uq_1 ON entitlements ("purchase_id", "item_id");
ALTER TABLE entitlements ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE entitlements ADD FOREIGN KEY ("purchase_id") REFERENCES purchases ("id");
CREATE INDEX entitlements_idx_1 ON entitlements ("account_id", "kind") WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX mailbox_uq_1 ON mailbox ("entitlement_id");
ALTER TABLE mailbox ADD FOREIGN KEY ("account_id") REFERENCES accounts ("id");
ALTER TABLE mailbox ADD FOREIGN KEY ("entitlement_id") REFERENCES entitlements ("id");
CREATE INDEX mailbox_idx_1 ON mailbox ("account_id", "created_at") WHERE claimed_at IS NULL;

ALTER TABLE plants ADD FOREIGN KEY (account_id, bed_id) REFERENCES beds (account_id, id);
ALTER TABLE accounts ADD FOREIGN KEY (id, lantern_bed_id) REFERENCES beds (account_id, id);
ALTER TABLE shop_purchases ADD FOREIGN KEY (shop_epoch_id, slot_id) REFERENCES shop_slots (shop_epoch_id, slot_id);
ALTER TABLE bell_jar_reservations ADD FOREIGN KEY (shop_epoch_id, slot_id) REFERENCES shop_slots (shop_epoch_id, slot_id);
ALTER TABLE raid_cuts ADD FOREIGN KEY (raid_id, slot) REFERENCES raid_vines (raid_id, slot);
ALTER TABLE raids ADD UNIQUE (id, defender_id);
ALTER TABLE sos_ledger ADD FOREIGN KEY (raid_id, defender_id) REFERENCES raids (id, defender_id);

CREATE FUNCTION reject_append_only_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER audit_ledger_append_only BEFORE UPDATE OR DELETE ON audit_ledger
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();
CREATE TRIGGER weather_epochs_append_only BEFORE UPDATE OR DELETE ON weather_epochs
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();
CREATE TRIGGER loss_receipts_append_only BEFORE UPDATE OR DELETE ON loss_receipts
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();
CREATE TRIGGER ftue_entitlements_append_only BEFORE UPDATE OR DELETE ON ftue_entitlements
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();

CREATE FUNCTION preserve_referral_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR
     (OLD.invitee_id, OLD.inviter_id, OLD.bound_at, OLD.invitee_device_hash)
       IS DISTINCT FROM (NEW.invitee_id, NEW.inviter_id, NEW.bound_at, NEW.invitee_device_hash) THEN
    RAISE EXCEPTION 'Referral bindings are permanent' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER referrals_permanent BEFORE UPDATE OR DELETE ON referrals
  FOR EACH ROW EXECUTE FUNCTION preserve_referral_binding();

-- Hold the allocator row until commit so an SSE cursor never skips a late commit.
CREATE TABLE event_sequence (
  singleton boolean PRIMARY KEY CHECK (singleton),
  last_id safe_uint NOT NULL
);
INSERT INTO event_sequence VALUES (true, 0);

CREATE FUNCTION assign_event_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE event_sequence SET last_id = last_id + 1 WHERE singleton RETURNING last_id INTO NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER event_outbox_id BEFORE INSERT ON event_outbox
  FOR EACH ROW EXECUTE FUNCTION assign_event_id();

ALTER TABLE plants
  ADD COLUMN exhibition_only boolean NOT NULL DEFAULT false,
  ADD COLUMN bound boolean NOT NULL DEFAULT false,
  ADD COLUMN lantern_frame boolean NOT NULL DEFAULT false;

CREATE TABLE presence_intervals (
  account_id text NOT NULL REFERENCES accounts (id),
  starts_at safe_uint NOT NULL,
  expires_at safe_uint NOT NULL,
  quiet_start_minute integer NOT NULL,
  quiet_duration_minutes integer NOT NULL,
  utc_offset_minutes bigint NOT NULL,
  PRIMARY KEY (account_id, starts_at),
  CHECK (expires_at > starts_at)
);
CREATE INDEX presence_intervals_account_expiry ON presence_intervals (account_id, expires_at);

CREATE TABLE weather_announcements (
  epoch_id safe_uint PRIMARY KEY REFERENCES weather_epochs (id)
);

CREATE TABLE shop_announcements (
  epoch_id safe_uint PRIMARY KEY REFERENCES shop_epochs (id)
);

CREATE TABLE bell_jar_sweeps (
  epoch_id safe_uint PRIMARY KEY REFERENCES shop_epochs (id),
  last_account_id text COLLATE "C",
  finished boolean NOT NULL DEFAULT false
);
