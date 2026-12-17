import { replayOffline } from '@bloomshock/engine';
import type { Board, OfflineEpoch } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { weatherEpochSeed } from '../src/events.js';
import { weatherJobs, weatherEpochId, weatherEpochMs } from '../src/services/weather.js';
import { createHarness, TestClock } from './support.js';

describe('weather director', () => {
  it('publishes exact weather for three upcoming epochs, then bands and local Prime windows', async () => {
    const h = await createHarness();
    try {
      const guest = await h.guest();
      await h.store.transaction(tx => tx.update('accounts', guest.accountId, { utc_offset_minutes: -360 }));
      const response = await h.authed(guest, { method: 'GET', url: '/v1/weather/forecast' });
      expect(response.statusCode).toBe(200);
      const forecast = response.json();
      const currentId = weatherEpochId(h.clock.now());
      expect(forecast.exact.map((entry: { epochId: number }) => entry.epochId)).toEqual([currentId + 1, currentId + 2, currentId + 3]);
      expect(forecast.bands.map((entry: { epochId: number }) => entry.epochId)).toEqual([currentId + 4, currentId + 5, currentId + 6]);
      for (const band of forecast.bands) {
        expect(Object.keys(band).sort()).toEqual(['epochId', 'odds', 'startsAtMs']);
        expect(Object.keys(band.odds).sort()).toEqual(['aurora', 'blood_moon', 'clear', 'frost', 'lightning', 'rain']);
      }
      expect(forecast.primeWindows).toHaveLength(3);
      const prime = forecast.primeWindows[0];
      expect(prime.localTime).toBe(new Date(prime.startsAtMs - 6 * 3_600_000).toISOString().slice(0, 16));
      h.clock.set(prime.startsAtMs);
      await weatherJobs[0]!.run(h.deps);
      await weatherJobs[0]!.run(h.deps);
      const epoch = await h.store.read(tx => tx.get('weather_epochs', weatherEpochId(h.clock.now())));
      expect(epoch?.weather).not.toBe('clear');
      expect(epoch?.epoch_seed).toBe(weatherEpochSeed(h.deps.config.serverSecret, epoch!.id));
      expect(await h.store.read(tx => tx.find('event_outbox', { topic: 'weather.epoch' }))).toHaveLength(1);
      expect(response.body).not.toContain('epoch_seed');
    } finally { await h.close(); }
  }, 20_000);

  it('persists the season twist and inversion only inside the scheduled interval', async () => {
    const clock = new TestClock();
    const h = await createHarness({ clock });
    try {
      const start = clock.now();
      await h.store.transaction(tx => tx.insert('seasons', {
        id: 's2', starts_at: start, resets_at: start + 4 * weatherEpochMs, rules: 'S2',
        inversion: 'glasswort', inversion_start_at: start + weatherEpochMs, inversion_end_at: start + 2 * weatherEpochMs,
      }));
      for (let i = 0; i < 3; i++) {
        clock.set(start + i * weatherEpochMs);
        await weatherJobs[0]!.run(h.deps);
      }
      const epochs = await h.store.read(tx => tx.find('weather_epochs'));
      expect(epochs.map(row => [row.season, row.inversion])).toEqual([['S2', null], ['S2', 'glasswort'], ['S2', null]]);
    } finally { await h.close(); }
  });

  it('replays a normal one-hour offline gap in under 2ms at the median', () => {
    const weather = ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'] as const;
    const board: Board = {
      rows: 2, columns: 2,
      pieces: Array.from({ length: 4 }, (_, cell) => ({ kind: 'flora', cells: [cell], plant: {
        id: 'fruit-' + cell, rarity: 'rare', baseValue: 60, weightGrams: 2_000, strikes: [],
        checksUsed: 0, goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0,
      } })),
    };
    const epochs: OfflineEpoch[] = weather.map((type, id) => ({
      id, seed: 'seed-' + id, atMs: id * weatherEpochMs, storm: { weather: type, wind: 'N' },
    }));
    const measure = () => replayOffline({ board, queue: [] }, epochs, { userId: 'test-account' });
    expect(measure().queue.length).toBeGreaterThan(0);
    for (let i = 0; i < 50; i++) measure();
    const durations = Array.from({ length: 101 }, () => {
      const before = performance.now();
      measure();
      return performance.now() - before;
    }).sort((a, b) => a - b);
    expect(durations[50]).toBeLessThan(2);
  });
});
