import { SPECIES_RULES } from '@bloomshock/engine';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ApiClient, type HttpFetch } from '../src/net/api';
import { createRankedProof } from '../src/net/attestation';
import { attributionConsentKey, createInstallAttribution, installMeasurementEnabled } from '../src/net/attribution';
import { ServerClock } from '../src/net/clock';
import { memoryStorage } from '../src/platform/storage';
import { speciesAbility } from '../src/renderer/species';

const readSource = (path: string) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const client = (fetcher: HttpFetch) => new ApiClient(new ServerClock(() => 1_800_000_000_000), 'https://api.example.test', fetcher);

describe('install attribution privacy and tester builds', () => {
  it.each(['opt-in', 'disabled'])('honors the %s install measurement policy', async policy => {
    vi.stubEnv('EXPO_PUBLIC_INSTALL_ATTRIBUTION_POLICY', policy);
    vi.resetModules();
    try {
      const { installMeasurementEnabled } = await import('../src/net/attribution');
      const storage = memoryStorage();
      expect(installMeasurementEnabled(storage)).toBe(false);
      storage.set(attributionConsentKey, '1');
      expect(installMeasurementEnabled(storage)).toBe(policy === 'opt-in');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('honors an opt-out before reading the referrer and while a read is in flight', async () => {
    const send = vi.fn<HttpFetch>(async () => Response.json({ accountId: 'one', token: 'signed-in' }));
    const api = client(send);
    await api.guest('one'.padEnd(32, '-'));
    const storage = memoryStorage();
    let finishRead!: (value: string) => void;
    const readReferrer = vi.fn(() => new Promise<string>(resolve => { finishRead = resolve; }));
    const install = createInstallAttribution({ api, storage, provider: { readReferrer } });
    expect(installMeasurementEnabled(storage)).toBe(true);
    storage.set(attributionConsentKey, '0');
    expect(installMeasurementEnabled(storage)).toBe(false);
    await install.sync('one');
    expect(readReferrer).not.toHaveBeenCalled();
    storage.set(attributionConsentKey, '1');
    const inFlight = install.sync('one');
    expect(readReferrer).toHaveBeenCalledOnce();
    storage.set(attributionConsentKey, '0');
    finishRead('utm_campaign=early-snow');
    await inFlight;
    expect(send).toHaveBeenCalledOnce();
  });

  it('uses consented deep-link campaign parameters when the store has no referrer', async () => {
    const send = vi.fn<HttpFetch>(async url => url.endsWith('/v1/auth/guest')
      ? Response.json({ accountId: 'one', token: 'signed-in' }) : Response.json({ cohortId: 'early-snow', attributed: true }));
    const api = client(send);
    const storage = memoryStorage();
    const readReferrer = vi.fn(async () => null);
    const install = createInstallAttribution({ api, storage, provider: { readReferrer } });
    install.rememberLaunch('bloomshock://h/one?utm_campaign=Early%20Snow&utm_source=instagram&private=secret');
    await api.guest('one'.padEnd(32, '-'));
    await install.sync('one');
    expect(readReferrer).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(1);
    storage.set(attributionConsentKey, '1');
    await Promise.all([install.sync('one'), install.sync('one')]);
    const [url, request] = send.mock.lastCall!;
    expect(url).toBe('https://api.example.test/v1/attribution/install');
    expect(request.method).toBe('POST');
    expect(new Headers(request.headers).get('Authorization')).toBe('Bearer signed-in');
    expect(JSON.parse(String(request.body))).toEqual({ cohortId: 'early-snow', channel: 'instagram' });
    await createInstallAttribution({ api, storage, provider: { readReferrer } }).sync('one');
    expect(send).toHaveBeenCalledTimes(2);
    expect(readReferrer).toHaveBeenCalledOnce();
  });

  it('does not accept a regular session for a tester build', async () => {
    const send = vi.fn<HttpFetch>(async () => Response.json({ accountId: 'one', token: 'signed-in', internalTest: false }));
    const api = client(send);
    const marker = 'example-build-marker-for-testing';
    await expect(api.guest('one'.padEnd(32, '-'), undefined, 0, { marker })).rejects.toMatchObject({ code: 'TESTER_IDENTITY_REQUIRED' });
    expect(api.authenticated).toBe(false);
    expect(new Headers(send.mock.lastCall![1].headers).get('X-Bloomshock-Tester-Build')).toBe(marker);
    await expect(api.guest('one'.padEnd(32, '-'), undefined, 0, {})).rejects.toMatchObject({ code: 'TESTER_IDENTITY_REQUIRED' });
    await expect(api.guest('one'.padEnd(32, '-'), undefined, 0, { marker: '   ' })).rejects.toMatchObject({ code: 'TESTER_IDENTITY_REQUIRED' });
    expect(send).toHaveBeenCalledOnce();
  });
});

it('exchanges a challenge-bound Play verdict for the gateway proof used on ranked reveal', async () => {
  const calls: { path: string; body: unknown; bearer: string | null }[] = [];
  const api = client(async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: JSON.parse(String(init.body)), bearer: new Headers(init.headers).get('Authorization') });
    if (path.endsWith('/guest')) return Response.json({ accountId: 'one', token: 'signed-in' });
    if (path.endsWith('/challenge')) return Response.json({ challenge: 'unique-nonce' });
    return Response.json({ attestation: 'signed-gateway-assertion' });
  });
  await api.guest('one'.padEnd(32, '-'));
  const attest = vi.fn(async () => ({ platform: 'android' as const, integrityToken: 'play-verdict' }));
  await expect(createRankedProof(api, attest)()).resolves.toBe('signed-gateway-assertion');
  expect(attest).toHaveBeenCalledExactlyOnceWith('unique-nonce');
  expect(calls.slice(1)).toEqual([
    { path: '/v1/attestation/challenge', body: {}, bearer: 'Bearer signed-in' },
    { path: '/v1/attestation/exchange', body: { challenge: 'unique-nonce', platform: 'android', integrityToken: 'play-verdict' },
      bearer: 'Bearer signed-in' },
  ]);
  expect(readSource('daily/DailyStorm.tsx')).toContain('...(attestation ? { attestation } : {})');
});

it('reads the storm value with the player-facing accessibility label', () => {
  expect(readSource('renderer/AppraisalPop.tsx')).toContain('accessibilityLabel={`Storm total, plus ${amount} Trophy value`}');
});

it('exposes all six distinct species ability tags on shop, inspect and seed selection', () => {
  const art = Object.keys(SPECIES_RULES);
  const tags = art.map(speciesAbility);
  expect(tags.every(tag => tag && /^[A-Z][^\n]+\.$/.test(tag))).toBe(true);
  expect(new Set(tags).size).toBe(6);
  expect(speciesAbility('brinewick')).toBeUndefined();
  expect(readSource('shop/SeedExchange.tsx')).toContain('{ability && <Body>{ability}</Body>}');
  expect(readSource('conservatory/Details.tsx')).toContain('{ability && <Body>{ability}</Body>}');
  expect(readSource('conservatory/ConservatoryScreen.tsx')).toContain('{selectedAbility && <Body');
});

it.each([
  ['replay/ReplayPlayer.tsx', 'replay'],
  ['conservatory/ConservatoryScreen.tsx', 'trophy'],
  ['almanac/AlmanacScreen.tsx', 'discovery'],
  ['gauntlet/GauntletScreen.tsx', 'gauntlet'],
  ['hatchery/HatcheryScreen.tsx', 'hatch'],
  ['raid/RaidScreen.tsx', 'raid'],
])('wires a share button for %s', (path, kind) => {
  expect(readSource(path)).toMatch(new RegExp(`<PeakShareButton[^]*?peak=\\{\\{ kind: '${kind}'`));
});

it('uses the Round 4 copy on the player-facing surfaces', () => {
  const daily = readSource('daily/DailyStorm.tsx');
  expect(daily).toContain('Until the next Daily Storm resets');
  expect(daily).not.toContain('Until midnight UTC');
  expect(readSource('share/shatter-card.ts')).toContain('· ✦');
  expect(readSource('share/shatter-card.ts')).not.toContain('} appraisal');
  const store = readSource('shop/StoreScreen.tsx');
  expect(store).toContain('Storm reveals play at');
  expect(store).not.toMatch(/Appraisals play|show it yet/);
  expect(readSource('almanac/AlmanacScreen.tsx')).toContain('Go online to claim world numbers');
  expect(readSource('gauntlet/GauntletScreen.tsx')).toContain('earns #0001 discoveries');
  expect(readSource('social/SettingsScreen.tsx')).toContain("toggleRow('Show diagnostics'");
});
