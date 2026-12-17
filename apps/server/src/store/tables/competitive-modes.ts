import { table } from './definition.js';

interface AttemptSlot {
  account_id: string;
  day: number;
  attempt_number: number;
  season_id: string;
}

export interface ChampionshipAttemptRow extends AttemptSlot {
  score: number;
}

export interface ChampionshipSeasonRow {
  season_id: string;
  account_id: string;
  score: number;
  final_rank: number | null;
}

export interface GuildCupAttemptRow extends AttemptSlot {
  guild_id: string;
  points: number;
}

export interface GuildCupSeasonRow {
  season_id: string;
  guild_id: string;
  total: number;
  final_rank: number | null;
  final_member_count: number | null;
}

export interface GuildCupMemberRow {
  season_id: string;
  guild_id: string;
  account_id: string;
  points: number;
}

export interface GuildCupMilestoneRow {
  season_id: string;
  guild_id: string;
  target: number;
  reached_at: number;
}

const season = { type: 's', reference: ['seasons', 'id'] } as const;
const account = { type: 's', reference: ['accounts', 'id'] } as const;
const guild = { type: 's', reference: ['guilds', 'id'] } as const;
const slot = {
  account_id: account, day: { type: 'n' }, attempt_number: { type: 'i' }, season_id: season,
} as const;
const slotKey = ['account_id', 'day', 'attempt_number'] as const;
const guildSeason = { season_id: season, guild_id: guild } as const;

export const competitiveModeTables = {
  championship_attempts: table<ChampionshipAttemptRow>()({
    key: slotKey, columns: { ...slot, score: { type: 'f' } },
  }),
  championship_seasons: table<ChampionshipSeasonRow>()({
    key: ['season_id', 'account_id'],
    columns: { season_id: season, account_id: account, score: { type: 'f' }, final_rank: { type: 'n', nullable: true } },
  }),
  guild_cup_attempts: table<GuildCupAttemptRow>()({
    key: slotKey, columns: { ...slot, guild_id: guild, points: { type: 'n' } },
  }),
  guild_cup_seasons: table<GuildCupSeasonRow>()({
    key: ['season_id', 'guild_id'], columns: { ...guildSeason, total: { type: 'n' },
      final_rank: { type: 'n', nullable: true }, final_member_count: { type: 'n', nullable: true } },
  }),
  guild_cup_members: table<GuildCupMemberRow>()({
    key: ['season_id', 'guild_id', 'account_id'],
    columns: { ...guildSeason, account_id: account, points: { type: 'n' } },
  }),
  guild_cup_milestones: table<GuildCupMilestoneRow>()({
    key: ['season_id', 'guild_id', 'target'],
    columns: { ...guildSeason, target: { type: 'n' }, reached_at: { type: 'n' } },
  }),
};
