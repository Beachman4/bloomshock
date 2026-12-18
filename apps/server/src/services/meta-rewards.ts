import { SKU_REGISTRY, utcDay, type Rarity } from '@bloomshock/engine';
import { assertAccountActive } from '../auth.js';
import { deferEvent } from '../deferred-events.js';
import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';
import type { Json, Reader, Transaction } from '../store/index.js';
import { currentSeason } from './seasons.js';
import { HERBARIUM_GOALS, herbariumGoals, herbariumView } from './genetics.js';
import { countContractHarvest, progressAccountIds } from './progress.js';
import { deferPostHog } from './posthog.js';
import { applyPostings, lockEconomyAccounts, suncoinGrant, walletAccount, type WalletPosting } from './wallet.js';

export interface MetaRewardGrant {
  readonly label: string;
  readonly suncoins?: number;
  readonly promoDewdrops?: number;
  readonly hatchTickets?: number;
  readonly fertilizers?: number;
  readonly seed?: { readonly speciesId: string; readonly rarity: Rarity };
  readonly contractCredit?: number;
}

export const WELCOME_CALENDAR: readonly (MetaRewardGrant & { readonly day: number })[] = [
  { day: 1, label: 'Free Hatch Ticket', hatchTickets: 1 },
  { day: 2, label: 'Rare Seed + Speed-Grow', seed: { speciesId: 'sp_rare_01', rarity: 'rare' }, fertilizers: 1 },
  { day: 3, label: '100 Dewdrops', promoDewdrops: 100 },
  { day: 4, label: 'Epic Seed', seed: { speciesId: 'sp_epic_01', rarity: 'epic' } },
  { day: 5, label: '2× Hatch Tickets', hatchTickets: 2 },
  { day: 6, label: '2× Speed-Grow', fertilizers: 2 },
  { day: 7, label: 'Mythic Seed + 3× Tickets', seed: { speciesId: 'sp_mythic_01', rarity: 'mythic' }, hatchTickets: 3 },
] as const;

export const ALMANAC_MILESTONES: readonly (MetaRewardGrant & { readonly milestone: 5 | 15 | 25 | 40 })[] = [
  { milestone: 5, label: '50 Dewdrops', promoDewdrops: 50 },
  { milestone: 15, label: '1× Hatch Ticket + 100 Dewdrops', hatchTickets: 1, promoDewdrops: 100 },
  { milestone: 25, label: '2× Hatch Tickets + 150 Dewdrops', hatchTickets: 2, promoDewdrops: 150 },
  { milestone: 40, label: '5× Hatch Tickets + 300 Dewdrops', hatchTickets: 5, promoDewdrops: 300 },
] as const;

export const GAUNTLET_DAILY_CHEST: MetaRewardGrant = {
  label: '150 ☀ + Speed-Grow + Contract +1',
  suncoins: 150,
  fertilizers: 1,
  contractCredit: 1,
};

export function dailyGiftForDay(day: number): MetaRewardGrant {
  return day % 2 === 0
    ? { label: 'Free Rare Conservatory Seed', seed: { speciesId: 'sp_rare_01', rarity: 'rare' } }
    : { label: '10 Free Dewdrops', promoDewdrops: 10 };
}

export function seasonTierReward(track: 'free' | 'premium', tier: number): MetaRewardGrant {
  if (track === 'free') {
    if (tier === 30) return { label: '2× Hatch Tickets + Epic Seed', hatchTickets: 2, seed: { speciesId: 'sp_epic_01', rarity: 'epic' } };
    if (tier % 10 === 0) return { label: '1× Hatch Ticket + 50 Dewdrops', hatchTickets: 1, promoDewdrops: 50 };
    if (tier % 5 === 0) return { label: 'Rare Seed + Speed-Grow', seed: { speciesId: 'sp_rare_01', rarity: 'rare' }, fertilizers: 1 };
    if (tier % 3 === 0) return { label: '35 Dewdrops', promoDewdrops: 35 };
    if (tier % 2 === 0) return { label: '1× Speed-Grow Fertilizer', fertilizers: 1 };
    return { label: `${200 + tier * 10} Suncoins`, suncoins: 200 + tier * 10 };
  }
  if (tier === 30) return { label: 'Mythic Seed + 3× Tickets', seed: { speciesId: 'sp_mythic_01', rarity: 'mythic' }, hatchTickets: 3 };
  if (tier === 15) return { label: 'Epic Seed + 2× Tickets', seed: { speciesId: 'sp_epic_01', rarity: 'epic' }, hatchTickets: 2 };
  if (tier % 5 === 0) return { label: '2× Hatch Tickets + 100 Dewdrops', hatchTickets: 2, promoDewdrops: 100 };
  if (tier % 3 === 0) return { label: '80 Dewdrops', promoDewdrops: 80 };
  if (tier % 2 === 0) return { label: '2× Speed-Grow Fertilizer', fertilizers: 2 };
  return { label: `${450 + tier * 15} Suncoins`, suncoins: 450 + tier * 15 };
}

export function seasonPassTracks() {
  const tiers = SKU_REGISTRY.bs_season_1499.entitlements.trackTiers;
  return Array.from({ length: tiers }, (_, i) => {
    const tier = i + 1;
    return { tier, free: seasonTierReward('free', tier), premium: seasonTierReward('premium', tier) };
  });
}

async function freeTrackTierFor(reader: Reader, accountId: string, now: number) {
  const season = await currentSeason(reader, now);
  if (!season) return { season: null, tier: 0 };
  const pass = SKU_REGISTRY.bs_season_1499;
  const rows = await reader.find('daily_contracts', { account_id: accountId }, {
    gt: { completed_at: season.starts_at - 1 }, lte: { completed_at: now }, limit: pass.entitlements.trackTiers,
  });
  return { season, tier: rows.length };
}

async function grantReward(
  tx: Transaction,
  deps: AppDeps,
  accountId: string,
  source: string,
  reason: string,
  reward: MetaRewardGrant,
  now: number,
): Promise<{ txId: string | null; payload: Json }> {
  const postings: WalletPosting[] = [];
  if (reward.suncoins && reward.suncoins > 0) {
    postings.push(...suncoinGrant(accountId, 'issuance:' + source, reward.suncoins));
  }
  if (reward.promoDewdrops && reward.promoDewdrops > 0) {
    postings.push(
      { account: 'issuance:' + source, currency: 'dewdrops', subledger: 'promo', delta: -reward.promoDewdrops },
      { account: walletAccount(accountId), currency: 'dewdrops', subledger: 'promo', delta: reward.promoDewdrops },
    );
  }
  if (reward.hatchTickets && reward.hatchTickets > 0) {
    postings.push(
      { account: 'issuance:' + source, currency: 'hatch_ticket', delta: -reward.hatchTickets },
      { account: walletAccount(accountId), currency: 'hatch_ticket', delta: reward.hatchTickets },
    );
  }
  let txId: string | null = null;
  if (postings.length > 0) {
    txId = deps.ids.next();
    await applyPostings(tx, { txId, nowMs: now, reason }, postings);
  }
  let seedId: string | null = null;
  if (reward.seed) {
    const seed = await tx.insert('seed_inventory', {
      id: deps.ids.next(), account_id: accountId, species_id: reward.seed.speciesId, rarity: reward.seed.rarity,
      kind: 'flora', source, acquired_at: now,
    });
    seedId = seed.id;
  }
  let fertilizerId: string | null = null;
  if (reward.fertilizers && reward.fertilizers > 0) {
    const item = await tx.insert('item_inventory', {
      id: deps.ids.next(), account_id: accountId, item_id: 'speed_grow_fertilizer',
      quantity: reward.fertilizers, source, acquired_at: now,
    });
    fertilizerId = item.id;
  }
  if (reward.contractCredit && reward.contractCredit > 0) {
    for (let i = 0; i < reward.contractCredit; i++) {
      await countContractHarvest(tx, deps, accountId);
    }
  }
  const payload: Json = {
    label: reward.label,
    suncoins: reward.suncoins ?? 0,
    promoDewdrops: reward.promoDewdrops ?? 0,
    hatchTickets: reward.hatchTickets ?? 0,
    fertilizers: reward.fertilizers ?? 0,
    ...(seedId ? { seedId, seedRarity: reward.seed!.rarity, speciesId: reward.seed!.speciesId } : {}),
    ...(fertilizerId ? { fertilizerId } : {}),
    ...(reward.contractCredit ? { contractCredit: reward.contractCredit } : {}),
  };
  return { txId, payload };
}

export async function getMetaRewardsStatus(deps: AppDeps, accountId: string) {
  return deps.store.read(async reader => {
    const account = await reader.get('accounts', accountId);
    if (!account) throw new HttpError(401, 'INVALID_SESSION', 'Your session expired. Restart the app to sign back in.');
    assertAccountActive(account);
    const now = deps.clock.now();
    const day = utcDay(now);
    const [claims, discoveries, { season, tier }, herbarium] = await Promise.all([
      reader.find('account_claims', { account_id: accountId }),
      reader.find('recipe_discoveries', { account_id: accountId }),
      freeTrackTierFor(reader, accountId, now),
      reader.find('herbarium_entries', { account_id: accountId }),
    ]);
    const claimed = new Set(claims.map(row => row.claim_key));
    const unlockedDays = Math.min(7, Math.max(1, account.active_days));
    const dailyGiftKey = `daily_gift:${day}`;
    const gauntletKey = `gauntlet_daily:${day}`;
    const seasonId = season?.id ?? null;
    const hasPremium = !!season && account.season_pass_id === season.id;
    return {
      utcDay: day,
      welcome: {
        unlockedDays,
        days: WELCOME_CALENDAR.map(entry => ({
          ...entry,
          unlocked: entry.day <= unlockedDays,
          claimed: claimed.has(`welcome_day:${entry.day}`),
        })),
      },
      dailyGift: {
        day,
        reward: dailyGiftForDay(day),
        claimed: claimed.has(dailyGiftKey),
      },
      gauntletDaily: {
        day,
        reward: GAUNTLET_DAILY_CHEST,
        claimed: claimed.has(gauntletKey),
      },
      almanacMilestones: {
        discoveredCount: discoveries.length,
        milestones: ALMANAC_MILESTONES.map(entry => ({
          ...entry,
          unlocked: discoveries.length >= entry.milestone,
          claimed: claimed.has(`almanac_milestone:${entry.milestone}`),
        })),
      },
      herbarium: {
        recorded: herbarium.length,
        goals: herbariumGoals(herbarium, claimed),
      },
      seasonPass: {
        seasonId,
        seasonEndMs: season?.resets_at ?? null,
        earnedTier: tier,
        hasPremium,
        tracks: seasonPassTracks().map(row => ({
          tier: row.tier,
          free: { ...row.free, unlocked: tier >= row.tier, claimed: !!seasonId && claimed.has(`season:${seasonId}:free:${row.tier}`) },
          premium: { ...row.premium, unlocked: hasPremium && tier >= row.tier, claimed: !!seasonId && claimed.has(`season:${seasonId}:premium:${row.tier}`) },
        })),
      },
    };
  });
}

async function claimOnce(
  deps: AppDeps,
  accountId: string,
  claimKey: string,
  source: string,
  reason: string,
  evaluate: (tx: Transaction, now: number) => Promise<MetaRewardGrant>,
) {
  const now = deps.clock.now();
  return deps.store.transaction(async tx => {
    const lockIds = await progressAccountIds(tx, accountId);
    const { accounts } = await lockEconomyAccounts(tx, lockIds);
    const account = accounts.get(accountId)!;
    assertAccountActive(account);
    const prior = await tx.get('account_claims', { account_id: accountId, claim_key: claimKey });
    if (prior) {
      return { claimKey, alreadyClaimed: true, claimedAtMs: prior.claimed_at, reward: prior.reward_payload };
    }
    const reward = await evaluate(tx, now);
    const { txId, payload } = await grantReward(tx, deps, accountId, source, reason, reward, now);
    await tx.insert('account_claims', {
      account_id: accountId, claim_key: claimKey, claimed_at: now, tx_id: txId, reward_payload: payload,
    });
    deferEvent(tx, deps.clock, { accountId, topic: 'rewards.claimed', payload: { claimKey, reward: payload } });
    deferPostHog(tx, {
      distinct_id: accountId,
      event: 'meta_reward_claimed',
      timestamp: new Date(now).toISOString(),
      properties: {
        claim_key: claimKey,
        source,
        reason,
        suncoins: reward.suncoins ?? 0,
        promo_dewdrops: reward.promoDewdrops ?? 0,
        hatch_tickets: reward.hatchTickets ?? 0,
        fertilizers: reward.fertilizers ?? 0,
      },
    });
    return { claimKey, alreadyClaimed: false, claimedAtMs: now, reward: payload };
  });
}

export function claimWelcomeDay(deps: AppDeps, accountId: string, day: number) {
  const entry = WELCOME_CALENDAR.find(item => item.day === day);
  if (!entry) throw new HttpError(422, 'INVALID_DAY', 'Choose a welcome day between 1 and 7.');
  return claimOnce(deps, accountId, `welcome_day:${day}`, 'welcome-calendar', 'reward.welcome-day', async tx => {
    const account = (await tx.get('accounts', accountId))!;
    const unlockedDays = Math.min(7, Math.max(1, account.active_days));
    if (day > unlockedDays) throw new HttpError(409, 'DAY_LOCKED', `Come back on Day ${day} to claim this gift.`);
    return entry;
  });
}

export function claimDailyGift(deps: AppDeps, accountId: string) {
  const day = utcDay(deps.clock.now());
  return claimOnce(deps, accountId, `daily_gift:${day}`, 'daily-shop-gift', 'reward.daily-gift', async () => dailyGiftForDay(day));
}

export function claimGauntletDaily(deps: AppDeps, accountId: string, score: number) {
  if (!Number.isSafeInteger(score) || score < 1) {
    throw new HttpError(422, 'INVALID_GAUNTLET_RUN', 'Finish a Gauntlet run to open today’s chest.');
  }
  const day = utcDay(deps.clock.now());
  return claimOnce(deps, accountId, `gauntlet_daily:${day}`, 'gauntlet-daily', 'reward.gauntlet-daily', async () => GAUNTLET_DAILY_CHEST);
}

export function claimAlmanacMilestone(deps: AppDeps, accountId: string, milestone: number) {
  const entry = ALMANAC_MILESTONES.find(item => item.milestone === milestone);
  if (!entry) throw new HttpError(422, 'INVALID_MILESTONE', 'Choose a valid Almanac milestone.');
  return claimOnce(deps, accountId, `almanac_milestone:${entry.milestone}`, 'almanac-milestone', 'reward.almanac-milestone', async tx => {
    const discovered = (await tx.find('recipe_discoveries', { account_id: accountId })).length;
    if (discovered < entry.milestone) {
      throw new HttpError(409, 'MILESTONE_LOCKED', `Discover ${entry.milestone} recipes to claim this chest.`);
    }
    return entry;
  });
}

export async function claimSeasonPassTier(deps: AppDeps, accountId: string, track: 'free' | 'premium', tier: number) {
  const maxTier = SKU_REGISTRY.bs_season_1499.entitlements.trackTiers;
  if (!Number.isSafeInteger(tier) || tier < 1 || tier > maxTier) {
    throw new HttpError(422, 'INVALID_TIER', `Choose a tier between 1 and ${maxTier}.`);
  }
  const now = deps.clock.now();
  const season = await deps.store.read(reader => currentSeason(reader, now));
  if (!season) throw new HttpError(409, 'NO_ACTIVE_SEASON', 'No Season Pass track is active right now.');
  return claimOnce(deps, accountId, `season:${season.id}:${track}:${tier}`, `season-pass-${track}`, 'reward.season-pass', async (tx, ts) => {
    const account = (await tx.get('accounts', accountId))!;
    const { tier: earnedTier } = await freeTrackTierFor(tx, accountId, ts);
    if (tier > earnedTier) throw new HttpError(409, 'TIER_LOCKED', `Complete more daily contracts to reach Tier ${tier}.`);
    if (track === 'premium' && account.season_pass_id !== season.id) {
      throw new HttpError(403, 'SEASON_PASS_REQUIRED', 'Unlock the Season Pass to claim premium track rewards.');
    }
    return seasonTierReward(track, tier);
  });
}

export function getHerbarium(deps: AppDeps, accountId: string) {
  return deps.store.read(async reader => {
    const account = await reader.get('accounts', accountId);
    if (!account) throw new HttpError(401, 'INVALID_SESSION', 'Your session expired. Restart the app to sign back in.');
    assertAccountActive(account);
    return herbariumView(reader, accountId);
  });
}

export function claimHerbariumGoal(deps: AppDeps, accountId: string, goalId: string) {
  const goal = HERBARIUM_GOALS.find(entry => entry.id === goalId);
  if (!goal) throw new HttpError(422, 'INVALID_HERBARIUM_GOAL', 'Choose a valid Herbarium collection goal.');
  return claimOnce(deps, accountId, `herbarium_goal:${goal.id}`, 'herbarium-goal', 'reward.herbarium-goal', async tx => {
    const entries = await tx.find('herbarium_entries', { account_id: accountId });
    const status = herbariumGoals(entries, new Set()).find(entry => entry.id === goal.id)!;
    if (!status.unlocked) {
      throw new HttpError(409, 'HERBARIUM_GOAL_LOCKED', `${goal.title}: ${status.progress}/${goal.target} recorded so far.`);
    }
    return goal.reward;
  });
}
