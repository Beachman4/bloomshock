// @vitest-environment jsdom
import { json } from './setup';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {
  dailyStormBoard, dailyStormDecisionScore, dailyStormForecast, dailyStormReferenceBoard,
  isFlora, utcDay,
} from '@bloomshock/engine';
import { App } from '../src/app';
import { label } from '../src/art';

const now = Date.UTC(2026, 11, 17, 12);
const today = utcDay(now);
const yesterday = { day: today - 1, seed: 'yesterday', dayNumber: 40 };
const placement = dailyStormBoard([{ pieceId: 'flora-1', cell: 2 }]);
const friend = { ranked: false, day: today - 3, dayNumber: 38, seed: 'archived', handle: 'Kira', placement };
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const timer = () => screen.getByRole('timer').textContent;
const expectForecast = (seed: string) => expect(screen.getAllByRole('columnheader').slice(1)
  .map(element => element.querySelector('.weather-name')?.textContent))
  .toEqual(dailyStormForecast(seed).map(storm => label(storm.weather)));

async function setup(ghost: () => Response, day = 38, archive = yesterday) {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const fetch = vi.fn(async (url: string, _options: RequestInit) => url === '/v1/public/daily/ghost-id' ? ghost()
    : url === '/v1/daily-storm/yesterday' ? json(200, archive) : json(200, {}));
  vi.stubGlobal('fetch', fetch);
  const copy = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  render(<App path={'/d/' + day + '/ghost-id'} />);
  await act(async () => {});
  return { fetch, copy };
}

it('runs the archived layout on five 4s + 2s clocks and compares the decision score with the friend', async () => {
  const forecast = dailyStormForecast(friend.seed);
  const myScore = dailyStormDecisionScore(placement, forecast, [{ 2: 'harvest' }]);
  const { fetch, copy } = await setup(() => json(200, { ...friend, score: myScore / 1.12 }));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/v1/public/daily/ghost-id']);
  expect(screen.getByText('Can you beat @Kira?')).toBeTruthy();
  expect(screen.getByText('Storm #38 · 30 seconds')).toBeTruthy();
  click('Start Ghost Dare');
  expect(screen.queryByRole('region', { name: 'Placement controls' })).toBeNull();
  expectForecast(friend.seed);
  expect(screen.getAllByRole('rowheader')).toHaveLength(1);
  const bed = within(screen.getByRole('group', { name: 'Bed 3' }));
  fireEvent.click(bed.getByRole('button', { name: 'Harvest' }));
  for (let round = 1; round <= 5; round++) {
    expect(screen.getByRole('heading', { name: new RegExp('Storm ' + round + ' ·') })).toBeTruthy();
    expect(timer()).toBe('4s');
    tick(4_000);
    expect(timer()).toBe('2s');
    if (round === 1) expect(screen.getByText(/Harvested Bed 3/)).toBeTruthy();
    tick(2_000);
  }
  expect(Date.now() - now).toBe(30_000);
  expect(screen.getByText('You beat @Kira by +12%')).toBeTruthy();
  expect(screen.getByText('Your score')).toBeTruthy();
  expect(screen.getByText('Scored on your choices')).toBeTruthy();
  expect(screen.queryByText('Decision score')).toBeNull();
  click('Copy result');
  await act(async () => {});
  expect(copy.mock.calls[0]?.[0]).toContain('30-second Ghost Dare');
  expect(copy.mock.calls[0]?.[0]).toContain('https://bloomshock.the9grounds.com/d/38/ghost-id');
});

it('plays only yesterday’s seed and the reference board while a season day 1 share is active', async () => {
  const { fetch } = await setup(() => json(409, { error: { code: 'ARCHIVE_PENDING' } }), 1);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/v1/public/daily/ghost-id', '/v1/daily-storm/yesterday']);
  expect(screen.getByText(/still active/)).toBeTruthy();
  expect(screen.getByText('Can you beat Par Ghost?')).toBeTruthy();
  click('Start Ghost Dare');
  expectForecast(yesterday.seed);
  expect(screen.getAllByRole('rowheader')).toHaveLength(dailyStormReferenceBoard().pieces.filter(isFlora).length);
  vi.setSystemTime(now + 30_000);
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.getByText(/You .*Par Ghost/)).toBeTruthy();
  expect(screen.queryByText(/Kira/)).toBeNull();
});

it.each([
  { ...friend, score: 100, day: today, seed: 'live' },
  { ...friend, score: 100, utcDay: today },
  { ...friend, score: 100, dayNumber: 39 },
  { ...friend, score: 100, ranked: true },
  { ...friend, score: 100, placement: { ...placement, pieces: [{ kind: 'flora', cells: [-1] }] } },
])('rejects active, mismatched or invalid archives before playing (%#)', async invalid => {
  await setup(() => json(200, invalid));
  expect(screen.getByText('Can you beat Par Ghost?')).toBeTruthy();
  click('Start Ghost Dare');
  expectForecast(yesterday.seed);
});

it('offers full placement practice in one click on the same archived seed', async () => {
  await setup(() => json(200, { ...friend, score: 200 }));
  click('Start practice');
  expect(screen.getByText('Your pace')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Placement controls' })).toBeTruthy();
  expectForecast(friend.seed);
  click('Bed 1, empty');
  click('Start storms');
  for (let round = 1; round <= 5; round++) {
    fireEvent.click(screen.getByRole('button', { name: new RegExp('^Run Storm ' + round) }));
    tick(2_200);
  }
  expect(screen.getByText('Storm #38 complete')).toBeTruthy();
  expect(screen.queryByText(/You .*Kira/)).toBeNull();
});
