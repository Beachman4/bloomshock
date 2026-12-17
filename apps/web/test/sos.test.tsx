// @vitest-environment jsdom
import './setup';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RAID } from '@bloomshock/engine';
import { validateAnonymousWebEvent } from '@bloomshock/telemetry';
import { App } from '../src/app';
import { json } from './setup';

const now = Date.UTC(2026, 0, 20);
const live = { page: 'live', serverNowMs: now + 10_000, expiresAtMs: now + 90_000, commitAtMs: now + 21_000 };
const events = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls.flatMap(([path, options]) =>
  String(path).endsWith('/v1/telemetry/web') && typeof options?.body === 'string' ? [JSON.parse(options.body) as unknown] : []);

const tick = (time: number) => act(() => { vi.advanceTimersByTime(time); });
const flush = async () => { await act(async () => {}); };
const started = (nonce = 'hold-proof') => json(200, { nonce, startedAtMs: now });
const tapBodies = (mock: ReturnType<typeof vi.fn>) => mock.mock.calls.flatMap(([path, options]) =>
  String(path).endsWith('/tap') ? [JSON.parse(String(options?.body))] : []);
function renderSos(token: string) {
  render(<StrictMode><App path={'/s/' + token} /></StrictMode>);
}
function hold(button: HTMLElement, key = ' ') {
  fireEvent.keyDown(button, { key });
  tick(2_000);
  fireEvent.keyUp(button, { key });
}

describe('SOS', () => {
  it.each([
    ['armed', 'Standing Guard'], ['live', 'Raid inbound'], ['saved', 'Raid delayed'],
    ['raided', 'A raid got through'], ['expired', 'This signal has faded'],
  ])('shows the %s state with a persistent demo notice', (state, heading) => {
    vi.stubGlobal('fetch', vi.fn(async () => json(200, {})));
    renderSos('demo-' + state);
    expect(screen.getByRole('heading', { name: heading })).toBeTruthy();
    expect(screen.getByText('No real raid has changed.', { exact: false })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset demo' })).toBeTruthy();
    expect(!!screen.queryByRole('timer')).toBe(state === 'live' || state === 'saved');
    if (state === 'expired') {
      expect(screen.getByRole('link', { name: 'Play Daily Storm' }).getAttribute('href')).toMatch(/^\/d\/\d+$/);
      expect(screen.getByText(/practice on yesterday’s/)).toBeTruthy();
    }
  });

  it('does not activate on 1999 ms, resets on release, and emits once at 2000 ms', () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => json(200, {}));
    vi.stubGlobal('fetch', fetch);
    renderSos('demo-armed');
    const button = screen.getByRole('button', { name: /arm standing guard/i });
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    tick(1_999);
    expect(screen.queryByText('✦ Standing Guard is armed.')).toBeNull();
    fireEvent.pointerUp(button, { pointerId: 1 });
    tick(1);
    expect(screen.queryByText('✦ Standing Guard is armed.')).toBeNull();
    expect(events(fetch)).toHaveLength(1);
    expect(tapBodies(fetch)).toEqual([]);
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    tick(1_999);
    expect(screen.queryByText('✦ Standing Guard is armed.')).toBeNull();
    tick(1);
    tick(4_000);
    expect(screen.getByText('✦ Standing Guard is armed.')).toBeTruthy();
    const emitted = events(fetch);
    expect(emitted).toHaveLength(2);
    expect(emitted.every(event => validateAnonymousWebEvent(event).ok)).toBe(true);
    expect(emitted).toEqual([
      expect.objectContaining({ event: 'sos_link_opened', anon_web_id: document.cookie.split('=')[1] }),
      expect.objectContaining({ event: 'web_reinforce_tap', properties: { verified: false } }),
    ]);
  });

  it('cancels a pointer hold when the pointer leaves or is cancelled', () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => json(200, {})));
    renderSos('demo-live');
    const button = screen.getByRole('button', { name: /reinforce the vine/i });
    for (const cancel of [fireEvent.pointerLeave, fireEvent.pointerCancel]) {
      fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
      tick(1_000);
      cancel(button, { pointerId: 1 });
      tick(2_000);
      expect(screen.getByRole('heading', { name: 'Raid inbound' })).toBeTruthy();
    }
    hold(button, 'Enter');
    expect(screen.getByRole('heading', { name: 'Raid delayed' })).toBeTruthy();
    tick((RAID.lockedMinutes + RAID.sos.minutes) * 60_000);
    expect(screen.getByRole('heading', { name: 'A raid got through' })).toBeTruthy();
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it('checks the server clock, submits a keyboard hold once, and uses server verification', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    let resolve: (value: Response) => void = () => {};
    const fetch = vi.fn((path: string, options?: RequestInit) => path.endsWith('/tap')
      ? (JSON.parse(String(options?.body)).phase === 'start'
        ? new Promise<Response>(done => { resolve = done; })
        : Promise.resolve(json(200, { ...live, page: 'saved', verified: true }))) :
      Promise.resolve(path.includes('telemetry') ? json(200, {}) : json(200, live)));
    vi.stubGlobal('fetch', fetch);
    renderSos('friend');
    await flush();
    expect(screen.getByRole('timer').textContent).toBe('00:11');
    tick(1_000);
    expect(screen.getByRole('timer').textContent).toBe('00:10');
    const button = screen.getByRole('button', { name: /reinforce the vine/i });
    fireEvent.keyDown(button, { key: ' ' });
    fireEvent.keyDown(button, { key: ' ', repeat: true });
    tick(2_500);
    expect(tapBodies(fetch)).toEqual([{ token: 'friend', phase: 'start' }]);
    expect(button.querySelector('.hold-arc')?.getAttribute('stroke-dashoffset')).toBe('1');
    await act(async () => { resolve(started()); });
    tick(1_999);
    expect(tapBodies(fetch)).toHaveLength(1);
    tick(1);
    fireEvent.keyUp(button, { key: ' ' });
    await flush();
    expect(screen.getByText('The server verified your tap.')).toBeTruthy();
    const taps = fetch.mock.calls.filter(([path]) => path.endsWith('/tap'));
    expect(taps).toEqual([['/v1/raid/sos/tap', expect.objectContaining({
      method: 'POST', credentials: 'include', body: JSON.stringify({ token: 'friend', phase: 'start' }),
    })], ['/v1/raid/sos/tap', expect.objectContaining({
      method: 'POST', credentials: 'include', body: JSON.stringify({ token: 'friend', phase: 'finish', nonce: 'hold-proof' }),
    })]]);
    expect(events(fetch)).toEqual([
      expect.objectContaining({ event: 'sos_link_opened' }),
      expect.objectContaining({ event: 'web_reinforce_tap', properties: { verified: true } }),
    ]);
  });

  it('discards a late start from a released press and uses the next press’s nonce', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    let reply: (value: Response) => void = () => {};
    const fetch = vi.fn((path: string, options?: RequestInit) => {
      if (!path.endsWith('/tap')) return Promise.resolve(json(200, path.includes('telemetry') ? {} : live));
      return JSON.parse(String(options?.body)).phase === 'start'
        ? new Promise<Response>(resolve => { reply = resolve; })
        : Promise.resolve(json(200, { ...live, verified: true }));
    });
    vi.stubGlobal('fetch', fetch);
    renderSos('friend');
    await flush();
    const button = screen.getByRole('button', { name: /reinforce the vine/i });
    fireEvent.keyDown(button, { key: 'Enter' });
    const first = reply;
    tick(1_999);
    fireEvent.keyUp(button, { key: 'Enter' });
    fireEvent.keyDown(button, { key: 'Enter' });
    await act(async () => { first(started('stale')); });
    tick(2_000);
    expect(tapBodies(fetch)).toEqual(Array(2).fill({ token: 'friend', phase: 'start' }));
    await act(async () => { reply(started('fresh')); });
    tick(2_000);
    await flush();
    expect(tapBodies(fetch).at(-1)).toEqual({ token: 'friend', phase: 'finish', nonce: 'fresh' });
  });

  it('cancels an acknowledged hold on release, token change, and unmount', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const fetch = vi.fn(async (path: string, _options?: RequestInit) =>
      path.endsWith('/tap') ? started() : json(200, path.includes('telemetry') ? {} : live));
    vi.stubGlobal('fetch', fetch);
    const page = render(<App path="/s/friend" />);
    for (const cancel of [
      (button: HTMLElement) => fireEvent.keyUp(button, { key: 'Enter' }),
      () => page.rerender(<App path="/s/neighbor" />),
      () => page.unmount(),
    ]) {
      await flush();
      const button = screen.getByRole('button', { name: /reinforce the vine/i });
      fireEvent.keyDown(button, { key: 'Enter' });
      await flush();
      tick(1_999);
      cancel(button);
      tick(1);
    }
    expect(tapBodies(fetch)).toEqual([
      { token: 'friend', phase: 'start' }, { token: 'friend', phase: 'start' }, { token: 'neighbor', phase: 'start' },
    ]);
  });

  it.each(['start', 'finish'])('switches to a labelled offline demo when %s is unreachable', async phase => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const fetch = vi.fn(async (path: string, options?: RequestInit) => {
      if (!path.endsWith('/tap')) return json(200, path.includes('telemetry') ? {} : live);
      if (JSON.parse(String(options?.body)).phase === phase) throw new TypeError('offline');
      return started();
    });
    vi.stubGlobal('fetch', fetch);
    renderSos('friend');
    await flush();
    fireEvent.keyDown(screen.getByRole('button', { name: /reinforce the vine/i }), { key: ' ' });
    await flush();
    tick(2_000);
    await flush();
    expect(screen.getByText('This is a demonstration.')).toBeTruthy();
    expect(screen.queryByText('The server verified your tap.')).toBeNull();
    expect(events(fetch)).not.toContainEqual(expect.objectContaining({ properties: { verified: true } }));
    expect(tapBodies(fetch)).toEqual(phase === 'start' ? [{ token: 'friend', phase: 'start' }] : [
      { token: 'friend', phase: 'start' }, { token: 'friend', phase: 'finish', nonce: 'hold-proof' },
    ]);
  });

  it('ignores a verification response after navigating to a different token', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    let reply: (value: Response) => void = () => {};
    const fetch = vi.fn((path: string, options?: RequestInit) => {
      if (!path.endsWith('/tap')) return Promise.resolve(json(200, path.includes('telemetry') ? {} : live));
      return JSON.parse(String(options?.body)).phase === 'start' ? Promise.resolve(started())
        : new Promise<Response>(resolve => { reply = resolve; });
    });
    vi.stubGlobal('fetch', fetch);
    const page = render(<App path="/s/friend" />);
    await flush();
    fireEvent.keyDown(screen.getByRole('button', { name: /reinforce the vine/i }), { key: ' ' });
    await flush();
    tick(2_000);
    const finish = fetch.mock.calls.at(-1);
    expect(JSON.parse(String(finish?.[1]?.body)).phase).toBe('finish');
    page.rerender(<App path="/s/neighbor" />);
    await act(async () => { reply(json(200, { ...live, page: 'saved', verified: true })); });
    expect(finish?.[1]?.signal?.aborted).toBe(true);
    expect(screen.getByRole('heading', { name: 'Raid inbound' })).toBeTruthy();
    expect(events(fetch)).not.toContainEqual(expect.objectContaining({ event: 'web_reinforce_tap' }));
  });

  it.each([
    ['SOS_RATE_LIMITED', 'start', /too many attempts/i],
    ['SOS_ALREADY_EXTENDED', 'finish', /already been extended/i],
    ['SOS_UNAVAILABLE', 'finish', /could not be verified/i],
  ])('shows a plain message for %s', async (code, phase, message) => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
      if (!path.endsWith('/tap')) return json(200, path.includes('telemetry') ? {} : live);
      return JSON.parse(String(options?.body)).phase === phase ? json(409, { error: { code } }) : started();
    }));
    renderSos('friend');
    await flush();
    fireEvent.keyDown(screen.getByRole('button', { name: /reinforce the vine/i }), { key: 'Enter' });
    await flush();
    tick(2_000);
    await flush();
    expect(screen.getByRole('alert').textContent).toMatch(message);
    expect(screen.queryByText('This is a demonstration.')).toBeNull();
  });

  it('attaches a cosmetic assist with Enter in the raided demo', () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async () => json(200, {})));
    renderSos('demo-raided');
    hold(screen.getByRole('button', { name: /send revenge assist/i }), 'Enter');
    expect(screen.getByText('✦ Revenge Assist attached.')).toBeTruthy();
  });

  it.each(['RATE_LIMITED', { code: 'RATE_LIMITED', message: 'Slow down' }])('shows the 4xx server answer for %j', async error => {
    vi.stubGlobal('fetch', vi.fn(async (path: string) => path.includes('telemetry') ? json(200, {})
      : json(429, { error })));
    renderSos('rate-limited');
    expect((await screen.findByRole('alert')).textContent).toMatch(/too many attempts/i);
    expect(screen.queryByText('This is a demonstration.')).toBeNull();
  });

  it('offers a retryable offline demo and records its tap as unverified', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async (path: string) => {
      if (path.includes('telemetry')) return json(200, {});
      throw new TypeError('offline');
    });
    vi.stubGlobal('fetch', fetch);
    renderSos('offline');
    await flush();
    expect(screen.getByText('We couldn’t reach the conservatory.')).toBeTruthy();
    expect(screen.getByText('This is a demonstration.')).toBeTruthy();
    expect(screen.queryByText(/Aster/)).toBeNull();
    hold(screen.getByRole('button', { name: /reinforce the vine/i }));
    expect(screen.getByRole('heading', { name: 'Raid delayed' })).toBeTruthy();
    expect(events(fetch).at(-1)).toEqual(expect.objectContaining({
      event: 'web_reinforce_tap', properties: { verified: false },
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await flush();
    expect(screen.getByRole('heading', { name: 'Raid inbound' })).toBeTruthy();
    expect(events(fetch).filter(event => (event as { event: string }).event === 'sos_link_opened')).toHaveLength(1);
  });

  it('shows time bought on a still-locked raid and refreshes once at the commit boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const { commitAtMs: _, ...base } = live;
    const extended = { ...base, page: 'saved', commitAtMs: live.commitAtMs };
    const get = vi.fn().mockImplementationOnce(() => json(200, extended))
      .mockImplementation(() => json(200, { ...extended, serverNowMs: extended.commitAtMs }));
    const fetch = vi.fn(async (path: string) => path.includes('telemetry') ? json(200, {}) : get());
    vi.stubGlobal('fetch', fetch);
    render(<App path="/s/friend" />);
    await flush();
    expect(screen.getByText(new RegExp(RAID.sos.minutes + ' more minutes'))).toBeTruthy();
    expect(screen.queryByText(/conservatory held/i)).toBeNull();
    expect(screen.getByRole('timer').textContent).toBe('00:11');
    tick(10_000);
    expect(screen.getByRole('timer').textContent).toBe('00:01');
    expect(get).toHaveBeenCalledTimes(1);
    tick(1_000);
    await flush();
    tick(3_000);
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('timer').textContent).toBe('00:00');
    expect(screen.getByText(/scheduled raid time has arrived/i)).toBeTruthy();
    expect(screen.queryByText(/conservatory held/i)).toBeNull();
  });

  it.each(['armed', 'saved'])('passes the token and tracks the install CTA in %s', async page => {
    vi.stubEnv('VITE_ONELINK_URL', 'https://example.onelink.me/template');
    const fetch = vi.fn(async (path: string) => path.includes('telemetry') ? json(200, {})
      : json(200, { page, serverNowMs: now, expiresAtMs: now + 90_000 }));
    vi.stubGlobal('fetch', fetch);
    renderSos('friend');
    const install = await screen.findByRole('link', { name: /get bloomshock/i });
    const destination = new URL(install.getAttribute('href')!);
    expect(destination.searchParams.get('deep_link_value')).toBe('sos');
    expect(destination.searchParams.get('deep_link_sub1')).toBe('friend');
    expect(destination.searchParams.has('af_sub1')).toBe(false);
    if (page === 'armed') {
      const guard = screen.getByRole('button', { name: /arm standing guard/i });
      expect(guard.compareDocumentPosition(install) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(install.classList.contains('secondary')).toBe(true);
      expect(screen.getByText(/push notification in the app/i)).toBeTruthy();
    } else {
      expect(screen.getByText(/conservatory held/i)).toBeTruthy();
      expect(screen.queryByRole('timer')).toBeNull();
    }
    install.addEventListener('click', event => event.preventDefault());
    fireEvent.click(install);
    expect(validateAnonymousWebEvent(events(fetch).at(-1))).toEqual({
      ok: true, value: expect.objectContaining({ event: 'install_from_share', artifact_type: 'sos', share_code: 'friend' }),
    });
  });

  it('tracks a demo install click without forwarding its token and resets the demo on demand', () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_ONELINK_URL', 'https://example.onelink.me/template');
    const fetch = vi.fn(async () => json(200, {}));
    vi.stubGlobal('fetch', fetch);
    renderSos('demo-armed');
    const install = screen.getByRole('link', { name: /get bloomshock/i });
    const destination = new URL(install.getAttribute('href')!);
    expect(destination.searchParams.get('deep_link_value')).toBe('sos');
    expect(destination.searchParams.has('deep_link_sub1')).toBe(false);
    install.addEventListener('click', event => event.preventDefault());
    fireEvent.click(install);
    expect(events(fetch).at(-1)).toEqual(expect.objectContaining({
      event: 'install_from_share', artifact_type: 'sos', share_code: 'demo-armed',
    }));
    hold(screen.getByRole('button', { name: /arm standing guard/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset demo' }));
    expect(screen.getByRole('button', { name: /arm standing guard/i })).toBeTruthy();
  });

  it('describes install clicks for each artifact in the privacy copy', () => {
    render(<App path="/privacy" />);
    expect(screen.getByText(/recognize a returning browser/)).toBeTruthy();
    expect(screen.getByText(/install-link clicks on SOS, replay and Daily Storm pages/)).toBeTruthy();
    expect(screen.getByText(/Demo SOS tokens are omitted/)).toBeTruthy();
  });
});
