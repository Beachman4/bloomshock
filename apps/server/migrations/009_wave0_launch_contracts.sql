-- migrate() runs all pending files in one transaction. Do not use these labels until commit.
ALTER TYPE ad_placement ADD VALUE 'restock_peek';
ALTER TYPE ad_placement ADD VALUE 'shatter_seed';

CREATE TYPE bs_plant_provenance AS ENUM ('ordinary', 'first_front', 'experiment');
ALTER TABLE accounts ADD COLUMN onboarding_immunity_until safe_uint;
ALTER TABLE seed_inventory
  ADD COLUMN weight_floor_grams integer CHECK (weight_floor_grams BETWEEN 1 AND 4500000),
  ADD COLUMN provenance bs_plant_provenance NOT NULL DEFAULT 'ordinary',
  ADD CHECK (provenance <> 'first_front' OR (bound AND no_fracture_drop AND rarity = 'common' AND kind = 'flora'));
ALTER TABLE plants
  ADD COLUMN provenance bs_plant_provenance NOT NULL DEFAULT 'ordinary',
  ADD CHECK (provenance <> 'first_front' OR (bound AND no_fracture_drop AND rarity = 'common' AND kind = 'flora'));

CREATE FUNCTION keep_plant_provenance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.provenance <> OLD.provenance THEN
    RAISE EXCEPTION 'Plant provenance cannot change' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER keep_seed_provenance BEFORE UPDATE OF provenance ON seed_inventory
  FOR EACH ROW EXECUTE FUNCTION keep_plant_provenance();
CREATE TRIGGER keep_plant_provenance BEFORE UPDATE OF provenance ON plants
  FOR EACH ROW EXECUTE FUNCTION keep_plant_provenance();

CREATE FUNCTION valid_jar_weather(jars text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT jars <@ ARRAY['rain','frost','lightning','blood_moon','aurora']::text[]
    AND coalesce(array_ndims(jars), 1) = 1 AND array_position(jars, NULL) IS NULL
$$;

-- One locked row per account, retained after completion to prevent a second grant.
CREATE TABLE first_front (
  account_id text PRIMARY KEY REFERENCES accounts(id),
  started_at safe_uint NOT NULL,
  expires_at safe_uint NOT NULL CHECK (expires_at = started_at + 86400000),
  next_jar_at safe_uint NOT NULL CHECK (next_jar_at >= started_at),
  completed_at safe_uint CHECK (completed_at >= started_at),
  deck text[] NOT NULL CHECK (valid_jar_weather(deck) AND cardinality(deck) = 12),
  hand text[] NOT NULL CHECK (valid_jar_weather(hand)),
  draw_index integer NOT NULL DEFAULT 3 CHECK (draw_index BETWEEN 3 AND 12),
  hand_revision integer NOT NULL DEFAULT 0 CHECK (hand_revision BETWEEN 0 AND 12),
  CHECK (cardinality(hand) = draw_index - hand_revision AND cardinality(hand) <= 3)
);

-- Keep consumed racks so the account transaction can check its UTC cap and source epochs.
CREATE TABLE storm_racks (
  account_id text REFERENCES accounts(id),
  day safe_uint,
  rack_number integer CHECK (rack_number BETWEEN 1 AND 3),
  created_at safe_uint NOT NULL CHECK (day = created_at / 86400000),
  epoch_ids integer[] NOT NULL,
  jars text[] NOT NULL CHECK (valid_jar_weather(jars) AND cardinality(jars) BETWEEN 3 AND 5),
  hand_revision integer NOT NULL DEFAULT 0 CHECK (hand_revision BETWEEN 0 AND cardinality(jars)),
  PRIMARY KEY (account_id, day, rack_number),
  CHECK (cardinality(epoch_ids) = cardinality(jars) AND array_position(epoch_ids, NULL) IS NULL)
);

-- Three jars per return while the free Welcome Mythic and Sprint Seeds enter the economy.
CREATE FUNCTION check_rack_age() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF cardinality(NEW.jars) > 3 AND NEW.created_at < (SELECT created_at FROM accounts WHERE id = NEW.account_id) + 86400000 THEN
    RAISE EXCEPTION 'Day zero rack too large' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_rack_age BEFORE INSERT OR UPDATE ON storm_racks
  FOR EACH ROW EXECUTE FUNCTION check_rack_age();

CREATE TABLE recipe_counters (
  recipe_id text PRIMARY KEY,
  last_serial safe_uint NOT NULL DEFAULT 0
);
CREATE TABLE recipe_discoveries (
  account_id text REFERENCES accounts(id),
  recipe_id text REFERENCES recipe_counters(recipe_id),
  serial safe_uint NOT NULL CHECK (serial > 0),
  plant_id text NOT NULL REFERENCES plants(id),
  discovered_at safe_uint NOT NULL,
  PRIMARY KEY (account_id, recipe_id),
  UNIQUE (recipe_id, serial)
);
CREATE FUNCTION require_ordinary_discovery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM plants WHERE id = NEW.plant_id AND account_id = NEW.account_id AND provenance = 'ordinary') THEN
    RAISE EXCEPTION 'Ineligible discovery plant' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER ordinary_discovery BEFORE INSERT ON recipe_discoveries
  FOR EACH ROW EXECUTE FUNCTION require_ordinary_discovery();
CREATE TRIGGER recipe_discoveries_append_only BEFORE UPDATE OR DELETE ON recipe_discoveries
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();

CREATE TABLE challenge_records (
  code text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  version integer NOT NULL DEFAULT 1 CHECK (version = 1),
  created_at safe_uint NOT NULL,
  preview jsonb NOT NULL CHECK (jsonb_typeof(preview) = 'object'),
  committed_result jsonb NOT NULL CHECK (jsonb_typeof(committed_result) = 'object'),
  CHECK (CASE preview->>'kind'
    WHEN 'hold' THEN preview - ARRAY['kind','artId','bankSuncoins','shatterPercent','weather'] = '{}'::jsonb
      AND preview ?& ARRAY['artId','bankSuncoins','shatterPercent','weather'] AND committed_result ?& ARRAY['outcome','netSuncoins']
    WHEN 'ghost' THEN preview - ARRAY['kind','archivedDay'] = '{}'::jsonb
      AND preview ? 'archivedDay' AND committed_result ?& ARRAY['score','replayId']
    ELSE false END)
);
CREATE INDEX challenge_records_sender ON challenge_records(account_id, created_at);
CREATE TRIGGER challenge_records_append_only BEFORE UPDATE OR DELETE ON challenge_records
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();
