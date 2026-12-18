import { describe, expect, it, vi } from 'vitest';
import { AD_PLACEMENTS } from '@bloomshock/telemetry';
import { createRewardedAds } from '../src/ads/rewarded';
import { decodeAlmanac, mergeFinds, readFinds, recipeStrikes, rememberFinds, trophySerials } from '../src/almanac/almanac';
import { decodeSync, sendGardenAction } from '../src/game/server-sync';
import { ApiClient, type HttpFetch } from '../src/net/api';
import { ServerClock } from '../src/net/clock';
import { memoryStorage } from '../src/platform/storage';
import { companionMood, perchFrame } from '../src/renderer/companion';
import { serialName } from '../src/renderer/serial';
import { hatcheryBundleId, isSold, starterIds, storefront } from '../src/shop/catalog';
import { decodeCommerceProfile } from '../src/shop/commerce';
import { epicSelectorOptions } from '../src/shop/epic-selector';

const at = 1_800_000_000_000;
const front = { active: true, startedAtMs: at, expiresAtMs: at + 9, completedAtMs: null, nextJarAtMs: at + 1, hand: ['rain', 'frost', 'aurora'],
  handRevision: 2, remaining: 10 };
const delta = { cursor: 0, hasMore: false, suncoins: 0, events: [], inventory: { seeds: [], items: [{ inventoryId: 'i', itemId: 'epic_selector', quantity: 1 }] },
  garden: { rows: 2, columns: 2, beds: [], plants: [], firstFront: front, stormRacks: [{ day: 5, rackNumber: 1, handRevision: 1, jars: ['rain', 'lightning'] }] } };

describe('launch wire format', () => {
  it('reads both racks and tolerates a server that has neither', () => {
    expect(decodeSync(delta).garden).toMatchObject({ firstFront: front, stormRacks: [{ day: 5, rackNumber: 1, jars: ['rain', 'lightning'] }] });
    const { firstFront: _front, stormRacks: _racks, ...garden } = delta.garden;
    expect(decodeSync({ ...delta, garden }).garden).toMatchObject({ firstFront: null, stormRacks: [] });
    expect(() => decodeSync({ ...delta, garden: { ...delta.garden, firstFront: { ...front, hand: ['hail'] } } })).toThrow();
  });

  it('sends exactly the jar, hand and rack the player fired', async () => {
    const sent: unknown[] = [];
    const fetcher: HttpFetch = async (url, init) => {
      sent.push([new URL(url).pathname, JSON.parse(String(init.body)), new Headers(init.headers).get('Idempotency-Key')]);
      return Response.json({ storm: {} });
    };
    const api = new ApiClient(new ServerClock(() => at), 'https://api.test', fetcher);
    const snapshot = decodeSync(delta);
    await sendGardenAction(api, snapshot, { type: 'fireFirstFront', jarIndex: 1, handRevision: 2, wind: 'E' }, 'k1');
    await sendGardenAction(api, snapshot, { type: 'fireStormRack', day: 5, rackNumber: 1, jarIndex: 0, handRevision: 1, wind: 'N' }, 'k2');
    expect(sent).toEqual([
      ['/v1/garden/first-front/fire', expect.objectContaining({ jarIndex: 1, handRevision: 2, wind: 'E' }), 'k1'],
      ['/v1/garden/storm-rack/fire', expect.objectContaining({ day: 5, rackNumber: 1, jarIndex: 0, handRevision: 1, wind: 'N' }), 'k2'],
    ]);
  });
});

describe('Almanac', () => {
  it('names serials and reads the server list', () => {
    expect([serialName(1), serialName(14)]).toEqual(['#0001 WORLD DISCOVERY', '#0014']);
    expect(decodeAlmanac({ foundingDiscovery: true, discoveries: [{ recipeId: 'r', serial: 1, label: '#0001', family: 'Signature', discoveredAtMs: at }],
      hints: [{ plantId: 'p', family: 'Stormline', remainingStrikes: 1 }] })).toMatchObject({ discoveries: [{ serial: 1 }], hints: [{ remainingStrikes: 1 }] });
    expect(() => decodeAlmanac({ foundingDiscovery: true, discoveries: [{ recipeId: 'r', serial: 0, family: 'Signature', discoveredAtMs: at }], hints: [] })).toThrow();
  });

  it('remembers which plant and trophy earned a serial across syncs', () => {
    const storage = memoryStorage();
    const plant = { plantId: 'p', speciesId: 'brinewick', rarity: 'common' as const, strikes: ['rain', 'lightning'] as const };
    rememberFinds(storage, 'me', [{ topic: 'garden.discovery', payload: { recipeId: 'r', serial: 14, plantId: 'p' } }], [plant]);
    rememberFinds(storage, 'me', [{ topic: 'garden.terminal', payload: { plantId: 'p', trophy: { trophyId: 't' } } }], []);
    const finds = readFinds(storage, 'me');
    expect(finds).toEqual([{ recipeId: 'r', serial: 14, plantId: 'p', artId: 'brinewick', strikes: ['rain', 'lightning'], trophyId: 't' }]);
    expect(trophySerials(finds).get('t')).toBe(14);
    expect(recipeStrikes('Signature', finds[0])).toEqual(['rain', 'lightning']);
    expect(recipeStrikes('Stormline', finds[0])).toBeUndefined();
    expect(mergeFinds(finds, [], [])).toBe(finds);
    expect(readFinds(storage, 'other')).toEqual([]);
  });
});

describe('honest store', () => {
  const ids = storefront.map(entry => entry.id);
  it('hides everything the game cannot show yet and keeps launch offers + Season Pass', () => {
    for (const id of ['bs_gallery_4999', 'bs_arch_9999', 'bs_gal_4999', 'bs_petevo_4999', 'bs_wx_9999', 'bs_set_4999'] as const) {
      expect(isSold(id)).toBe(false);
      expect(ids).not.toContain(id);
    }
    expect(ids).toEqual(expect.arrayContaining([...starterIds, hatcheryBundleId, 'bs_season_1499']));
  });

  it('opens the Greenhouse Pass after one completed contract and keeps it open after the daily reset', () => {
    const profile = (completedToday: number, contracts?: number) => decodeCommerceProfile({
      id: 'me', guildId: null, greenhousePassUntilMs: null, seasonPassId: null, balances: { promoDewdrops: 0, purchasedDewdrops: 0 },
      dailyContracts: { completedToday, totalToday: 3 }, ...(contracts === undefined ? {} : { activity: { contracts } }),
    }).contractComplete;
    expect([profile(0), profile(1), profile(0, 0), profile(0, 1)]).toEqual([false, true, false, true]);
  });

  it('shows each Epic plant once and prefers an ID the player does not hold', () => {
    const options = epicSelectorOptions([]);
    expect(new Set(options.map(option => option.artId)).size).toBe(options.length);
    expect(options.every(option => !option.duplicate)).toBe(true);
    const next = epicSelectorOptions([{ speciesId: options[0]!.speciesId, rarity: 'epic' }]);
    expect(next[0]).toMatchObject({ artId: options[0]!.artId, duplicate: false });
    expect(next[0]!.speciesId).not.toBe(options[0]!.speciesId);
  });
});

it('asks for a shatter seed by plant and for a restock peek without one', async () => {
  expect(AD_PLACEMENTS).toEqual(expect.arrayContaining(['restock_peek', 'shatter_seed']));
  const bodies: unknown[] = [];
  const fetcher: HttpFetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)));
    return Response.json({ error: { code: 'NO', message: 'No.' } }, { status: 409 });
  };
  const ads = () => createRewardedAds(new ApiClient(new ServerClock(() => at), 'https://api.test', fetcher), memoryStorage(), () => 'tx', {
    testUnits: () => false, unavailableReason: () => undefined, present: vi.fn(),
  }, () => 'account', vi.fn());
  await ads().show('shatter_seed');
  expect(bodies).toEqual([]);
  await ads().show('shatter_seed', 'lost');
  await ads().show('restock_peek', 'ignored');
  expect(bodies).toEqual([{ placement: 'shatter_seed', plantId: 'lost' }, { placement: 'restock_peek' }]);
});

describe('companion perch', () => {
  it('reacts only to what the board already shows', () => {
    const calm = { heartbeat: [], frozen: [], shattered: 0, jackpot: false };
    expect(companionMood(undefined)).toBe('idle');
    expect(companionMood(calm)).toBe('idle');
    expect(companionMood({ ...calm, heartbeat: [2], shattered: 1 })).toBe('alert');
    expect(companionMood({ ...calm, shattered: 1, jackpot: true })).toBe('startled');
    expect(companionMood({ ...calm, jackpot: true })).toBe('delighted');
  });

  it('keeps the pet inside the canvas at every size', () => {
    for (const [width, height] of [[288, 152], [360, 420], [520, 700]] as const) for (const scale of [0.7, 1]) {
      const { left, top, size } = perchFrame(width, height, scale);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + size).toBeLessThanOrEqual(width);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top + size).toBeLessThanOrEqual(height);
    }
  });
});
