import { utcDay } from '@bloomshock/engine';

export const today = () => utcDay(Date.now());
export const dailyLink = () => '/d/' + today();
export function inviteAppLink(code: string) {
  return 'bloomshock://invite/' + encodeURIComponent(code);
}

export function installLink(artifact?: 'replay' | 'daily_storm' | 'sos' | 'invite' | 'dare', code?: string) {
  const fallback = artifact === 'dare' ? 'https://bloomshock.the9grounds.com/get'
    : artifact === 'invite' && code ? '/get?invite=' + encodeURIComponent(code) : '/get';
  try {
    const url = new URL(import.meta.env.VITE_ONELINK_URL ?? '');
    if (url.protocol !== 'https:') return fallback;
    url.searchParams.set('pid', 'bloomshock_web');
    if (artifact) url.searchParams.set('deep_link_value', artifact === 'daily_storm' ? 'daily_storm_ranked' : artifact);
    if (code) {
      url.searchParams.set('deep_link_sub1', code);
      if (artifact === 'replay') url.searchParams.set('af_sub1', code);
      if (artifact === 'invite') url.searchParams.set('af_dp', inviteAppLink(code));
    }
    return url.href;
  } catch {
    return fallback;
  }
}
