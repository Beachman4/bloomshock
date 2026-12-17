import { utcDay } from '@bloomshock/engine';

export const today = () => utcDay(Date.now());
export const dailyLink = () => '/d/' + today();
export const validInviteCode = (code: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(code);

export function inviteAppLink(code: string) {
  return 'bloomshock://invite/' + encodeURIComponent(code);
}

type InstallArtifact = 'replay' | 'daily_storm' | 'sos' | 'invite' | 'dare';

function httpsUrl(value: string | undefined) {
  try {
    const url = new URL(value ?? '');
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch {
    // An unset or invalid destination leaves the browser practice link available.
  }
}

function oneLink(artifact?: InstallArtifact, code?: string) {
  const url = httpsUrl(import.meta.env.VITE_ONELINK_URL);
  if (!url) return;
  url.searchParams.set('pid', 'bloomshock_web');
  if (artifact) url.searchParams.set('deep_link_value', artifact === 'daily_storm' ? 'daily_storm_ranked' : artifact);
  if (code) {
    url.searchParams.set('deep_link_sub1', code);
    if (artifact === 'replay') url.searchParams.set('af_sub1', code);
    if (artifact === 'invite') url.searchParams.set('af_dp', inviteAppLink(code));
  }
  return url.href;
}

export function installLink(artifact?: InstallArtifact, code?: string) {
  return oneLink(artifact, code) ?? (
    artifact === 'dare' ? 'https://bloomshock.the9grounds.com/get'
      : artifact === 'invite' && code ? '/get?invite=' + encodeURIComponent(code) : '/get'
  );
}

export function storeLinks(invite?: string) {
  const playStore = httpsUrl(import.meta.env.VITE_PLAY_STORE_URL)?.href;
  const appStore = httpsUrl(import.meta.env.VITE_APP_STORE_URL)?.href;
  return { playStore, appStore, oneLink: oneLink(invite ? 'invite' : undefined, invite) };
}
