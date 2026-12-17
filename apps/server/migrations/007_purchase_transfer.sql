ALTER TABLE purchases ADD COLUMN transferred_at bigint CHECK (transferred_at >= 0);
ALTER TABLE entitlements ADD COLUMN transferred_at bigint CHECK (transferred_at >= 0);
