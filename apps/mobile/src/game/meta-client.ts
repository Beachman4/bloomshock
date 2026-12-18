import { utcDay } from '@bloomshock/engine';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, gardenStore, useGarden } from './native-store';
import { array, boolean, integer, object, text } from '../net/decode-fields';
import { record } from '../net/api';
import { storage } from '../platform/native-storage';

export interface RewardSummary {
  readonly label: string;
  readonly suncoins?: number;
  readonly promoDewdrops?: number;
  readonly hatchTickets?: number;
  readonly fertilizers?: number;
  readonly contractCredit?: number;
}

export interface WelcomeDayView extends RewardSummary {
  readonly day: number;
  readonly unlocked: boolean;
  readonly claimed: boolean;
}

export interface AlmanacMilestoneView extends RewardSummary {
  readonly milestone: 5 | 15 | 25 | 40;
  readonly unlocked: boolean;
  readonly claimed: boolean;
}

export interface SeasonTrackRewardView extends RewardSummary {
  readonly unlocked: boolean;
  readonly claimed: boolean;
}

export interface SeasonTrackRow {
  readonly tier: number;
  readonly free: SeasonTrackRewardView;
  readonly premium: SeasonTrackRewardView;
}

export interface MetaRewardsStatus {
  readonly utcDay: number;
  readonly welcome: {
    readonly unlockedDays: number;
    readonly days: readonly WelcomeDayView[];
  };
  readonly dailyGift: {
    readonly day: number;
    readonly reward: RewardSummary;
    readonly claimed: boolean;
  };
  readonly gauntletDaily: {
    readonly day: number;
    readonly reward: RewardSummary;
    readonly claimed: boolean;
  };
  readonly almanacMilestones: {
    readonly discoveredCount: number;
    readonly milestones: readonly AlmanacMilestoneView[];
  };
  readonly seasonPass: {
    readonly seasonId: string | null;
    readonly seasonEndMs: number | null;
    readonly earnedTier: number;
    readonly hasPremium: boolean;
    readonly tracks: readonly SeasonTrackRow[];
  };
}

export const BED_EXPANSION_TIERS = [
  { beds: 6, suncoins: 300, label: '3×2 Glasshouse Extension', grid: '6 Beds' },
  { beds: 9, suncoins: 800, label: '3×3 Conservatory Wing', grid: '9 Beds' },
  { beds: 12, suncoins: 1_600, label: '3×4 Grand Glasshouse', grid: '12 Beds' },
  { beds: 16, suncoins: 3_000, label: '4×4 Royal Conservatory', grid: '16 Beds' },
] as const;

const BOTANIST_TITLES = [
  'Apprentice', 'Sprout Keeper', 'Glasshouse Hand', 'Storm Reader', 'Specimist',
  'Conservator', 'Arch Botanist', 'Storm Savant', 'Master Curator', 'Grand Botanist',
] as const;

export function computeBotanistRank(input: { harvests: number; contracts: number; activeDays: number; discoveries?: number }) {
  const xp = Math.max(0, input.harvests * 25 + input.contracts * 60 + input.activeDays * 40 + (input.discoveries ?? 0) * 80);
  let rank = 1;
  let floor = 0;
  let step = 100;
  while (xp >= floor + step && rank < 50) {
    floor += step;
    rank++;
    step = 100 + (rank - 1) * 45;
  }
  const title = BOTANIST_TITLES[Math.min(BOTANIST_TITLES.length - 1, Math.floor((rank - 1) / 2))]!;
  const progress = Math.min(1, Math.max(0, (xp - floor) / step));
  return { rank, title, xp, intoTier: xp - floor, tierSpan: step, progress };
}

const HANDLE_ROOTS = [
  'Thornwarden', 'Glasskeeper', 'Starfruit', 'Nightshade', 'Mosswarden',
  'Brinewick', 'Stormbloom', 'Sunspire', 'Copperreed', 'Frostfern',
  'Velvetleaf', 'Auroravine',
] as const;

export function randomBotanicalHandle(): string {
  const root = HANDLE_ROOTS[Math.floor(Math.random() * HANDLE_ROOTS.length)]!;
  const suffix = Math.floor(10 + Math.random() * 89);
  return `${root}_${suffix}`;
}

function decodeRewardSummary(value: unknown): RewardSummary {
  const data = object(value);
  return {
    label: text(data.label),
    ...(typeof data.suncoins === 'number' ? { suncoins: data.suncoins } : {}),
    ...(typeof data.promoDewdrops === 'number' ? { promoDewdrops: data.promoDewdrops } : {}),
    ...(typeof data.hatchTickets === 'number' ? { hatchTickets: data.hatchTickets } : {}),
    ...(typeof data.fertilizers === 'number' ? { fertilizers: data.fertilizers } : {}),
    ...(typeof data.contractCredit === 'number' ? { contractCredit: data.contractCredit } : {}),
  };
}

export function decodeMetaRewards(value: unknown): MetaRewardsStatus {
  const data = object(value);
  const welcome = object(data.welcome);
  const dailyGift = object(data.dailyGift);
  const gauntletDaily = object(data.gauntletDaily);
  const almanac = object(data.almanacMilestones);
  const seasonPass = object(data.seasonPass);
  return {
    utcDay: integer(data.utcDay),
    welcome: {
      unlockedDays: integer(welcome.unlockedDays),
      days: array(welcome.days, item => {
        const row = object(item);
        return { ...decodeRewardSummary(row), day: integer(row.day), unlocked: boolean(row.unlocked), claimed: boolean(row.claimed) };
      }),
    },
    dailyGift: {
      day: integer(dailyGift.day),
      reward: decodeRewardSummary(dailyGift.reward),
      claimed: boolean(dailyGift.claimed),
    },
    gauntletDaily: {
      day: integer(gauntletDaily.day),
      reward: decodeRewardSummary(gauntletDaily.reward),
      claimed: boolean(gauntletDaily.claimed),
    },
    almanacMilestones: {
      discoveredCount: integer(almanac.discoveredCount),
      milestones: array(almanac.milestones, item => {
        const row = object(item);
        return {
          ...decodeRewardSummary(row),
          milestone: integer(row.milestone) as 5 | 15 | 25 | 40,
          unlocked: boolean(row.unlocked),
          claimed: boolean(row.claimed),
        };
      }),
    },
    seasonPass: {
      seasonId: seasonPass.seasonId == null ? null : text(seasonPass.seasonId),
      seasonEndMs: seasonPass.seasonEndMs == null ? null : integer(seasonPass.seasonEndMs),
      earnedTier: integer(seasonPass.earnedTier),
      hasPremium: boolean(seasonPass.hasPremium),
      tracks: array(seasonPass.tracks, item => {
        const row = object(item);
        const free = object(row.free);
        const premium = object(row.premium);
        return {
          tier: integer(row.tier),
          free: { ...decodeRewardSummary(free), unlocked: boolean(free.unlocked), claimed: boolean(free.claimed) },
          premium: { ...decodeRewardSummary(premium), unlocked: boolean(premium.unlocked), claimed: boolean(premium.claimed) },
        };
      }),
    },
  };
}

const localClaimKey = (account: string) => `meta.local-claims.v1:${account}`;

function readLocalClaims(account: string): Set<string> {
  try {
    const parsed = JSON.parse(storage.getString(localClaimKey(account)) ?? '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []);
  } catch { return new Set(); }
}

export function saveLocalClaim(account: string, key: string) {
  const next = readLocalClaims(account);
  next.add(key);
  storage.set(localClaimKey(account), JSON.stringify([...next]));
}

export function buildOfflineMetaRewards(account: string, nowMs: number, activeDays = 1, discoveries = 0, earnedTier = 0): MetaRewardsStatus {
  const day = utcDay(nowMs);
  const claimed = readLocalClaims(account);
  const unlockedDays = Math.min(7, Math.max(1, activeDays));
  const welcomeDays: WelcomeDayView[] = [
    { day: 1, label: 'Free Hatch Ticket', hatchTickets: 1, unlocked: 1 <= unlockedDays, claimed: claimed.has('welcome_day:1') },
    { day: 2, label: 'Rare Seed + Speed-Grow', fertilizers: 1, unlocked: 2 <= unlockedDays, claimed: claimed.has('welcome_day:2') },
    { day: 3, label: '100 Dewdrops', promoDewdrops: 100, unlocked: 3 <= unlockedDays, claimed: claimed.has('welcome_day:3') },
    { day: 4, label: 'Epic Seed', unlocked: 4 <= unlockedDays, claimed: claimed.has('welcome_day:4') },
    { day: 5, label: '2× Hatch Tickets', hatchTickets: 2, unlocked: 5 <= unlockedDays, claimed: claimed.has('welcome_day:5') },
    { day: 6, label: '2× Speed-Grow', fertilizers: 2, unlocked: 6 <= unlockedDays, claimed: claimed.has('welcome_day:6') },
    { day: 7, label: 'Mythic Seed + 3× Tickets', hatchTickets: 3, unlocked: 7 <= unlockedDays, claimed: claimed.has('welcome_day:7') },
  ];
  const dailyReward: RewardSummary = day % 2 === 0
    ? { label: 'Free Rare Conservatory Seed' }
    : { label: '10 Free Dewdrops', promoDewdrops: 10 };
  return {
    utcDay: day,
    welcome: { unlockedDays, days: welcomeDays },
    dailyGift: { day, reward: dailyReward, claimed: claimed.has(`daily_gift:${day}`) },
    gauntletDaily: {
      day,
      reward: { label: '150 ☀ + Speed-Grow + Contract +1', suncoins: 150, fertilizers: 1, contractCredit: 1 },
      claimed: claimed.has(`gauntlet_daily:${day}`),
    },
    almanacMilestones: {
      discoveredCount: discoveries,
      milestones: ([
        { milestone: 5 as const, label: '50 Dewdrops', promoDewdrops: 50 },
        { milestone: 15 as const, label: '1× Hatch Ticket + 100 Dewdrops', hatchTickets: 1, promoDewdrops: 100 },
        { milestone: 25 as const, label: '2× Hatch Tickets + 150 Dewdrops', hatchTickets: 2, promoDewdrops: 150 },
        { milestone: 40 as const, label: '5× Hatch Tickets + 300 Dewdrops', hatchTickets: 5, promoDewdrops: 300 },
      ]).map(item => ({ ...item, unlocked: discoveries >= item.milestone, claimed: claimed.has(`almanac_milestone:${item.milestone}`) })),
    },
    seasonPass: {
      seasonId: 'local-season',
      seasonEndMs: nowMs + 28 * 86_400_000,
      earnedTier,
      hasPremium: false,
      tracks: Array.from({ length: 30 }, (_, index) => {
        const tier = index + 1;
        return {
          tier,
          free: {
            label: tier % 10 === 0 ? '1× Hatch Ticket + 50 Dewdrops' : tier % 3 === 0 ? '35 Dewdrops' : `${200 + tier * 10} Suncoins`,
            unlocked: earnedTier >= tier,
            claimed: claimed.has(`season:free:${tier}`),
          },
          premium: {
            label: tier === 30 ? 'Mythic Seed + 3× Tickets' : tier % 5 === 0 ? '2× Hatch Tickets + 100 Dewdrops' : `${450 + tier * 15} Suncoins`,
            unlocked: false,
            claimed: false,
          },
        };
      }),
    },
  };
}

export const metaRewardsQueryKey = (accountId: string | undefined) => ['meta-rewards', accountId] as const;

export function useMetaRewards() {
  const mode = useGarden(state => state.mode);
  const connection = useGarden(state => state.connection);
  const accountId = useGarden(state => state.server?.accountId);
  const demoUserId = useGarden(state => state.demo.userId);
  const nowMs = useGarden(state => state.nowMs);
  const online = mode === 'server' && connection === 'online' && !!accountId;
  const query = useQuery({
    queryKey: metaRewardsQueryKey(accountId),
    enabled: online,
    staleTime: 20_000,
    queryFn: ({ signal }) => api.request('/v1/rewards/status', decodeMetaRewards, { signal }),
  });
  const fallback = buildOfflineMetaRewards(accountId ?? demoUserId, nowMs);
  return { ...query, online, data: query.data ?? fallback };
}

export function useMetaRewardActions() {
  const queryClient = useQueryClient();
  const mode = useGarden(state => state.mode);
  const connection = useGarden(state => state.connection);
  const accountId = useGarden(state => state.server?.accountId);
  const demoUserId = useGarden(state => state.demo.userId);
  const nowMs = useGarden(state => state.nowMs);
  const online = mode === 'server' && connection === 'online' && !!accountId;
  const scope = accountId ?? demoUserId;

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: metaRewardsQueryKey(accountId) });
    if (online) void gardenStore.getState().sync();
  };

  return {
    async claimWelcomeDay(day: number) {
      if (!online) { saveLocalClaim(scope, `welcome_day:${day}`); await refresh(); return { alreadyClaimed: false }; }
      const res = await api.request('/v1/rewards/welcome/claim', raw => object(raw), { method: 'POST', body: { day } });
      await refresh();
      return { alreadyClaimed: res.alreadyClaimed === true, reward: record(res.reward) };
    },
    async claimDailyGift() {
      const today = utcDay(nowMs);
      if (!online) { saveLocalClaim(scope, `daily_gift:${today}`); await refresh(); return { alreadyClaimed: false }; }
      const res = await api.request('/v1/rewards/daily-gift/claim', raw => object(raw), { method: 'POST', body: {} });
      await refresh();
      return { alreadyClaimed: res.alreadyClaimed === true, reward: record(res.reward) };
    },
    async claimGauntletDaily(seed: string, score: number) {
      const today = utcDay(nowMs);
      if (!online) { saveLocalClaim(scope, `gauntlet_daily:${today}`); await refresh(); return { alreadyClaimed: false }; }
      const res = await api.request('/v1/rewards/gauntlet-daily/claim', raw => object(raw), {
        method: 'POST', body: { seed, score: Math.max(1, Math.floor(score)) },
      });
      await refresh();
      return { alreadyClaimed: res.alreadyClaimed === true, reward: record(res.reward) };
    },
    async claimAlmanacMilestone(milestone: 5 | 15 | 25 | 40) {
      if (!online) { saveLocalClaim(scope, `almanac_milestone:${milestone}`); await refresh(); return { alreadyClaimed: false }; }
      const res = await api.request('/v1/rewards/almanac-milestone/claim', raw => object(raw), {
        method: 'POST', body: { milestone },
      });
      await refresh();
      return { alreadyClaimed: res.alreadyClaimed === true, reward: record(res.reward) };
    },
    async claimSeasonPassTier(track: 'free' | 'premium', tier: number) {
      if (!online) { saveLocalClaim(scope, `season:${track}:${tier}`); await refresh(); return { alreadyClaimed: false }; }
      const res = await api.request('/v1/rewards/season-pass/claim', raw => object(raw), {
        method: 'POST', body: { track, tier },
      });
      await refresh();
      return { alreadyClaimed: res.alreadyClaimed === true, reward: record(res.reward) };
    },
  };
}
