// @vitest-environment jsdom
import { json } from './setup';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { GENE_ART, geneTone } from '@bloomshock/engine';
import { validateAnonymousWebEvent } from '@bloomshock/telemetry';
import { App } from '../src/app';

const poll = { code: 'abc-12', kind: 'survive_or_shatter', source: 'dare', artId: 'red_maw', plantName: 'Red Maw',
  shatterPercent: 45, weather: 'frost', gene: 'ghost', surviveCount: 9, shatterCount: 21, totalVotes: 30, survivePct: 30, shatterPct: 70 };
const result = { ...poll, prediction: 'shatter', outcome: 'shatter', correct: true, sameGuessPct: 68,
  surviveCount: 10, shatterCount: 21, totalVotes: 31, survivePct: 32, shatterPct: 68 };
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function setup(get: () => Response | Promise<Response>, post = () => json(200, result), code = poll.code) {
  vi.useFakeTimers();
  const fetch = vi.fn(async (_url: string, options: RequestInit) => options.method === 'POST' ? post() : get());
  vi.stubGlobal('fetch', fetch);
  render(<StrictMode><App path={'/h/' + code} /></StrictMode>);
  await act(async () => {});
  return { fetch, posts: () => fetch.mock.calls.filter(([url, options]) => options.method === 'POST' && String(url).includes('/poll/')) };
}

it('shows the trembling specimen and exact odds, locks a free guess, then reveals the strike and crowd split after 4 seconds', async () => {
  vi.stubEnv('VITE_ONELINK_URL', 'https://example.onelink.me/template');
  const { fetch, posts } = await setup(() => json(200, { ...poll, outcome: 'shatter', correct: true }));
  expect(fetch).toHaveBeenCalledWith('/v1/public/poll/abc-12', expect.objectContaining({ credentials: 'include' }));
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const art = document.querySelector('img')!;
  expect(art.src).toContain('red_maw');
  fireEvent.load(art);
  expect(drawImage).toHaveBeenCalledWith(art, 0, 0, 640, 640);
  expect(screen.getByRole('heading', { name: 'SURVIVE or SHATTER?' })).toBeTruthy();
  expect(screen.getByText('Red Maw')).toBeTruthy();
  expect(screen.getByText('45%')).toBeTruthy();
  expect(screen.getByText('GHOST')).toBeTruthy();
  expect(screen.getByText(/FRAGILE \+10% SHATTER/)).toBeTruthy();
  expect(document.querySelector('.poll.trembling')).toBeTruthy();
  // The outcome is never shown before a guess.
  expect(screen.queryByText(/shattered|survived|guessed/)).toBeNull();
  expect(document.body.textContent).not.toMatch(/\b(bet|bets|betting|wager|wagers|wagering|stake it)\b/i);
  click('IT SHATTERS');
  expect(screen.queryByRole('button', { name: 'IT SURVIVES' })).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('Locked in: SHATTER');
  await act(async () => {});
  expect(posts()).toHaveLength(1);
  const [path, options] = posts()[0]!;
  expect(path).toBe('/v1/public/poll/abc-12/vote');
  expect(JSON.parse(String(options.body))).toEqual({ predict: 'shatter', anonWebId: expect.stringMatching(/^[a-f0-9]{32}$/) });
  await tick(3_900);
  expect(screen.queryByText('It shattered!')).toBeNull();
  await tick(100);
  expect(screen.getByText('It shattered!')).toBeTruthy();
  expect(screen.getByText('68% guessed SHATTER — you called it!')).toBeTruthy();
  expect(screen.getByRole('img', { name: '32% guessed survive, 68% guessed shatter' })).toBeTruthy();
  expect(screen.getByText('31 guesses so far')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/\b(bet|bets|betting|wager|wagers|wagering)\b/i);
  const install = screen.getByRole('link', { name: /Grow your own in Bloomshock/ }) as HTMLAnchorElement;
  const link = new URL(install.href);
  expect(link.searchParams.get('deep_link_value')).toBe('dare');
  expect(link.searchParams.get('deep_link_sub1')).toBe('abc-12');
  install.addEventListener('click', event => event.preventDefault());
  fireEvent.click(install);
  const telemetry = fetch.mock.calls.filter(([url]) => String(url) === '/v1/telemetry/web');
  expect(telemetry).toHaveLength(1);
  expect(validateAnonymousWebEvent(JSON.parse(String(telemetry[0]![1].body)))).toMatchObject({
    ok: true, value: { event: 'install_from_share', artifact_type: 'hold_dare', share_code: 'abc-12', channel: 'web' },
  });
  click('Try another specimen');
  expect(screen.getByText(/Example/)).toBeTruthy();
  expect(screen.queryByText('It shattered!')).toBeNull();
});

it('tells a wrong guess apart and paints Half-Moon pigment with the shared engine palette', async () => {
  const moon = { ...poll, gene: 'half_moon', genePattern: 1, artId: 'rainspoon', plantName: 'Rainspoon' };
  await setup(() => json(200, moon), () => json(200, {
    ...moon, prediction: 'survive', outcome: 'shatter', correct: false, sameGuessPct: 30, surviveCount: 10, shatterCount: 21,
    totalVotes: 31, survivePct: 32, shatterPct: 68,
  }));
  const pixels = new Uint8ClampedArray(640 * 640 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([40, 120, 60, 255], i);
  const image = { data: pixels, width: 640, height: 640 } as ImageData;
  const putImageData = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), getImageData: () => image, putImageData,
  } as unknown as CanvasRenderingContext2D);
  fireEvent.load(document.querySelector('img')!);
  expect(putImageData).toHaveBeenCalledWith(image, 0, 0);
  // Pattern 1 is a vertical split with the pale half on the right.
  const at = (x: number, y: number) => Array.from(pixels.slice((y * 640 + x) * 4, (y * 640 + x) * 4 + 3));
  expect(at(600, 320)).toEqual(geneTone('half_moon', [40, 120, 60], true));
  expect(at(40, 320)).toEqual(geneTone('half_moon', [40, 120, 60], false));
  expect(GENE_ART.halfMoonBone).toBe(0xffeae4d5);
  expect(screen.getByText('HALF-MOON')).toBeTruthy();
  click('IT SURVIVES');
  await tick(4_000);
  expect(screen.getByText('30% guessed SURVIVE — the storm had other plans.')).toBeTruthy();
});

it('retries a failed reveal with the same guess and never substitutes an example for a real result', async () => {
  const post = vi.fn(() => json(200, result)).mockReturnValueOnce(json(503, {}));
  const { posts } = await setup(() => json(200, poll), post);
  click('IT SHATTERS');
  await tick(4_000);
  expect(screen.getByRole('alert').textContent).toContain('Retry');
  expect(screen.queryByText(/Example|It shattered/)).toBeNull();
  click('Retry');
  await tick(10);
  expect(posts()[0]?.[1].body).toBe(posts()[1]?.[1].body);
  expect(screen.getByText('It shattered!')).toBeTruthy();
});

it('explains a locked first guess', async () => {
  await setup(() => json(200, poll), () => json(409, { error: { code: 'POLL_ALREADY_VOTED' } }));
  click('IT SURVIVES');
  await tick(10);
  expect(screen.getByRole('alert').textContent).toContain('Your first guess is locked in.');
});

it.each(['demo', 'abc-12'])('keeps example rounds offline and clearly labelled for %s', async code => {
  const { fetch, posts } = await setup(() => json(503, {}), undefined, code);
  if (code === 'demo') expect(fetch).not.toHaveBeenCalled();
  expect(screen.getByText(/Example/)).toBeTruthy();
  click('IT SURVIVES');
  await tick(4_000);
  expect(screen.getByText(/Example · \d+% guessed SURVIVE/)).toBeTruthy();
  expect(posts()).toHaveLength(0);
});

it('keeps a delayed preview from replacing an example and never votes on the server', async () => {
  let resolve!: (response: Response) => void;
  const { posts } = await setup(() => new Promise<Response>(done => { resolve = done; }));
  await tick(1_500);
  click('IT SHATTERS');
  await act(async () => { resolve(json(200, poll)); });
  await tick(4_000);
  expect(screen.getByText(/Example · /)).toBeTruthy();
  expect(posts()).toHaveLength(0);
});

it('distinguishes missing specimens from offline examples', async () => {
  await setup(() => json(404, { error: { code: 'POLL_NOT_FOUND' } }));
  expect(screen.getByRole('heading', { name: 'Specimen unavailable' })).toBeTruthy();
  expect(screen.queryByText(/Example/)).toBeNull();
});

it('can still guess in an embedded browser that blocks cookies', async () => {
  const { posts } = await setup(() => json(200, poll));
  vi.spyOn(document, 'cookie', 'get').mockImplementation(() => { throw new DOMException('Denied', 'SecurityError'); });
  click('IT SHATTERS');
  await tick(4_000);
  expect(JSON.parse(String(posts()[0]?.[1].body))).toEqual({ predict: 'shatter' });
  expect(screen.getByText('It shattered!')).toBeTruthy();
  const install = screen.getByRole('link', { name: /Grow your own in Bloomshock/ }) as HTMLAnchorElement;
  expect(install.getAttribute('href')).toBe('/get');
});
