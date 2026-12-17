CREATE TABLE service_locks (name text PRIMARY KEY);

ALTER TABLE replay_exports ADD COLUMN completed_at bigint CHECK (completed_at >= 0);
CREATE INDEX replay_exports_retention_idx ON replay_exports (status, completed_at);
