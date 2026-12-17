CREATE TABLE championship_attempts (
  account_id text NOT NULL REFERENCES accounts(id),
  day safe_uint NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number BETWEEN 1 AND 12),
  season_id text NOT NULL REFERENCES seasons(id),
  score double precision NOT NULL CHECK (score >= 0 AND score < 'Infinity'::double precision),
  PRIMARY KEY (account_id, day, attempt_number)
);
CREATE INDEX championship_account_season_day ON championship_attempts (account_id, season_id, day);

CREATE TABLE championship_seasons (
  season_id text NOT NULL REFERENCES seasons(id),
  account_id text NOT NULL REFERENCES accounts(id),
  score double precision NOT NULL CHECK (score >= 0 AND score < 'Infinity'::double precision),
  PRIMARY KEY (season_id, account_id)
);
CREATE INDEX championship_season_rank ON championship_seasons (season_id, score DESC, account_id COLLATE "C");

CREATE TABLE guild_cup_attempts (
  account_id text NOT NULL REFERENCES accounts(id),
  day safe_uint NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number BETWEEN 1 AND 3),
  season_id text NOT NULL REFERENCES seasons(id),
  guild_id text NOT NULL REFERENCES guilds(id),
  points safe_uint NOT NULL,
  PRIMARY KEY (account_id, day, attempt_number)
);

CREATE TABLE guild_cup_seasons (
  season_id text NOT NULL REFERENCES seasons(id),
  guild_id text NOT NULL REFERENCES guilds(id),
  total safe_uint NOT NULL,
  PRIMARY KEY (season_id, guild_id)
);

CREATE TABLE guild_cup_members (
  season_id text NOT NULL REFERENCES seasons(id),
  guild_id text NOT NULL REFERENCES guilds(id),
  account_id text NOT NULL REFERENCES accounts(id),
  points safe_uint NOT NULL,
  PRIMARY KEY (season_id, guild_id, account_id)
);

CREATE TABLE guild_cup_milestones (
  season_id text NOT NULL REFERENCES seasons(id),
  guild_id text NOT NULL REFERENCES guilds(id),
  target safe_uint NOT NULL,
  reached_at safe_uint NOT NULL,
  PRIMARY KEY (season_id, guild_id, target)
);

CREATE INDEX guild_cup_membership_start ON guild_members (guild_id, joined_at) WHERE left_at IS NULL;
CREATE INDEX guild_cup_membership_end ON guild_members (guild_id, left_at) WHERE left_at IS NOT NULL;
