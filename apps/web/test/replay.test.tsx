// @vitest-environment jsdom
import './setup';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { canonicalArtIdV1, SPECIES_ART_V1, type Rarity } from '@bloomshock/engine';
import { validateAnonymousWebEvent } from '@bloomshock/telemetry';
import { safeMediaUrl } from '../src/api';
import { App } from '../src/app';
import { art, specimenArt } from '../src/art';
import { json } from './setup';

const data = {
  code: 'w42', speciesId: 'sp_prismatic_01', speciesName: 'Pearlstorm', ownerName: 'Aster',
  outcome: 'harvest', appraisal: 420, weightGrams: 1_250, reactions: ['conducted'],
  strikes: ['rain', 'lightning'], rank: { position: 3, entrants: 17, scope: 'UTC daily' },
  videoUrl: '/media/replays/w42.mp4',
};

function setup(result: Response | Error) {
  const fetch = vi.fn(async (path: string) => {
    if (path.includes('telemetry')) return json(200, {});
    if (result instanceof Error) throw result;
    return result.clone();
  });
  vi.stubGlobal('fetch', fetch);
  render(<StrictMode><App path="/r/w42" /></StrictMode>);
  return fetch;
}

it('shows portrait media, honest rank and reactions, then falls back if loading the video fails', async () => {
  const fetch = setup(json(200, data));
  expect(await screen.findByRole('heading', { name: 'Pearlstorm' })).toBeTruthy();
  // Without a live poll for this link, the finished replay shows straight away.
  const video = await screen.findByLabelText('Pearlstorm replay') as HTMLVideoElement;
  expect(video.width).toBe(720);
  expect(video.height).toBe(1280);
  expect(video.playsInline && video.controls).toBe(true);
  expect(screen.getByText('#3 of 17')).toBeTruthy();
  expect(screen.getByText('Trophy value')).toBeTruthy();
  expect(screen.getByText('1.25 kg')).toBeTruthy();
  expect(screen.getByText('Conducted', { exact: false })).toBeTruthy();
  fireEvent.error(video);
  expect(screen.getByRole('button', { name: 'Play preview' })).toBeTruthy();
  expect(screen.getByRole('img', { name: /pearlstorm/i }).querySelector('image')?.getAttribute('href')).toBe(art('pearlstorm'));
  const install = screen.getByRole('link', { name: /get bloomshock/i });
  expect(install.getAttribute('href')).toBe('/get');
  install.addEventListener('click', event => event.preventDefault());
  fireEvent.click(install);
  const events = fetch.mock.calls.flatMap(call => {
    const [path, request] = call as unknown as [string, RequestInit];
    return path.includes('telemetry') ? [validateAnonymousWebEvent(JSON.parse(String(request.body)))] : [];
  });
  expect(events).toEqual([
    expect.objectContaining({ ok: true, value: expect.objectContaining({ event: 'share_link_clicked', share_code: 'w42' }) }),
    expect.objectContaining({ ok: true, value: expect.objectContaining({ event: 'install_from_share', share_code: 'w42' }) }),
  ]);
});

it('gates a shared replay behind a free SURVIVE or SHATTER guess, then plays the strike with gene art', async () => {
  vi.useFakeTimers();
  const poll = { code: 'w42', source: 'replay', artId: 'rainspoon', plantName: 'Rainspoon', shatterPercent: 45, gene: 'half_moon',
    genePattern: 3, surviveCount: 2, shatterCount: 1, totalVotes: 3, survivePct: 67, shatterPct: 33 };
  const fetch = vi.fn(async (path: string, options?: RequestInit) => {
    if (path.includes('telemetry')) return json(200, {});
    if (path.endsWith('/vote')) return json(200, { ...poll, prediction: 'survive', outcome: 'survive', correct: true, sameGuessPct: 75,
      surviveCount: 3, totalVotes: 4, survivePct: 75, shatterPct: 25 });
    if (path.includes('/poll/')) return json(200, poll);
    void options;
    return json(200, { ...data, speciesId: 'rainspoon', speciesName: 'Rainspoon', gene: 'half_moon', genePattern: 3 });
  });
  vi.stubGlobal('fetch', fetch);
  render(<StrictMode><App path="/r/w42" /></StrictMode>);
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(screen.getByRole('heading', { name: 'Rainspoon' })).toBeTruthy();
  expect(screen.getByText('45%')).toBeTruthy();
  expect(screen.getByText('HALF-MOON')).toBeTruthy();
  // The outcome and the finished video stay hidden until the guess locks in.
  expect(screen.queryByLabelText('Rainspoon replay')).toBeNull();
  expect(screen.queryByText('Trophy value')).toBeNull();
  expect(document.querySelector('[data-gene="half_moon-pale"]')?.getAttribute('clip-path')).toBe('url(#replay-gene-w42-clip)');
  expect(document.querySelector('[data-gene="half_moon-deep"]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'IT SURVIVES' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(fetch).toHaveBeenCalledWith('/v1/public/poll/w42/vote', expect.objectContaining({ method: 'POST' }));
  expect(screen.getByLabelText('Rainspoon replay')).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
  expect(screen.getByText('It survived!')).toBeTruthy();
  expect(screen.getByText('75% guessed SURVIVE — you called it!')).toBeTruthy();
  expect(screen.getByText('Trophy value')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/\b(bet|wager)/i);
  vi.useRealTimers();
});

it('matches engine canonicalArtIdV1 for numbered species IDs and special Titan IDs', () => {
  for (const [rarity, roster] of Object.entries(SPECIES_ART_V1) as [Rarity, readonly string[]][]) {
    const id = (n: number) => 'sp_' + rarity + '_' + String(n).padStart(2, '0');
    for (let i = 1; i <= roster.length + 1; i++) {
      expect(specimenArt(id(i))).toBe(art(canonicalArtIdV1(id(i), rarity)));
    }
  }
  expect(specimenArt('ftue_starfruit')).toBe(art('starfruit_titan'));
  expect(specimenArt('titan')).toBe(art('starfruit_titan'));
  expect(specimenArt('sp_unknown_01')).toBe(art('stormvein_orchid'));
  expect(specimenArt('sp_rare_00')).toBe(art('stormvein_orchid'));
  expect(specimenArt('pearlstorm')).toBe(art('pearlstorm'));
});

it('passes the replay referral through the configured OneLink template', async () => {
  vi.stubEnv('VITE_ONELINK_URL', 'https://example.onelink.me/template');
  setup(json(200, data));
  const install = await screen.findByRole('link', { name: /get bloomshock/i });
  const destination = new URL(install.getAttribute('href')!);
  expect(destination.searchParams.get('deep_link_value')).toBe('replay');
  expect(destination.searchParams.get('deep_link_sub1')).toBe('w42');
  expect(destination.searchParams.get('af_sub1')).toBe('w42');
});

it('shows Not ranked when the API sends a position without an entrant count', async () => {
  setup(json(200, { ...data, rank: { position: 3 } }));
  expect(await screen.findByText('Not ranked')).toBeTruthy();
});

it('shows a labelled sample with a real visual when the API is offline', async () => {
  setup(new Error('offline'));
  expect(await screen.findByText('Sample specimen')).toBeTruthy();
  expect(screen.getByText(/here’s a sample/i)).toBeTruthy();
  expect(screen.getByRole('img', { name: /stormvein orchid/i })).toBeTruthy();
  expect(screen.getByText('Not ranked')).toBeTruthy();
});

it('plays the fallback in strike order and returns to the outcome frame at seven seconds', () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => json(200, {})));
  render(<App path="/r/sample" />);
  fireEvent.click(screen.getByRole('button', { name: 'Play preview' }));
  expect(screen.getByRole('img', { name: /before the storm/i })).toBeTruthy();
  act(() => { vi.advanceTimersByTime(700); });
  expect(screen.getByRole('img', { name: / · rain/i })).toBeTruthy();
  act(() => { vi.advanceTimersByTime(1_325); });
  expect(screen.getByRole('img', { name: / · lightning/i })).toBeTruthy();
  act(() => { vi.advanceTimersByTime(4_975); });
  expect(screen.getByRole('button', { name: 'Play preview' })).toBeTruthy();
  expect(screen.getByRole('img', { name: / · harvest/i })).toBeTruthy();
});

it('keeps a real 404 as a missing replay', async () => {
  setup(new Response('<h1>Not found</h1>', { status: 404, headers: { 'Content-Type': 'text/html' } }));
  expect(await screen.findByRole('heading', { name: 'Replay not found' })).toBeTruthy();
  expect(screen.queryByText('Sample specimen')).toBeNull();
});

it('allows replay media from configured R2 origins and rejects untrusted or credentialed URLs', () => {
  vi.stubEnv('VITE_REPLAY_MEDIA_BASE_URL', 'https://replays.bloomshock.app/replays/');
  expect(safeMediaUrl('https://replays.bloomshock.app/replays/w42.mp4')).toBe('https://replays.bloomshock.app/replays/w42.mp4');
  expect(safeMediaUrl('/media/replays/w42.mp4')).toBe(location.origin + '/media/replays/w42.mp4');
  expect(safeMediaUrl('https://evil.example/replays/w42.mp4')).toBeUndefined();
  expect(safeMediaUrl('https://replays.bloomshock.app.evil.example/replays/w42.mp4')).toBeUndefined();
  expect(safeMediaUrl('https://user:pass@replays.bloomshock.app/replays/w42.mp4')).toBeUndefined();
  expect(safeMediaUrl('javascript:alert(1)')).toBeUndefined();

  vi.stubEnv('VITE_REPLAY_MEDIA_BASE_URL', 'https://user:pass@replays.bloomshock.app');
  expect(safeMediaUrl('https://replays.bloomshock.app/replays/w42.mp4')).toBeUndefined();

  vi.stubEnv('VITE_REPLAY_MEDIA_BASE_URL', 'ftp://replays.bloomshock.app');
  expect(safeMediaUrl('ftp://replays.bloomshock.app/w42.mp4')).toBeUndefined();
});
