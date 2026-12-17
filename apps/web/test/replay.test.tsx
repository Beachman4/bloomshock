// @vitest-environment jsdom
import './setup';
import { StrictMode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { validateAnonymousWebEvent } from '@bloomshock/telemetry';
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
  const video = screen.getByLabelText('Pearlstorm replay') as HTMLVideoElement;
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

it('cycles neutral species IDs through all flora of the matching metadata rarity', () => {
  const assets = import.meta.glob<string>('../../../packages/art-pipeline/assets/svg/flora/*.svg', {
    eager: true, query: '?raw', import: 'default',
  });
  const byRarity = new Map<string, Set<string>>();
  for (const [path, source] of Object.entries(assets)) {
    const { rarity } = JSON.parse(source.match(/<metadata>(.+?)<\/metadata>/)![1]!) as { rarity: string };
    const url = art(path.split('/').at(-1)!.replace(/\.svg$/, ''))!;
    const urls = byRarity.get(rarity) ?? new Set<string>();
    urls.add(url);
    byRarity.set(rarity, urls);
  }
  expect(byRarity.size).toBe(5);
  for (const [rarity, urls] of byRarity) {
    const id = (n: number) => 'sp_' + rarity + '_' + String(n).padStart(2, '0');
    expect(new Set(Array.from({ length: urls.size }, (_, i) => specimenArt(id(i + 1))))).toEqual(urls);
    expect(specimenArt(id(urls.size + 1))).toBe(specimenArt(id(1)));
  }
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
