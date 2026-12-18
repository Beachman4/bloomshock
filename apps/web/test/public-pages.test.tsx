// @vitest-environment jsdom
import { json } from './setup';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { App } from '../src/app';
import { dailyLink } from '../src/links';

const inviteCode = '090e1d87-a39a-4c70-ac26-1b44e239242a';

it('opens an invite with the code, attributed app link, and Daily Storm practice', () => {
  vi.stubEnv('VITE_ONELINK_URL', 'https://example.onelink.me/template');
  render(<App path={'/invite/' + inviteCode} />);

  expect(screen.getByRole('heading', { name: /invited to bloomshock/i })).toBeTruthy();
  expect(screen.getByText(inviteCode)).toBeTruthy();
  const appLink = screen.getByRole('link', { name: 'Open Bloomshock' }) as HTMLAnchorElement;
  const url = new URL(appLink.href);
  expect(url.host).toBe('example.onelink.me');
  expect(url.searchParams.get('pid')).toBe('bloomshock_web');
  expect(url.searchParams.get('deep_link_value')).toBe('invite');
  expect(url.searchParams.get('deep_link_sub1')).toBe(inviteCode);
  expect(url.searchParams.get('af_dp')).toBe('bloomshock://invite/' + inviteCode);
  expect(screen.getByRole('link', { name: 'Play Daily Storm' }).getAttribute('href')).toBe(dailyLink());
  const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', send);
  appLink.addEventListener('click', event => event.preventDefault());
  fireEvent.click(appLink);
  expect(send).toHaveBeenCalledWith('/v1/telemetry/web', expect.objectContaining({ keepalive: true }));
  expect(JSON.parse(send.mock.calls[0]![1].body)).toMatchObject({
    event: 'install_from_share', artifact_type: 'invite', share_code: inviteCode,
  });
});

it('preserves the invite through the install fallback', () => {
  vi.stubEnv('VITE_ONELINK_URL', '');
  const { unmount } = render(<App path={'/invite/' + inviteCode} />);
  const fallback = screen.getByRole('link', { name: 'Open Bloomshock' }).getAttribute('href');
  expect(fallback).toBe('/get?invite=' + inviteCode);
  unmount();
  const currentUrl = location.href;
  history.replaceState(null, '', fallback);
  try {
    render(<App />);
    expect(screen.getByRole('link', { name: 'Open my invite' }).getAttribute('href'))
      .toBe('bloomshock://invite/' + inviteCode);
  } finally {
    history.replaceState(null, '', currentUrl);
  }
});

it('accepts uppercase invite UUIDs with the same format as mobile', () => {
  render(<App path={'/invite/' + inviteCode.toUpperCase()} />);
  expect(screen.getByRole('heading', { name: /invited to bloomshock/i })).toBeTruthy();
});

it.each(['bad.code', 'not-a-uuid', '090e1d87a39a4c70ac261b44e239242a', 'z' + inviteCode.slice(1), inviteCode + '/'])(
  'shows a missing page for the invalid invite link %s', code => {
    render(<App path={'/invite/' + code} />);
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
  },
);

it('links to configured stores and preserves the Google Play campaign referrer', () => {
  const playStore = 'https://play.google.com/store/apps/details?id=com.example.game&referrer=utm_source%3Dweb%26utm_campaign%3Dearly_access';
  const appStore = 'https://apps.apple.com/us/app/example/id123456789';
  vi.stubEnv('VITE_PLAY_STORE_URL', playStore);
  vi.stubEnv('VITE_APP_STORE_URL', appStore);
  vi.stubEnv('VITE_ONELINK_URL', 'https://example.onelink.me/template');
  render(<App path="/get" />);

  expect(screen.getByText('Download Bloomshock on Google Play or the App Store.')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Get it on Google Play' }).getAttribute('href')).toBe(playStore);
  expect(screen.getByRole('link', { name: 'Download on the App Store' }).getAttribute('href')).toBe(appStore);
  expect(screen.getByRole('link', { name: 'Play Daily Storm' }).getAttribute('href')).toBe(dailyLink());
});

it('offers a configured OneLink from /get when direct store links are unavailable', () => {
  vi.stubEnv('VITE_PLAY_STORE_URL', '');
  vi.stubEnv('VITE_APP_STORE_URL', '');
  vi.stubEnv('VITE_ONELINK_URL', 'https://example.onelink.me/template?c=early_access');
  render(<App path="/get" />);

  const link = screen.getByRole('link', { name: 'Find my app store' }) as HTMLAnchorElement;
  const url = new URL(link.href);
  expect(url.origin + url.pathname).toBe('https://example.onelink.me/template');
  expect(url.searchParams.get('c')).toBe('early_access');
  expect(url.searchParams.get('pid')).toBe('bloomshock_web');
});

it('keeps browser practice available when store destinations are unset or invalid', () => {
  vi.stubEnv('VITE_PLAY_STORE_URL', '');
  vi.stubEnv('VITE_APP_STORE_URL', 'http://example.com/store');
  vi.stubEnv('VITE_ONELINK_URL', 'javascript:alert(1)');
  render(<App path="/get" />);

  expect(screen.getByRole('heading', { name: 'Get Bloomshock' })).toBeTruthy();
  expect(screen.getByText('Play the Daily Storm in your browser while Bloomshock gets ready for the app stores.')).toBeTruthy();
  expect(screen.getByRole('main').querySelector('a[href^="http"]')).toBeNull();
  expect(screen.getByRole('link', { name: 'Play Daily Storm' }).getAttribute('href')).toBe(dailyLink());
});

it('describes Android install referrer attribution in the privacy policy', () => {
  render(<App path="/privacy" />);
  const main = screen.getByRole('main');
  expect(main.textContent).toContain('Google Play Install Referrer');
  expect(main.textContent).toContain('campaign label and source');
  expect(main.textContent).toContain('Turn off Share install campaign under Display and privacy');
  expect(main.textContent).toContain('Google Play Integrity');
  expect(main.textContent).toContain('IP address or country information derived from it');
  expect(main.textContent).toContain('Personal data is purged within 30 days');
  expect(main.textContent).toContain('PostHog, Inc.');
  expect(main.textContent).toContain('not directed to children under 13');
  expect(main.textContent).not.toContain('AppsFlyer');
});

it.each([
  ['/privacy', 'Privacy Policy'],
  ['/terms', 'Terms of Service'],
])('publishes the mobile policy at %s and links to account deletion', (path, title) => {
  render(<App path={path} />);
  expect(screen.getByRole('heading', { name: title })).toBeTruthy();
  expect(screen.queryByText('Draft awaiting legal review')).toBeNull();
  const main = screen.getByRole('main');
  for (const subject of ['guest account', 'RevenueCat', 'App Store', 'Google Play', 'AdMob', 'UMP', 'ATT', 'push']) {
    expect(main.textContent).toContain(subject);
  }
  expect(main.textContent).toContain(path === '/privacy' ? 'Analytics' : 'analytics');
  expect(main.textContent).toContain('Gardener Profile (top-left) → Settings → Account and legal → Delete account');
  expect(main.querySelector('a[href="/delete-account"]')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Delete account' }).getAttribute('href')).toBe('/delete-account');
  expect(screen.getByRole('contentinfo').querySelector('a[href="mailto:support@the9grounds.com"]')).toBeTruthy();
});

it.each([
  { field: 'Account ID', payload: { accountId: 'account-123' }, reason: '' },
  { field: 'Player handle', payload: { handle: 'Aster' }, reason: 'Switched devices' },
])('accepts a deletion request using $field and displays the server receipt', async ({ field, payload, reason }) => {
  const receivedAtMs = Date.UTC(2026, 11, 17, 12);
  const fetch = vi.fn(async (_path: string, _options: RequestInit) => json(202, {
    requestId: 'request-123', status: 'received', receivedAtMs, retentionWindowDays: 30,
  }));
  vi.stubGlobal('fetch', fetch);
  render(<App path="/delete-account" />);

  expect(screen.getByText('Gardener Profile (top-left) → Settings → Account and legal → Delete account')).toBeTruthy();
  expect(screen.getByRole('main').textContent).toContain('Personal data is purged within 30 days.');
  expect(screen.getByRole('main').textContent).toContain('de-identified records for purchase audits');
  fireEvent.change(screen.getByLabelText(/contact email/i), { target: { value: 'player@example.com' } });
  fireEvent.change(screen.getByLabelText(field), { target: { value: ' ' + Object.values(payload)[0] + ' ' } });
  if (reason) fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: reason } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit deletion request' }));

  expect(await screen.findByRole('heading', { name: 'Request received' })).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(1);
  const [path, options] = fetch.mock.calls[0]!;
  expect(path).toBe('/v1/public/account-deletion-request');
  expect(options).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
  expect(JSON.parse(String(options.body))).toEqual({ email: 'player@example.com', ...payload, ...(reason ? { reason } : {}) });
  const confirmation = screen.getByRole('status');
  expect(confirmation.textContent).toContain('request-123');
  expect(screen.getByText('received', { exact: true })).toBeTruthy();
  expect(confirmation.querySelector('time')?.dateTime).toBe(new Date(receivedAtMs).toISOString());
  expect(confirmation.textContent).toContain('30 days');
});

it('explains which account information is missing before sending a request', () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<App path="/delete-account" />);
  fireEvent.change(screen.getByLabelText(/contact email/i), { target: { value: 'player@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit deletion request' }));

  expect(screen.getByRole('alert').textContent).toContain('Enter an account ID or a player handle');
  expect(document.activeElement).toBe(screen.getByLabelText('Account ID'));
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  [429, { error: 'RATE_LIMITED' }, 'Too many requests'],
  [400, { error: 'INVALID_REQUEST' }, 'Check the email address'],
  [503, {}, 'couldn’t tell if your request went through'],
  [202, { requestId: 'incomplete' }, 'couldn’t tell if your request went through'],
])('shows a retryable error for a %s deletion response', async (status, body, message) => {
  vi.stubGlobal('fetch', vi.fn(async () => json(status, body)));
  render(<App path="/delete-account" />);
  fireEvent.change(screen.getByLabelText(/contact email/i), { target: { value: 'player@example.com' } });
  fireEvent.change(screen.getByLabelText('Player handle'), { target: { value: 'Aster' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit deletion request' }));

  expect((await screen.findByRole('alert')).textContent).toContain(message);
  expect((screen.getByRole('button', { name: 'Submit deletion request' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByLabelText('Player handle') as HTMLInputElement).value).toBe('Aster');
});
