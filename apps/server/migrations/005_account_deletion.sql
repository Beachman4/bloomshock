ALTER TABLE accounts ADD COLUMN deleted_at bigint CHECK (deleted_at >= 0);

CREATE TABLE account_deletion_requests (
  id text PRIMARY KEY,
  email text NOT NULL,
  account_id text,
  handle text,
  reason text,
  received_at bigint NOT NULL CHECK (received_at >= 0),
  CHECK (nullif(btrim(account_id), '') IS NOT NULL OR nullif(btrim(handle), '') IS NOT NULL)
);

