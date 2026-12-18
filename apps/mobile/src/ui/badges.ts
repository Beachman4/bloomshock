import { utcDay } from '@bloomshock/engine';
import { useMetaRewards } from '../game/meta-client';
import { useGarden } from '../game/native-store';
import { selectBellJar, selectGarden, selectPrompt } from '../game/store';
import { storage } from '../platform/native-storage';

export interface TabBadges {
  readonly index: boolean;
  readonly shop: boolean;
  readonly 'daily-storm': boolean;
  readonly hatchery: boolean;
  readonly social: boolean;
  readonly inboxCount: number;
}

const dailyPlayedDayKey = (account: string) => `daily.played-day.v1:${account}`;

export function markDailyStormPlayed(account: string, nowMs: number) {
  storage.set(dailyPlayedDayKey(account), String(utcDay(nowMs)));
}

export function hasPlayedDailyToday(account: string, nowMs: number): boolean {
  return storage.getString(dailyPlayedDayKey(account)) === String(utcDay(nowMs));
}

export function useTabBadges(): TabBadges {
  const state = useGarden(value => value);
  const meta = useMetaRewards();
  const garden = selectGarden(state);
  const prompt = selectPrompt(state);
  const bellJar = selectBellJar(state);
  const now = state.nowMs;
  const account = state.server?.accountId ?? state.demo.userId;

  const readyHarvest = (garden?.plants ?? []).some(
    plant => (plant.kind === 'flora' || plant.kind === 'titan') &&
      plant.state === 'GROWING' && plant.readyAtMs <= now && plant.strikes.length >= 1,
  );
  const claimableWelcome = meta.data.welcome.days.some(day => day.unlocked && !day.claimed);
  const claimableDailyGift = !meta.data.dailyGift.claimed;
  const claimableGauntlet = !meta.data.gauntletDaily.claimed;
  const claimableSeason = meta.data.seasonPass.tracks.some(row =>
    (row.free.unlocked && !row.free.claimed) || (row.premium.unlocked && !row.premium.claimed));
  const freeTickets = state.mode === 'server' ? (state.server?.profile.balances.hatchTickets ?? 0) : 0;
  const dailyPending = !hasPlayedDailyToday(account, now);
  const activeBellJar = (bellJar ?? []).some(item => item.expiresAtMs > now);

  const inboxCount = Number(claimableWelcome) + Number(claimableDailyGift) + Number(claimableSeason) + Number(Boolean(prompt));

  return {
    index: readyHarvest || Boolean(prompt),
    shop: claimableDailyGift || activeBellJar || claimableSeason,
    'daily-storm': dailyPending || claimableGauntlet,
    hatchery: freeTickets > 0,
    social: false,
    inboxCount,
  };
}
