ALTER TABLE push_devices
  ADD COLUMN segment_slot bigint GENERATED ALWAYS AS IDENTITY (MAXVALUE 4294967295) UNIQUE,
  ADD COLUMN segment_revision safe_uint NOT NULL DEFAULT 1,
  ADD COLUMN segment_dirty boolean NOT NULL DEFAULT true,
  ADD COLUMN segment_refresh_at safe_uint;

CREATE INDEX push_devices_segment_dirty_idx ON push_devices (id) WHERE segment_dirty;
CREATE INDEX push_devices_segment_refresh_idx ON push_devices (segment_refresh_at) WHERE segment_refresh_at IS NOT NULL;

CREATE FUNCTION mark_push_device_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.segment_revision := OLD.segment_revision + 1;
  NEW.segment_dirty := true;
  RETURN NEW;
END;
$$;

CREATE TRIGGER push_device_segment_changed
BEFORE UPDATE OF account_id, os_muted, muted_channels, revoked_at ON push_devices
FOR EACH ROW EXECUTE FUNCTION mark_push_device_changed();

CREATE FUNCTION mark_account_push_devices_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_id text;
BEGIN
  IF TG_TABLE_NAME = 'accounts' THEN owner_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN owner_id := OLD.account_id;
  ELSE owner_id := NEW.account_id;
  END IF;

  UPDATE push_devices SET segment_dirty = true, segment_revision = segment_revision + 1
    WHERE account_id = owner_id AND revoked_at IS NULL;
  RETURN NULL;
END;
$$;

CREATE TRIGGER account_push_segment_changed
AFTER UPDATE OF utc_offset_minutes, ejected_at ON accounts
FOR EACH ROW WHEN (OLD.utc_offset_minutes IS DISTINCT FROM NEW.utc_offset_minutes OR OLD.ejected_at IS DISTINCT FROM NEW.ejected_at)
EXECUTE FUNCTION mark_account_push_devices_changed();

CREATE TRIGGER push_preferences_segment_changed
AFTER INSERT OR UPDATE OR DELETE ON push_prefs
FOR EACH ROW EXECUTE FUNCTION mark_account_push_devices_changed();

CREATE TRIGGER push_fatigue_segment_added_or_deleted
AFTER INSERT OR DELETE ON push_fatigue
FOR EACH ROW EXECUTE FUNCTION mark_account_push_devices_changed();

CREATE TRIGGER push_fatigue_segment_changed
AFTER UPDATE OF hardcore, throttled_until ON push_fatigue
FOR EACH ROW WHEN (OLD.hardcore IS DISTINCT FROM NEW.hardcore OR OLD.throttled_until IS DISTINCT FROM NEW.throttled_until)
EXECUTE FUNCTION mark_account_push_devices_changed();
