// @vitest-environment jsdom
import { json } from './setup';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { validateAnonymousWebEvent } from '@bloomshock/telemetry';
import { App } from '../src/app';

const preview = { kind: 'hold', artId: 'red_maw', plantName: 'Red Maw', appraisal: 1234, bankSuncoins: 88,
  shatterPercent: 45, code: 'abc-12', weather: 'frost' };
const result = { code: preview.code, choice: 'harvest', outcome: 'shattered', netSuncoins: 22, choiceSuncoins: 88 };
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function setup(get: () => Response | Promise<Response>, post = () => json(200, result), code = preview.code) {
  vi.useFakeTimers();
  const fetch = vi.fn(async (_url: string, options: RequestInit) => options.method === 'POST' ? post() : get());
  vi.stubGlobal('fetch', fetch);
  render(<StrictMode><App path={'/h/' + code} /></StrictMode>);
  await act(async () => {});
  return { fetch, posts: () => fetch.mock.calls.filter(([, options]) => options.method === 'POST') };
}

it('draws the local specimen and waits for a locked choice and heartbeat before revealing the sender’s result', async () => {
  vi.stubEnv('VITE_ONELINK_URL', 'https://example.onelink.me/template');
  const { fetch, posts } = await setup(() => json(200, { ...preview, outcome: 'shattered', netSuncoins: 22 }),
    () => json(200, { ...result, heldCount: 30, cashedCount: 20 }));
  expect(fetch).toHaveBeenCalledWith('/v1/public/dare/abc-12', expect.objectContaining({ credentials: 'include' }));
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const art = document.querySelector('img')!;
  expect(art.src).toContain('red_maw');
  fireEvent.load(art);
  expect(drawImage).toHaveBeenCalledWith(art, 0, 0, 640, 640);
  expect(screen.getByText('Red Maw')).toBeTruthy();
  expect(screen.getByText('Value')).toBeTruthy();
  expect(screen.getByText('1,234 ✦')).toBeTruthy();
  expect(screen.getByText('45%')).toBeTruthy();
  expect(screen.getByRole('timer').textContent).toBe('5s');
  expect(screen.queryByText(/shattered|22 ☀|Crowd/)).toBeNull();
  await tick(1_000);
  expect(screen.getByRole('timer').textContent).toBe('4s');
  click('CASH OUT');
  expect(screen.queryByRole('button', { name: 'HOLD' })).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('You cashed out');
  expect(posts()).toHaveLength(0);
  await tick(700);
  expect(posts()).toHaveLength(1);
  const [path, options] = posts()[0]!;
  expect(path).toBe('/v1/public/dare/abc-12');
  expect(JSON.parse(String(options.body))).toEqual({ choice: 'harvest', anonWebId: expect.stringMatching(/^[a-f0-9]{32}$/) });
  expect(screen.getByText('It shattered!')).toBeTruthy();
  expect(screen.getByText('Your friend held · 22 ☀')).toBeTruthy();
  expect(screen.getByText('You cashed out · 88 ☀')).toBeTruthy();
  expect(screen.getByText('Crowd · 60% held · 40% cashed out')).toBeTruthy();
  const install = screen.getByRole('link', { name: /Get Bloomshock/ }) as HTMLAnchorElement;
  const link = new URL(install.href);
  expect(link.searchParams.get('deep_link_value')).toBe('dare');
  expect(link.searchParams.get('deep_link_sub1')).toBe('abc-12');
  install.addEventListener('click', event => event.preventDefault());
  fireEvent.click(install);
  expect(posts()).toHaveLength(2);
  const [eventPath, request] = posts()[1]!;
  expect(eventPath).toBe('/v1/telemetry/web');
  expect(request.keepalive).toBe(true);
  expect(validateAnonymousWebEvent(JSON.parse(String(request.body)))).toMatchObject({
    ok: true, value: { event: 'install_from_share', artifact_type: 'hold_dare', share_code: 'abc-12', channel: 'web' },
  });
  click('Try another dare');
  expect(screen.getByText(/Example/)).toBeTruthy();
  expect(screen.queryByText('It shattered!')).toBeNull();
});

it('never votes on timeout and hides the split for 49 votes even after a reveal', async () => {
  const { posts } = await setup(() => json(200, preview), () => json(200, {
    ...result, choice: 'hold', outcome: 'accepted', netSuncoins: 99, choiceSuncoins: 99,
    crowd: { heldCount: 48, cashedCount: 1 },
  }));
  await tick(5_000);
  expect(posts()).toHaveLength(0);
  click('Try again');
  click('HOLD');
  await tick(700);
  expect(screen.getByText('It survived!')).toBeTruthy();
  expect(screen.queryByText(/Crowd/)).toBeNull();
  expect(screen.getByRole('link', { name: /Get Bloomshock/ }).getAttribute('href')).toBe('https://bloomshock.the9grounds.com/get');
});

it('retries a failed reveal with the same vote and never substitutes an example for a real result', async () => {
  const post = vi.fn(() => json(200, result)).mockReturnValueOnce(json(503, {}));
  const { posts } = await setup(() => json(200, preview), post);
  click('CASH OUT');
  await tick(700);
  expect(screen.getByRole('alert').textContent).toContain('Retry');
  expect(screen.queryByText(/Example|shattered/)).toBeNull();
  click('Retry');
  await tick(700);
  expect(posts()[0]?.[1].body).toBe(posts()[1]?.[1].body);
  expect(screen.getByText('It shattered!')).toBeTruthy();
});

it.each(['demo', 'abc-12'])('keeps example rounds offline and clearly labelled for %s', async code => {
  const { fetch, posts } = await setup(() => json(503, {}), undefined, code);
  if (code === 'demo') expect(fetch).not.toHaveBeenCalled();
  expect(screen.getByText(/Example/)).toBeTruthy();
  click('HOLD');
  await tick(700);
  expect(screen.getByText(/Example hold/)).toBeTruthy();
  expect(posts()).toHaveLength(0);
});

it('keeps a delayed preview from replacing an example and never votes on the server', async () => {
  let resolve!: (response: Response) => void;
  const { posts } = await setup(() => new Promise<Response>(done => { resolve = done; }));
  await tick(1_000);
  click('HOLD');
  await act(async () => { resolve(json(200, preview)); });
  await tick(700);
  expect(screen.getByText(/Example hold/)).toBeTruthy();
  expect(posts()).toHaveLength(0);
});

it('distinguishes missing dares from offline examples', async () => {
  await setup(() => json(404, { error: { code: 'DARE_NOT_FOUND' } }));
  expect(screen.getByRole('heading', { name: 'Dare unavailable' })).toBeTruthy();
  expect(screen.queryByText(/Example/)).toBeNull();
});

it('can still commit in an embedded browser that blocks cookies', async () => {
  const { posts } = await setup(() => json(200, preview));
  vi.spyOn(document, 'cookie', 'get').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError'); });
  click('CASH OUT');
  await tick(700);
  expect(JSON.parse(String(posts()[0]?.[1].body))).toEqual({ choice: 'harvest' });
  expect(screen.getByText('It shattered!')).toBeTruthy();
});
