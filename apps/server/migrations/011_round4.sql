ALTER TABLE accounts
  ADD COLUMN purged_at safe_uint CHECK (purged_at IS NULL OR (deleted_at IS NOT NULL AND purged_at >= deleted_at)),
  ADD COLUMN purge_overdue_alerted_at safe_uint,
  ADD COLUMN active_wing text CHECK (active_wing IN ('brass_skylight', 'gilded_filigree', 'astral_vault')),
  ADD COLUMN perched_pet_id text;

CREATE INDEX accounts_pending_purge ON accounts (deleted_at, id) WHERE deleted_at IS NOT NULL AND purged_at IS NULL;

ALTER TABLE account_deletion_requests
  DROP CONSTRAINT account_deletion_requests_check,
  ALTER COLUMN email DROP NOT NULL,
  ADD COLUMN status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'verified', 'completed', 'rejected')),
  ADD COLUMN resolution text CHECK (resolution IN ('purged', 'ownership_unverified', 'account_not_found', 'withdrawn')),
  ADD COLUMN verified_at safe_uint,
  ADD COLUMN resolved_at safe_uint,
  ADD COLUMN overdue_alerted_at safe_uint,
  ADD CHECK (CASE status
    WHEN 'received' THEN email IS NOT NULL AND (nullif(btrim(account_id), '') IS NOT NULL OR nullif(btrim(handle), '') IS NOT NULL)
      AND verified_at IS NULL AND resolved_at IS NULL AND resolution IS NULL
    WHEN 'verified' THEN account_id IS NOT NULL AND verified_at IS NOT NULL AND resolved_at IS NULL AND resolution IS NULL
    ELSE email IS NULL AND account_id IS NULL AND handle IS NULL AND reason IS NULL AND resolved_at IS NOT NULL AND resolution IS NOT NULL
  END);

CREATE INDEX account_deletion_requests_queue ON account_deletion_requests (status, received_at, id);
CREATE INDEX account_deletion_requests_account ON account_deletion_requests (account_id) WHERE account_id IS NOT NULL;

CREATE TABLE garden_replays (
  account_id text PRIMARY KEY REFERENCES accounts (id),
  replay jsonb NOT NULL CHECK (jsonb_typeof(replay) = 'object')
);

CREATE TABLE retired_recipe_serials (
  recipe_id text REFERENCES recipe_counters (recipe_id),
  serial safe_uint CHECK (serial > 0),
  PRIMARY KEY (recipe_id, serial)
);

CREATE TRIGGER retired_recipe_serials_append_only BEFORE UPDATE OR DELETE ON retired_recipe_serials
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();

CREATE FUNCTION retire_deleted_recipe_serial() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND purged_at IS NOT NULL) THEN
    INSERT INTO retired_recipe_serials (recipe_id, serial) VALUES (OLD.recipe_id, OLD.serial);
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Recipe discoveries are append-only' USING ERRCODE = '23514';
END;
$$;

DROP TRIGGER recipe_discoveries_append_only ON recipe_discoveries;
CREATE TRIGGER recipe_discoveries_append_only BEFORE UPDATE OR DELETE ON recipe_discoveries
  FOR EACH ROW EXECUTE FUNCTION retire_deleted_recipe_serial();

CREATE FUNCTION erase_deleted_challenge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (
    SELECT 1 FROM accounts WHERE id = CASE WHEN TG_TABLE_NAME = 'challenge_records' THEN (to_jsonb(OLD)->>'account_id')
      ELSE (SELECT account_id FROM challenge_records WHERE code = OLD.code) END AND purged_at IS NOT NULL
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Challenge records are append-only' USING ERRCODE = '23514';
END;
$$;

DROP TRIGGER challenge_records_append_only ON challenge_records;
DROP TRIGGER dare_choices_append_only ON dare_choices;
CREATE TRIGGER challenge_records_append_only BEFORE UPDATE OR DELETE ON challenge_records
  FOR EACH ROW EXECUTE FUNCTION erase_deleted_challenge();
CREATE TRIGGER dare_choices_append_only BEFORE UPDATE OR DELETE ON dare_choices
  FOR EACH ROW EXECUTE FUNCTION erase_deleted_challenge();

CREATE FUNCTION erase_deleted_ftue() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id AND purged_at IS NOT NULL) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'FTUE entitlements are append-only' USING ERRCODE = '23514';
END;
$$;

DROP TRIGGER ftue_entitlements_append_only ON ftue_entitlements;
CREATE TRIGGER ftue_entitlements_append_only BEFORE UPDATE OR DELETE ON ftue_entitlements
  FOR EACH ROW EXECUTE FUNCTION erase_deleted_ftue();

CREATE OR REPLACE FUNCTION preserve_referral_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (OLD.invitee_id, OLD.inviter_id, OLD.bound_at)
      IS DISTINCT FROM (NEW.invitee_id, NEW.inviter_id, NEW.bound_at) OR
    (OLD.invitee_device_hash IS DISTINCT FROM NEW.invitee_device_hash AND NOT (
      NEW.invitee_device_hash IS NULL AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.invitee_id AND purged_at IS NOT NULL)
    )) THEN
    RAISE EXCEPTION 'Referral bindings are permanent' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION require_ordinary_discovery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM retired_recipe_serials WHERE recipe_id = NEW.recipe_id AND serial = NEW.serial) THEN
    RAISE EXCEPTION 'Recipe serial is already allocated' USING ERRCODE = '23505';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM plants p JOIN accounts a ON a.id = p.account_id
    WHERE p.id = NEW.plant_id AND a.id = NEW.account_id AND p.provenance = 'ordinary'
      AND NOT a.internal_test AND a.cohort_id !~* '^(internal|test)($|[-_:])'
      AND a.deleted_at IS NULL AND a.ejected_at IS NULL) THEN
    RAISE EXCEPTION 'Ineligible discovery plant or account' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
