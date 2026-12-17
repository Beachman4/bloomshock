CREATE TYPE ad_placement AS ENUM ('harvest_bonus', 'incubator_boost', 'contract_fragment', 'post_raid_shield');
CREATE TYPE ad_reward_status AS ENUM ('started', 'client_completed', 'ssv_verified', 'granted', 'compensated', 'expired');

CREATE TABLE ad_reward_attempts (
  attempt_id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES accounts(id),
  placement ad_placement NOT NULL,
  ssv_transaction_id text,
  status ad_reward_status NOT NULL DEFAULT 'started',
  reward_payload jsonb NOT NULL CHECK (jsonb_typeof(reward_payload) = 'object'),
  created_at safe_uint NOT NULL,
  granted_at safe_uint,
  client_completed_at safe_uint,
  ssv_verified_at safe_uint,
  ssv_receipt jsonb CHECK (jsonb_typeof(ssv_receipt) = 'object'),
  player_notified_at safe_uint,
  CHECK ((ssv_verified_at IS NULL) = (ssv_transaction_id IS NULL)),
  CHECK ((ssv_verified_at IS NULL) = (ssv_receipt IS NULL)),
  CHECK ((granted_at IS NOT NULL) = (status IN ('granted', 'compensated'))),
  CHECK (CASE status
    WHEN 'started' THEN client_completed_at IS NULL AND ssv_verified_at IS NULL
    WHEN 'client_completed' THEN client_completed_at IS NOT NULL
    WHEN 'ssv_verified' THEN client_completed_at IS NULL AND ssv_verified_at IS NOT NULL
    WHEN 'granted' THEN client_completed_at IS NOT NULL AND ssv_verified_at IS NOT NULL AND granted_at >= client_completed_at
    WHEN 'compensated' THEN ssv_verified_at IS NOT NULL
    ELSE true
  END),
  CHECK (client_completed_at >= created_at),
  CHECK (ssv_verified_at >= created_at),
  CHECK (granted_at >= ssv_verified_at),
  CHECK (player_notified_at IS NULL OR (status = 'compensated' AND player_notified_at >= granted_at))
);

CREATE UNIQUE INDEX ad_reward_attempts_ssv_transaction_id_idx ON ad_reward_attempts(ssv_transaction_id);
CREATE INDEX ad_reward_attempts_user_created_idx ON ad_reward_attempts(user_id, created_at);
CREATE INDEX ad_reward_attempts_sweep_started_idx ON ad_reward_attempts(status, created_at) WHERE ssv_verified_at IS NULL;
CREATE INDEX ad_reward_attempts_sweep_client_idx ON ad_reward_attempts(status, client_completed_at) WHERE ssv_verified_at IS NULL;
CREATE INDEX ad_reward_attempts_sweep_ssv_idx ON ad_reward_attempts(status, ssv_verified_at);
