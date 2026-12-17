import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openAsnResolver } from '../src/asn.js';
import { loadConfig, seasonDurationMs } from '../src/config.js';
import { bootstrapSeasonOne, requireSeason } from '../src/services/seasons.js';
import { MemoryStore } from '../src/store/index.js';
import { createHarness, productionEnv } from './support.js';

it('keeps the original S1 dates and Treasury across boots and closes the season at reset', async () => {
  const store = new MemoryStore();
  const start = 1_800_000_000_000;
  const config = loadConfig({ SEASON_ONE_START_MS: String(start) });
  expect(() => loadConfig({ SEASON_ONE_START_MS: 'tomorrow' })).toThrow('Invalid SEASON_ONE_START_MS');
  const [first, simultaneous] = await Promise.all([
    bootstrapSeasonOne(store, start, config.seasonOneStartMs),
    bootstrapSeasonOne(store, start + 1, config.seasonOneStartMs),
  ]);
  expect(first).toMatchObject({ id: 'season-1', rules: 'S1', starts_at: start, resets_at: start + seasonDurationMs });
  expect(simultaneous).toEqual(first);
  expect(await store.read(tx => tx.get('auction_treasury', first.id))).toMatchObject({ balance: 0, seasonal_supply: 0 });
  expect(await bootstrapSeasonOne(store, first.resets_at, first.resets_at)).toEqual(first);
  expect(await store.read(tx => tx.find('seasons'))).toEqual([first]);
  await expect(store.read(tx => requireSeason(tx, first.resets_at - 1))).resolves.toEqual(first);
  await expect(store.read(tx => requireSeason(tx, first.resets_at))).rejects.toMatchObject({ status: 409, code: 'SEASON_UNAVAILABLE' });
});

it('warns once and returns an unknown ASN when no local database is configured', async () => {
  const warnings: string[] = [];
  const resolver = await openAsnResolver(undefined, message => warnings.push(message));
  expect(await resolver.resolve('203.0.113.1')).toBeNull();
  expect(await resolver.resolve('2001:db8::1')).toBeNull();
  expect(warnings).toHaveLength(1);
});

it('mounts the Swarm ASN directory and keeps API routes available with a missing database file', async () => {
  const stack = await readFile(new URL('../../../docker-stack.yml', import.meta.url), 'utf8');
  expect(stack).toContain('ASN_DB_PATH:');
  expect(stack).toContain('asn_data:/geoip:ro');
  const warnings: string[] = [];
  const asnResolver = await openAsnResolver(join(tmpdir(), randomUUID(), 'GeoLite2-ASN.mmdb'), warning => warnings.push(warning));
  expect(warnings).toEqual([expect.stringContaining('Web SOS verification is unavailable')]);
  expect(await asnResolver.resolve('203.0.113.1')).toBeNull();
  const h = await createHarness({ overrides: { asnResolver } });
  try {
    expect((await h.app.inject('/health')).statusCode).toBe(200);
    expect((await h.app.inject('/v1/daily-storm/yesterday')).statusCode).toBe(200);
    const guest = await h.guest();
    expect((await h.authed(guest, { method: 'GET', url: '/v1/me' })).statusCode).toBe(200);
  } finally { await h.close(); }
}, 30_000);

it('requires production replay and AdMob startup configuration', async () => {
  expect(loadConfig({ ...productionEnv, PUBLIC_BASE_URL: undefined }).publicBaseUrl).toBe('https://bloomshock.the9grounds.com');
  for (const origin of ['http://bloomshock.test', 'https://bloomshock.test/path', 'https://secret@bloomshock.test']) {
    expect(() => loadConfig({ ...productionEnv, PUBLIC_BASE_URL: origin })).toThrow('PUBLIC_BASE_URL');
  }
  expect(loadConfig(productionEnv)).toMatchObject({
    replayStorageDir: '/data/replays', admobSsvVerifySignature: true, publicBaseUrl: 'https://bloomshock.test',
  });
  const stack = await readFile(new URL('../../../docker-stack.yml', import.meta.url), 'utf8');
  expect(stack).toContain('ADMOB_AD_UNIT_MAP: ${ADMOB_AD_UNIT_MAP:?ADMOB_AD_UNIT_MAP is required}');
  expect(stack).toContain('replay_data:/data/replays');
});
