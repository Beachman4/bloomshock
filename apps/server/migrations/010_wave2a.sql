-- IDs only. Predicates live exclusively in the server.
INSERT INTO recipe_counters (recipe_id) VALUES
  ('b4f0c9b3b9ec91b8'),
  ('0f28a97bb67893d8'),
  ('4c6612e855519f12'),
  ('ac3c9a7c42b2ec9e'),
  ('dba063bbf8bb7fab'),
  ('3dc12bac41599580'),
  ('899129f581b6e4aa'),
  ('591ee2d6ddd56293'),
  ('6c1af09ff24dd972'),
  ('37c2ccd98604ad6b'),
  ('5fbd1971d4055274'),
  ('10ad5a176e4d27d0'),
  ('077981f846446093'),
  ('729d766a88fef8a5'),
  ('a050368b27444c68'),
  ('e6dba39bf761eea5'),
  ('05ca37debbf24e04'),
  ('24c6a07b3b28fae8'),
  ('0ca370ef3787f77f'),
  ('5fa4b6c7ea3fa4fa'),
  ('d4b57a5760942803'),
  ('686a47ffe74f0e64'),
  ('67c49cee427d184a'),
  ('801b47c842dfee45'),
  ('8d8bfcb5954dc631'),
  ('c19f35ae4a8da191'),
  ('926e46aab9c961e7'),
  ('12185e23ff520354'),
  ('f6be75aec9134510'),
  ('989fbebcbf5fb729'),
  ('a25a37606d11e7d3'),
  ('dc52442924f6585a'),
  ('311e23b0b3bc05cf'),
  ('3eaceb9d85feeed3'),
  ('7f5b64d8f26b0b06'),
  ('0034a0a26ecc55b7'),
  ('27773ba2b0570249'),
  ('4f96db6163745cd5'),
  ('c47218909152596e'),
  ('985feaf1b15771f0');

ALTER TABLE accounts ADD COLUMN internal_test boolean NOT NULL DEFAULT false;
CREATE TABLE founding_discoveries (
  account_id text PRIMARY KEY REFERENCES accounts(id),
  discovered_at safe_uint NOT NULL
);

ALTER TABLE challenge_records ADD COLUMN appraisal safe_uint;
-- Existing completed Daily Storm links can use the same archive gate.
INSERT INTO challenge_records (code, account_id, created_at, preview, committed_result)
SELECT share_code, account_id, finished_at,
  jsonb_build_object('kind', 'ghost', 'archivedDay', day),
  jsonb_build_object('score', score, 'replayId', id)
FROM daily_storm_attempts
WHERE finished_at IS NOT NULL AND score IS NOT NULL AND share_code IS NOT NULL
ON CONFLICT (code) DO NOTHING;

CREATE TABLE dare_choices (
  code text REFERENCES challenge_records(code),
  recipient_hash text NOT NULL,
  choice text NOT NULL CHECK (choice IN ('harvest','hold')),
  created_at safe_uint NOT NULL,
  PRIMARY KEY (code, recipient_hash)
);
CREATE TRIGGER dare_choices_append_only BEFORE UPDATE OR DELETE ON dare_choices
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_change();

CREATE TABLE dare_tallies (
  code text PRIMARY KEY REFERENCES challenge_records(code),
  held_count safe_uint NOT NULL DEFAULT 0,
  cashed_count safe_uint NOT NULL DEFAULT 0,
  survived_count safe_uint NOT NULL DEFAULT 0 CHECK (survived_count <= held_count)
);
