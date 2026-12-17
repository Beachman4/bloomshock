import { utcDay } from '@bloomshock/engine';

export const today = () => utcDay(Date.now());
export const dailyLink = () => '/d/' + today();
export function installLink(artifact?: 'replay' | 'daily_storm' | 'sos', code?: string) {
  try {
    const url = new URL(import.meta.env.VITE_ONELINK_URL ?? '');
    if (url.protocol !== 'https:') return '/get';
    url.searchParams.set('pid', 'bloomshock_web');
    if (artifact) url.searchParams.set('deep_link_value', artifact === 'daily_storm' ? 'daily_storm_ranked' : artifact);
    if (code) {
      url.searchParams.set('deep_link_sub1', code);
      if (artifact === 'replay') url.searchParams.set('af_sub1', code);
    }
    return url.href;
  } catch {
    return '/get';
  }
}
