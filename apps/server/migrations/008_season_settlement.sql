ALTER TABLE championship_seasons ADD COLUMN final_rank bigint CHECK (final_rank > 0);
ALTER TABLE guild_cup_seasons ADD COLUMN final_rank bigint CHECK (final_rank > 0);
ALTER TABLE guild_cup_seasons ADD COLUMN final_member_count bigint CHECK (final_member_count > 0);

CREATE INDEX seasons_unsettled_reset_idx ON seasons (resets_at) WHERE settled_at IS NULL;
