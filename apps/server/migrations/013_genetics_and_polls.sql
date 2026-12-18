-- Genes / Variants (Half-Moon var. dimidiata, Ghost var. albina), provenance cards, the Herbarium,
-- Daily Storm Mystery Bulbs and zero-stake "SURVIVE or SHATTER?" polls.

ALTER TABLE plants
  ADD COLUMN gene text CHECK (gene IN ('half_moon', 'ghost')),
  ADD COLUMN gene_pattern smallint CHECK (gene_pattern BETWEEN 0 AND 3),
  ADD COLUMN gene_source text CHECK (gene_source IN ('roll', 'day1_intro', 'mystery_bulb')),
  ADD COLUMN peak_shatter_pp integer NOT NULL DEFAULT 0 CHECK (peak_shatter_pp BETWEEN 0 AND 100),
  ADD CHECK (CASE WHEN gene = 'half_moon' THEN gene_pattern IS NOT NULL ELSE gene_pattern IS NULL END),
  ADD CHECK ((gene IS NULL) = (gene_source IS NULL));

ALTER TABLE seed_inventory
  ADD COLUMN gene text CHECK (gene IN ('half_moon', 'ghost')),
  ADD COLUMN gene_pattern smallint CHECK (gene_pattern BETWEEN 0 AND 3),
  ADD CHECK (CASE WHEN gene = 'half_moon' THEN gene_pattern IS NOT NULL ELSE gene_pattern IS NULL END);

ALTER TABLE trophies
  ADD COLUMN gene text CHECK (gene IN ('half_moon', 'ghost')),
  ADD COLUMN gene_pattern smallint CHECK (gene_pattern BETWEEN 0 AND 3),
  ADD COLUMN gene_source text CHECK (gene_source IN ('roll', 'day1_intro', 'mystery_bulb')),
  ADD COLUMN peak_shatter_pp integer NOT NULL DEFAULT 0 CHECK (peak_shatter_pp BETWEEN 0 AND 100),
  ADD COLUMN base_appraisal safe_uint,
  ADD COLUMN weight_grams integer CHECK (weight_grams IS NULL OR weight_grams BETWEEN 1 AND 4500000),
  ADD COLUMN storms_survived integer NOT NULL DEFAULT 0 CHECK (storms_survived BETWEEN 0 AND 5),
  ADD COLUMN cultivated_by text,
  ADD COLUMN serial safe_uint CHECK (serial IS NULL OR serial > 0),
  ADD CHECK (CASE WHEN gene = 'half_moon' THEN gene_pattern IS NOT NULL ELSE gene_pattern IS NULL END),
  ADD CHECK ((gene IS NULL) = (gene_source IS NULL));

-- Legacy trophies keep their recorded appraisal as the 1.00× NPC valuation.
UPDATE trophies SET base_appraisal = appraisal WHERE base_appraisal IS NULL;

CREATE INDEX trophies_gene ON trophies (gene, created_at) WHERE gene IS NOT NULL;

-- Gene rolls happen on the first 8 earned ordinary flora seeds planted per UTC day.
CREATE TABLE daily_gene_rolls (
  account_id text NOT NULL REFERENCES accounts (id),
  day safe_uint NOT NULL,
  rolls integer NOT NULL DEFAULT 0 CHECK (rolls BETWEEN 0 AND 8),
  PRIMARY KEY (account_id, day)
);

CREATE TABLE specimen_serials (
  species_id text PRIMARY KEY CHECK (btrim(species_id) <> ''),
  last_serial safe_uint NOT NULL CHECK (last_serial > 0)
);

-- Permanent record of every harvested or preserved genetic specimen. Never requires Preserve.
CREATE TABLE herbarium_entries (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts (id),
  plant_id text NOT NULL UNIQUE REFERENCES plants (id),
  trophy_id text REFERENCES trophies (id),
  species_id text NOT NULL,
  art_id text NOT NULL,
  rarity bs_rarity NOT NULL,
  gene text NOT NULL CHECK (gene IN ('half_moon', 'ghost')),
  gene_pattern smallint CHECK (gene_pattern BETWEEN 0 AND 3),
  gene_source text NOT NULL CHECK (gene_source IN ('roll', 'day1_intro', 'mystery_bulb')),
  terminal text NOT NULL CHECK (terminal IN ('harvest', 'preserve')),
  weight_grams integer NOT NULL CHECK (weight_grams BETWEEN 1 AND 4500000),
  storms_survived integer NOT NULL DEFAULT 0 CHECK (storms_survived BETWEEN 0 AND 5),
  peak_shatter_pp integer NOT NULL DEFAULT 0 CHECK (peak_shatter_pp BETWEEN 0 AND 100),
  appraisal safe_uint NOT NULL,
  recorded_at safe_uint NOT NULL,
  CHECK (CASE WHEN gene = 'half_moon' THEN gene_pattern IS NOT NULL ELSE gene_pattern IS NULL END)
);
CREATE INDEX herbarium_entries_account ON herbarium_entries (account_id, recorded_at DESC);

-- Zero-stake community predictions. Nothing is wagered: one free guess per visitor per shared link.
CREATE TABLE hold_poll_votes (
  code text NOT NULL CHECK (btrim(code) <> ''),
  voter_hash text NOT NULL CHECK (btrim(voter_hash) <> ''),
  prediction text NOT NULL CHECK (prediction IN ('survive', 'shatter')),
  voted_at safe_uint NOT NULL,
  PRIMARY KEY (code, voter_hash)
);
CREATE TRIGGER hold_poll_votes_append_only BEFORE UPDATE OR DELETE ON hold_poll_votes
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();

CREATE TABLE hold_poll_tallies (
  code text PRIMARY KEY CHECK (btrim(code) <> ''),
  survive_count safe_uint NOT NULL DEFAULT 0,
  shatter_count safe_uint NOT NULL DEFAULT 0
);

-- Hold dares may carry the specimen's gene so the shared page renders its art.
ALTER TABLE challenge_records DROP CONSTRAINT challenge_records_check;
ALTER TABLE challenge_records ADD CONSTRAINT challenge_records_check CHECK (CASE preview->>'kind'
    WHEN 'hold' THEN preview - ARRAY['kind','artId','bankSuncoins','shatterPercent','weather','gene','genePattern'] = '{}'::jsonb
      AND preview ?& ARRAY['artId','bankSuncoins','shatterPercent','weather'] AND committed_result ?& ARRAY['outcome','netSuncoins']
    WHEN 'ghost' THEN preview - ARRAY['kind','archivedDay'] = '{}'::jsonb
      AND preview ? 'archivedDay' AND committed_result ?& ARRAY['score','replayId']
    ELSE false END);
