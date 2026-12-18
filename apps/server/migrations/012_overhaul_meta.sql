CREATE TABLE account_claims (
  account_id text NOT NULL REFERENCES accounts (id),
  claim_key text NOT NULL CHECK (btrim(claim_key) <> ''),
  claimed_at safe_uint NOT NULL,
  tx_id text,
  reward_payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(reward_payload) = 'object'),
  PRIMARY KEY (account_id, claim_key)
);

CREATE INDEX account_claims_account_claimed ON account_claims (account_id, claimed_at DESC);
