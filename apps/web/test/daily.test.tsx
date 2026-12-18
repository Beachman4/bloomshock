// @vitest-environment jsdom
import './setup';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {
  advanceDailyStorm, completeDailyStorm, DAILY_STORM, dailyStormBoard, dailyStormThreats, dailyStormMedal, dailyStormShare, dailyStormWebDemo, decideDailyStorm,
  resolveStorm, revealDailyStorm, updateDailyStormPlacement, utcDay,
} from '@bloomshock/engine';
import { validateAnonymousWebEvent } from '@bloomshock/telemetry';
import { App } from '../src/app';
import { label } from '../src/art';
import { json } from './setup';

const timestamp = Date.UTC(2026, 0, 20, 15);
const day = utcDay(timestamp);
const tick = (time: number) => act(() => { vi.advanceTimersByTime(time); });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));

function setup(path = '/d/' + day, clipboard = vi.fn(async (_content: string) => {}),
  archive: () => Response | Promise<Response> = () => json(200, {})) {
  vi.useFakeTimers();
  vi.setSystemTime(timestamp);
  const fetch = vi.fn(async (url: string, _init: RequestInit) =>
    url.endsWith('/daily-storm/yesterday') ? archive() : json(200, {}));
  vi.stubGlobal('fetch', fetch);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });
  render(<StrictMode><App path={path} /></StrictMode>);
  const events = () => fetch.mock.calls.filter(([url]) => url.endsWith('/telemetry/web'));
  return { fetch, clipboard, events };
}

it('plays all five storms with placement, a harvest and timeout Hold, then copies the engine share', async () => {
  const seed = 'archived-storm-seed';
  const dayNumber = 41;
  const { fetch, clipboard, events } = setup(undefined, undefined, () => json(200, {
    day: day - 1, dayNumber, seed, forecast: [],
  }));
  await act(async () => {});
  expect(screen.getByText('Practice · Yesterday’s storm')).toBeTruthy();
  expect(screen.getByText(/Storm #41/)).toBeTruthy();
  expect(fetch).toHaveBeenCalledWith('/v1/daily-storm/yesterday', expect.objectContaining({ credentials: 'include' }));
  click('Start practice');
  expect(screen.getByText('Your pace')).toBeTruthy();
  expect(screen.getAllByRole('columnheader')).toHaveLength(6);
  click('Titan, 1 left');
  click('Bed 4, empty');
  expect(screen.getByRole('alert').textContent).toMatch(/Titan needs/);
  click('Bed 6, empty');
  click('Plant, 8 left');
  click('Bed 1, empty');
  click('Bed 2, empty');
  click('Reed, 2 left');
  click('Bed 3, empty');
  expect(screen.getByRole('alert').textContent).toBe('Pick a direction for the Reed first.');
  click('Point West');
  click('Bed 3, empty');
  click('Reed, 1 left');
  click('Bed 2, Rainspoon');
  click('Bed 4, empty');
  click('Bed 4, Rainspoon');
  click('Remove');
  expect(screen.getAllByRole('rowheader')).toHaveLength(2);
  const demo = dailyStormWebDemo(day, () => seed);
  expect(screen.getAllByRole('columnheader').slice(1).map(heading => heading.querySelector('.weather-name')?.textContent))
    .toEqual(demo.forecast.map(storm => label(storm.weather)));
  const placements = [
    { pieceId: 'titan-1', cell: 5 }, { pieceId: 'flora-1', cell: 0 },
    { pieceId: 'copper_reed-1', cell: 2, redirect: 'W' },
  ] as const;
  let held = dailyStormBoard(placements);
  const expectedOdds = demo.forecast.map(storm => {
    const threats = dailyStormThreats(held, storm);
    held = resolveStorm(held, storm, { nowMs: 0, fixedWeight: true, decideShatter: () => false }).board;
    return (threats.find(threat => threat.cell === 5)?.shatterPercent ?? 0) + '%';
  });
  const forecastRow = screen.getByRole('rowheader', { name: '6' }).parentElement!;
  expect(within(forecastRow).getAllByRole('cell').map(cell => cell.textContent)).toEqual(expectedOdds);
  click('Start storms');
  expect(screen.getByRole('heading', { name: /Storm 1 ·/ })).toBeTruthy();
  const bed = within(screen.getByRole('group', { name: 'Bed 1' }));
  fireEvent.click(bed.getByRole('button', { name: 'Harvest' }));
  expect(bed.getByRole('button', { name: 'Harvest' }).getAttribute('aria-pressed')).toBe('true');
  for (let index = 0; index < DAILY_STORM.stormCount; index++) {
    click(new RegExp('^Run Storm ' + (index + 1)));
    expect(screen.getByText('Storm hitting…')).toBeTruthy();
    if (index === 0) expect(screen.getByText(/Harvested Bed 1/)).toBeTruthy();
    tick(2_200);
    if (index < DAILY_STORM.stormCount - 1) expect(screen.getByRole('heading', { name: new RegExp('Storm ' + (index + 2) + ' ·') })).toBeTruthy();
  }

  let attempt = revealDailyStorm('practice', demo.day, demo.seed, timestamp).attempt;
  attempt = updateDailyStormPlacement(attempt, placements, timestamp);
  const first = timestamp + DAILY_STORM.placementSeconds * 1_000;
  attempt = decideDailyStorm(attempt, 0, 'harvest', first);
  attempt = advanceDailyStorm(attempt, timestamp + DAILY_STORM.totalSeconds * 1_000);
  expect(attempt.storms[0]?.presented).toEqual({ 0: 'harvest', 5: 'hold' });
  const score = completeDailyStorm(attempt);
  const { medal, parDelta } = dailyStormMedal(score.score, score.par);
  expect(screen.getByText(medal === 'No Medal' ? 'No medal' : medal + ' medal')).toBeTruthy();
  expect(screen.getByText((100 + parDelta) + '%')).toBeTruthy();
  expect(screen.getByText('Your harvest')).toBeTruthy();
  click('Copy result');
  await act(async () => {});
  const share = clipboard.mock.calls[0]?.[0] ?? '';
  const code = share.split('/').at(-1) ?? '';
  expect(share).toBe(dailyStormShare(dayNumber, code, attempt.storms, score.score, score.par));
  expect(screen.getByText('Storm #41 complete')).toBeTruthy();
  click('Replay storms');
  expect(screen.getByRole('region', { name: 'Storm replay' })).toBeTruthy();
  expect(events()).toHaveLength(1);
  expect(validateAnonymousWebEvent(JSON.parse(String(events()[0]?.[1].body)))).toEqual({
    ok: true, value: expect.objectContaining({ event: 'daily_storm_web_played', properties: { day: day - 1 } }),
  });
  expect(button('Practice again')).toBeTruthy();
  const install = screen.getByRole('link', { name: /play ranked in app/i });
  expect(install.getAttribute('href')).toBe('/get');
  install.addEventListener('click', event => event.preventDefault());
  fireEvent.click(install);
  expect(validateAnonymousWebEvent(JSON.parse(String(events()[1]?.[1].body)))).toEqual({
    ok: true, value: expect.objectContaining({ event: 'install_from_share', artifact_type: 'daily_storm', share_code: code }),
  });
});

it('opens ranked OneLink and attributes the click to the incoming Daily Storm share', async () => {
  vi.stubEnv('VITE_ONELINK_URL', 'https://example.onelink.me/template');
  const { events, fetch } = setup('/d/' + (day - 2) + '/storm-42');
  await act(async () => {});
  expect(fetch).toHaveBeenCalledWith('/v1/public/daily/storm-42', expect.objectContaining({ credentials: 'include' }));
  click('Start practice');
  click('Bed 1, empty');
  click('Start storms');
  for (let index = 0; index < DAILY_STORM.stormCount; index++) {
    click(new RegExp('^Run Storm ' + (index + 1)));
    tick(2_200);
  }
  const install = screen.getByRole('link', { name: /play ranked in app/i });
  const destination = new URL(install.getAttribute('href')!);
  expect(destination.searchParams.get('deep_link_value')).toBe('daily_storm_ranked');
  expect(destination.searchParams.get('deep_link_sub1')).toBe('storm-42');
  install.addEventListener('click', event => event.preventDefault());
  fireEvent.click(install);
  expect(validateAnonymousWebEvent(JSON.parse(String(events()[1]?.[1].body)))).toEqual({
    ok: true, value: expect.objectContaining({ event: 'install_from_share', artifact_type: 'daily_storm', share_code: 'storm-42' }),
  });
});

it('finishes an untimed practice run and exposes a selectable copy fallback', async () => {
  setup(undefined, vi.fn(async (_content: string) => { throw new Error('clipboard denied'); }));
  await act(async () => {});
  click('Start practice');
  click('Bed 1, empty');
  click('Start storms');
  for (let index = 0; index < DAILY_STORM.stormCount; index++) {
    click(new RegExp('^Run Storm ' + (index + 1)));
    tick(2_200);
  }
  expect(screen.getByText('Your score')).toBeTruthy();
  click('Copy result');
  await act(async () => {});
  const text = screen.getByRole('textbox', { name: /select and copy/i }) as HTMLTextAreaElement;
  expect(text.value).toMatch(new RegExp('Daily Storm #' + (day - 1)));
  expect(text.selectionEnd).toBe(text.value.length);
});

it.each([
  () => json(200, { day, seed: 'wrong-day' }),
  () => json(200, { day: day - 1, seed: { unsafe: true } }),
  () => json(200, { day: day - 1, seed: 1.5 }),
  () => json(404, { error: 'missing' }),
  () => json(503, { error: 'offline' }),
  () => new Response('<html>fallback</html>'),
  () => Promise.reject(new TypeError('offline')),
])('labels local practice when the archive is unusable (%#)', async archive => {
  setup(undefined, undefined, archive);
  await act(async () => {});
  click('Start practice');
  expect(screen.getByText(/offline demo storm/i)).toBeTruthy();
});

it('bounds archive loading and keeps the fallback seed when a reply arrives during the run', async () => {
  let reply: (value: Response) => void = () => {};
  const { fetch } = setup(undefined, undefined, () => new Promise(resolve => { reply = resolve; }));
  expect((button('Start practice') as HTMLButtonElement).disabled).toBe(true);
  tick(2_999);
  expect((button('Start practice') as HTMLButtonElement).disabled).toBe(true);
  tick(1);
  click('Start practice');
  expect(screen.getByText(/offline demo storm/i)).toBeTruthy();
  await act(async () => { reply(json(200, { day: day - 1, seed: 'too late', dayNumber: 41 })); });
  expect(fetch.mock.calls.at(-1)?.[1].signal?.aborted).toBe(true);
  expect(screen.getByText(/offline demo storm/i)).toBeTruthy();
  expect(screen.getAllByRole('columnheader').slice(1).map(heading => heading.querySelector('.weather-name')?.textContent))
    .toEqual(dailyStormWebDemo(day).forecast.map(storm => label(storm.weather)));
});

it('accepts an integer seed and uses the archive day when no display number is supplied', async () => {
  const seed = 12;
  setup(undefined, undefined, () => json(200, { day: day - 1, seed }));
  await act(async () => {});
  expect(screen.getByText(new RegExp('Storm #' + (day - 1)))).toBeTruthy();
  click('Start practice');
  expect(screen.getAllByRole('columnheader').slice(1).map(heading => heading.querySelector('.weather-name')?.textContent))
    .toEqual(dailyStormWebDemo(day, () => seed).forecast.map(storm => label(storm.weather)));
});

it('refuses a future UTC day before revealing a seed', () => {
  setup('/d/' + (day + 1));
  expect(screen.getByRole('heading', { name: 'Storm unavailable' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Start practice' })).toBeNull();
});
