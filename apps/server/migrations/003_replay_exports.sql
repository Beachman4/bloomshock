CREATE TYPE replay_export_status AS ENUM ('queued', 'ready', 'failed');

CREATE TABLE replay_exports (
  id text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  replay_id text NOT NULL,
  share_code text NOT NULL UNIQUE,
  strike_log text NOT NULL,
  status replay_export_status NOT NULL DEFAULT 'queued',
  created_at safe_uint NOT NULL,
  available_at safe_uint NOT NULL,
  lease_token text,
  attempts safe_uint NOT NULL DEFAULT 0,
  download_url text,
  error text,
  UNIQUE (account_id, replay_id),
  CHECK ((status = 'ready') = (download_url IS NOT NULL)),
  CHECK ((status = 'failed') = (error IS NOT NULL)),
  CHECK (lease_token IS NULL OR status = 'queued')
);
CREATE INDEX replay_exports_due_idx ON replay_exports (available_at, id) WHERE status = 'queued';

CREATE TABLE replay_export_usage (
  account_id text NOT NULL REFERENCES accounts(id),
  day safe_uint NOT NULL,
  count safe_uint NOT NULL,
  PRIMARY KEY (account_id, day)
);
