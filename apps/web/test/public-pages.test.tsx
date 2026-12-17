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

it('shows a missing page for an invalid invite link', () => {
  render(<App path="/invite/bad.code" />);
  expect(screen.getByRole('heading', { name: 'Page not found' })).toBeTruthy();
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
  expect(main.querySelector('a[href="/delete-account"]')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Delete account' }).getAttribute('href')).toBe('/delete-account');
  expect(screen.getByRole('contentinfo').querySelector('a[href="mailto:moderation@bloomshock.the9grounds.com"]')).toBeTruthy();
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

  expect(screen.getByText('Settings → Account Deletion')).toBeTruthy();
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
