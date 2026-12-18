-- Opaque OAuth identity links (Google & Apple) for cross-device account restore. Zero PII stored.

CREATE TABLE oauth_identities (
  provider text NOT NULL CHECK (provider IN ('google', 'apple')),
  provider_sub text NOT NULL CHECK (btrim(provider_sub) <> ''),
  account_id text NOT NULL REFERENCES accounts (id),
  linked_at safe_uint NOT NULL,
  PRIMARY KEY (provider, provider_sub),
  UNIQUE (account_id, provider)
);
CREATE INDEX oauth_identities_account ON oauth_identities (account_id);
