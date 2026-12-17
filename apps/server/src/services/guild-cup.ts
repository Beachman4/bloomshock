import { AUCTION, floorStable, utcDay } from '@bloomshock/engine';
import { assertAccountActive, requireHandle } from '../auth.js';
import { HttpError } from '../errors.js';
import { provisional } from '../game-config.js';
import { withIdempotency } from '../idempotency.js';
import type { AppDeps } from '../runtime.js';
import type { GuildsRow, Reader, SeasonsRow } from '../store/index.js';
import {
  assertAttemptSlot, competitiveJson, competitiveResult, cupLoadout, dailyWindow, nextForecast, seasonView,
} from './competitive-modes.js';
import type { CompetitiveRequest } from './competitive-modes.js';
import { publicHandle } from './moderation.js';
import { requireSeason } from './seasons.js';
import { lockAccounts } from './wallet.js';

const settings = provisional.guildCup;

async function seasonMembers(tx: Reader, guildIds: readonly string[], season: SeasonsRow, now: number) {
  const members = new Map<string, Set<string>>();
  const end = Math.min(now, season.resets_at);
  if (end <= season.starts_at || guildIds.length === 0) return members;
  const overlaps = { in: { guild_id: guildIds }, lte: { joined_at: end - 1 } };
  const current = await tx.find('guild_members', { left_at: null }, overlaps);
  const departed = await tx.find('guild_members', {}, { ...overlaps, gt: { left_at: season.starts_at } });
  for (const member of [...current, ...departed]) {
    if (member.left_at !== null && member.left_at <= member.joined_at) continue;
    const accounts = members.get(member.guild_id);
    if (accounts) accounts.add(member.account_id);
    else members.set(member.guild_id, new Set([member.account_id]));
  }
  return members;
}

function normalizedGuild(total: number, members: Set<string> | undefined) {
  const memberCount = Math.max(AUCTION.guild.minPlayers, members?.size ?? 0);
  return { total, memberCount, normalizedPerMember: total / memberCount };
}

function compareNormalized(a: { total: number; memberCount: number }, b: { total: number; memberCount: number }) {
  const delta = BigInt(b.total) * BigInt(a.memberCount) - BigInt(a.total) * BigInt(b.memberCount);
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
}

async function milestones(tx: Reader, seasonId: string, guildId: string, progress: number) {
  const reached = await tx.find('guild_cup_milestones', { season_id: seasonId, guild_id: guildId });
  return settings.milestones.map(target => ({
    target, progress, reachedAtMs: reached.find(row => row.target === target)?.reached_at ?? null,
  }));
}

async function guildWindow(tx: Reader, accountId: string, season: SeasonsRow, now: number) {
  const attempts = await tx.find('guild_cup_attempts', { account_id: accountId, day: utcDay(now) });
  return dailyWindow(season, now, settings.attemptsPerUtcDay, attempts.length);
}

async function guildStatus(tx: Reader, season: SeasonsRow, guild: GuildsRow, viewerId: string, now: number) {
  const key = { season_id: season.id, guild_id: guild.id };
  const standing = await tx.get('guild_cup_seasons', key);
  const membersByGuild = await seasonMembers(tx, [guild.id], season, now);
  const normalized = normalizedGuild(standing?.total ?? 0, membersByGuild.get(guild.id));
  const contributions = [];
  const members = await tx.find('guild_cup_members', key, { orderBy: [['points', 'desc'], ['account_id', 'asc']] });
  for (const member of members) {
    const handle = await publicHandle(tx, member.account_id, viewerId);
    if (handle) contributions.push({ handle, points: member.points });
  }
  return {
    guildId: guild.id, name: guild.name, ...normalized, contributions,
    milestones: await milestones(tx, season.id, guild.id, normalized.normalizedPerMember),
  };
}

export function guildCupStatus(deps: AppDeps, accountId: string) {
  return deps.store.read(async tx => {
    const now = deps.clock.now();
    const season = await requireSeason(tx, now);
    const account = (await tx.get('accounts', accountId))!;
    const guild = account.guild_id ? await tx.get('guilds', account.guild_id) : undefined;
    const window = await guildWindow(tx, accountId, season, now);
    return {
      ...window, virtualInventory: cupLoadout.pieces,
      guild: guild ? await guildStatus(tx, season, guild, accountId, now) : null,
      next: guild && window.remainingAttempts
        ? nextForecast(deps, 'guild-cup', window.day, settings.attemptsPerUtcDay - window.remainingAttempts + 1) : null,
    };
  });
}

export function contributeGuildCup(deps: AppDeps, accountId: string, key: string, input: CompetitiveRequest) {
  return deps.store.transaction(async tx => {
    const account = (await lockAccounts(tx, [accountId])).get(accountId)!;
    assertAccountActive(account);
    const guild = account.guild_id ? await tx.get('guilds', account.guild_id, { forUpdate: true }) : undefined;
    const now = deps.clock.now();
    return withIdempotency(tx, { accountId, scope: 'guild-cup.contribute', key, body: competitiveJson(input), nowMs: now }, async () => {
      if (!guild) throw new HttpError(409, 'GUILD_REQUIRED', 'Join a guild to play the Guild Cup.');
      requireHandle(account);
      const season = await requireSeason(tx, now);
      const window = await guildWindow(tx, accountId, season, now);
      assertAttemptSlot(input, window.day, settings.attemptsPerUtcDay - window.remainingAttempts, settings.attemptsPerUtcDay);
      const result = competitiveResult(deps, 'guild-cup', window, cupLoadout, input);
      const points = floorStable(result.score / result.par * 100);
      const standing = { season_id: season.id, guild_id: guild.id };
      const member = { ...standing, account_id: accountId };
      await tx.insert('guild_cup_attempts', { ...member, day: window.day, attempt_number: input.attemptNumber, points });
      const previous = await tx.get('guild_cup_seasons', standing);
      const total = (previous?.total ?? 0) + points;
      if (previous) await tx.update('guild_cup_seasons', standing, { total });
      else await tx.insert('guild_cup_seasons', { ...standing, total });
      const contribution = await tx.get('guild_cup_members', member);
      if (contribution) await tx.update('guild_cup_members', member, { points: contribution.points + points });
      else await tx.insert('guild_cup_members', { ...member, points });
      const membersByGuild = await seasonMembers(tx, [guild.id], season, now);
      const normalized = normalizedGuild(total, membersByGuild.get(guild.id));
      for (const target of settings.milestones) {
        if (BigInt(total) >= BigInt(target) * BigInt(normalized.memberCount)) {
          await tx.insertIfAbsent('guild_cup_milestones', { ...standing, target, reached_at: now });
        }
      }
      return { status: 200, body: competitiveJson({
        ...result, guildId: guild.id, points, ...normalized,
        milestones: await milestones(tx, season.id, guild.id, normalized.normalizedPerMember),
      }) };
    });
  });
}

export async function rankedGuildCup(tx: Reader, season: SeasonsRow, now: number) {
  const standings = await tx.find('guild_cup_seasons', { season_id: season.id }, { orderBy: [['guild_id', 'asc']] });
  const guildIds = standings.map(row => row.guild_id);
  const guilds = await tx.find('guilds', {}, { in: { id: guildIds } });
  const names = new Map(guilds.map(guild => [guild.id, guild.name]));
  const membersByGuild = await seasonMembers(tx, guildIds, season, now);
  const entries = standings.map(row => ({
    guildId: row.guild_id, name: names.get(row.guild_id) ?? null,
    ...normalizedGuild(row.total, membersByGuild.get(row.guild_id)),
  }));
  // Stable sort preserves the guild ID order used by both stores for exact ties.
  entries.sort(compareNormalized);
  let rank = 0;
  return entries.map((entry, index) => {
    if (index === 0 || compareNormalized(entries[index - 1]!, entry) !== 0) rank = index + 1;
    return { ...entry, rank };
  });
}

export function guildCupLeaderboard(deps: AppDeps, viewerId: string) {
  return deps.store.read(async tx => {
    const now = deps.clock.now();
    const season = await requireSeason(tx, now);
    const ranked = await rankedGuildCup(tx, season, now);
    const account = await tx.get('accounts', viewerId);
    return { season: seasonView(season), entries: ranked.slice(0, 100),
      viewer: ranked.find(entry => entry.guildId === account?.guild_id) ?? null };
  });
}
