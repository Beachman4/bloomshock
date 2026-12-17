import { dailyStormForecast, FIRST_FRONT, hatchRoster, RAID } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { addFruit, enableRaidAccount, raidClock, seedSeason } from '../../server/test/raid-fixture';
import { createHarness } from '../../server/test/support';
import { loadConfig } from '../../server/src/config';
import { receiveRevenueCat } from '../../server/src/services/webhooks';
import { applyPostings, walletAccount } from '../../server/src/services/wallet';
import { chooseArchive, decodeArchived, decodeRankedStorm, placementsFromBoard, revealPractice } from '../src/daily/controller';
import { recordTutorialStep } from '../src/ftue/telemetry';
import { createLocalGarden, type GardenAction } from '../src/game/local-garden';
import { saveDemo } from '../src/game/persistence';
import { createGardenStore, selectEpicSelector, selectFirstFront, selectForecast, selectPrompt, selectSeeds, selectSuncoins, type GardenStore } from '../src/game/store';
import { ApiClient, record, type HttpFetch } from '../src/net/api';
import { attributionConsentKey, createInstallAttribution } from '../src/net/attribution';
import { createCosmeticsSync, decodeCosmetics } from '../src/net/cosmetics';
import { ServerClock } from '../src/net/clock';
import { createTelemetryDelivery, createTelemetryQueue } from '../src/net/telemetry';
import { memoryStorage, storageWithFallback } from '../src/platform/storage';
import { decodeAlmanac } from '../src/almanac/almanac';
import { decodeGardenStorm } from '../src/conservatory/cascade';
import { decodeSentDares } from '../src/conservatory/shatter';
import { epicSelectorOptions, redeemEpicSelector } from '../src/shop/epic-selector';
import { decodeBanner, decodeHatchReceipt } from '../src/hatchery/hatchery';
import { authenticatedReplayWorker } from '../src/replay/exporter';
import { decodeLatestReplay, replayOccupants } from '../src/replay/latest';
import * as raids from '../src/raid/service';

/** The tutorial claim can also grant First Front sprint seeds, which these flows do not touch. */
const ordinarySeeds = (state: GardenStore) => selectSeeds(state)?.filter(seed =>
  !FIRST_FRONT.seeds.some(sprint => sprint.growth_override_ms === seed.growthOverrideMs));

async function fixture(testerBuildToken?: string) {
  const h = await createHarness({ clock: raidClock(),
    ...(testerBuildToken ? { overrides: { config: loadConfig({ NODE_ENV: 'test', TESTER_BUILD_TOKEN: testerBuildToken }) } } : {}),
  });
  await seedSeason(h.deps);
  const loopback = process.env.BLOOM_TEST_LOOPBACK === '1' ? await h.app.listen({ host: '127.0.0.1', port: 0 }) : undefined;
  let wall = h.clock.now();
  let offset = -360;
  let offline = false;
  let losePath: string | undefined;
  let fail: { path: string; status: number } | undefined;
  let ids = 0;
  let failWrites = false;
  const calls: { path: string; body: string | undefined; key: string | null }[] = [];
  const fetcher: HttpFetch = async (url, init) => {
    const path = new URL(url).pathname;
    const body = typeof init.body === 'string' ? init.body : undefined;
    const requestHeaders = new Headers(init.headers);
    calls.push({ path, body, key: requestHeaders.get('Idempotency-Key') });
    if (offline) throw new Error('Offline');
    if (fail?.path === path) {
      const { status } = fail;
      fail = undefined;
      return Response.json({ error: { code: 'RETRY_LATER', message: 'Try again.' } }, { status });
    }
    if (loopback) {
      const response = await fetch(url, init);
      wall++;
      if (losePath === path) { await response.body?.cancel(); losePath = undefined; throw new Error('Response lost'); }
      return response;
    }
    const response = await h.app.inject({
      method: init.method as 'GET' | 'POST', url, headers: Object.fromEntries(requestHeaders),
      ...(body === undefined ? {} : { payload: body }),
    });
    wall++;
    if (losePath === path) { losePath = undefined; throw new Error('Response lost'); }
    const headers = new Headers();
    for (const [name, value] of Object.entries(response.headers)) if (typeof value === 'string') headers.set(name, value);
    return { headers, status: response.statusCode, ok: response.statusCode < 400, json: async () => JSON.parse(response.body) };
  };
  const deps = { now: () => wall, random: () => 0.25, id: () => `mobile-${String(++ids).padStart(32, '0')}`, utcOffsetMinutes: () => offset };
  const native = memoryStorage();
  const storage = storageWithFallback(() => ({ ...native, set(key, value) {
    if (failWrites) throw new Error('Simulated storage loss');
    native.set(key, value);
  } }));
  const client = () => new ApiClient(new ServerClock(deps.now), loopback ?? 'http://bloomshock.test', fetcher);
  const restart = (api = client(), queue?: ReturnType<typeof createTelemetryQueue>) => ({
    api, store: createGardenStore({
      api, deps, storage, ...(queue ? { enqueueTelemetry: (event, once) => queue.enqueue(event, 'server', once) } : {}),
    }),
  });
  const finishDemo = (inviterCode?: string) => {
    const demo = createLocalGarden(deps);
    saveDemo(storage, { ...demo, ftue: { ...demo.ftue, step: 'complete', choice: 'hold', ...(inviterCode ? { inviterCode } : {}) } });
  };
  return { h, calls, client, deps, finishDemo, restart, storage, setOffset: (value: number) => { offset = value; },
    setOffline: (value: boolean) => { offline = value; }, jumpWall: (ms: number) => { wall += ms; },
    lose: (path: string) => { losePath = path; }, fail: (path: string, status: number) => { fail = { path, status }; },
    failStorage: () => { failWrites = true; } };
}

describe('mobile against the Fastify memory server', () => {
  it('posts the consented install campaign after guest auth and before the first profile read', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      f.storage.set(attributionConsentKey, '1');
      const api = f.client();
      const install = createInstallAttribution({ api, storage: f.storage, provider: {
        readReferrer: async () => 'utm_campaign=Winter+Garden&utm_source=tiktok&utm_content=unshared',
      } });
      const store = createGardenStore({ api, storage: f.storage, deps: f.deps, syncInstallAttribution: install.sync });
      await store.getState().sync();
      await store.getState().sync();
      expect(f.calls.slice(0, 3).map(call => call.path)).toEqual(['/v1/auth/guest', '/v1/attribution/install', '/v1/me']);
      const campaignCalls = f.calls.filter(call => call.path === '/v1/attribution/install');
      expect(campaignCalls.map(call => JSON.parse(call.body!))).toEqual([{ cohortId: 'winter-garden', channel: 'tiktok' }]);
      expect(store.getState().server?.profile.cohortId).toBe('winter-garden');
    } finally { await f.h.close(); }
  });

  it('uses a server-confirmed tester identity on the same device without converting the production account', async () => {
    const marker = 'tester-marker-for-mobile-integration';
    const f = await fixture(marker);
    try {
      const deviceKey = 'same-physical-device'.padEnd(32, 'a');
      const tester = await f.client().guest(deviceKey, undefined, 0, { marker });
      const production = await f.client().guest(deviceKey, undefined, 0);
      expect(tester.internalTest).toBe(true);
      expect(production.internalTest).toBe(false);
      expect(tester.accountId).not.toBe(production.accountId);
      expect(await f.h.store.read(tx => tx.get('accounts', tester.accountId))).toMatchObject({ internal_test: true });
      expect(await f.h.store.read(tx => tx.get('accounts', production.accountId))).toMatchObject({ internal_test: false });
    } finally { await f.h.close(); }
  });

  it('retries account-scoped wing and perch changes after reconnect and restores them from the public profile', async () => {
    const f = await fixture();
    try {
      const api = f.client();
      const firstKey = 'cosmetics-first-device'.padEnd(32, 'a');
      const otherKey = 'cosmetics-other-device'.padEnd(32, 'b');
      const owner = await api.guest(firstKey);
      const pet = hatchRoster('launch')[0]!;
      await f.h.store.transaction(tx => tx.insert('pets', { account_id: owner.accountId, pet_id: pet,
        rarity: 'common', copies: 1, acquired_at: f.h.clock.now() }));
      await api.request('/v1/profile/handle', record, { method: 'POST', body: { handle: 'WingGardener' } });
      const selected = { activeWing: 'astral_vault', perchedPetId: pet } as const;
      const sync = createCosmeticsSync(f.storage, api);
      f.setOffline(true);
      await sync.change(owner.accountId, { activeWing: selected.activeWing });
      await sync.change(owner.accountId, { perchedPetId: selected.perchedPetId });
      const reopened = createCosmeticsSync(f.storage, api);
      expect(reopened.read(owner.accountId).pending).toEqual(selected);

      f.setOffline(false);
      const other = await api.guest(otherKey);
      const otherProfile = await api.request('/v1/me', decodeCosmetics);
      await reopened.sync(other.accountId, otherProfile);
      expect(reopened.read(other.accountId)).toEqual({ saved: { activeWing: null, perchedPetId: null }, pending: {} });
      await reopened.sync(owner.accountId);
      expect(reopened.read(owner.accountId).pending).toEqual(selected);

      await api.guest(firstKey);
      await reopened.sync(owner.accountId);
      expect(reopened.read(owner.accountId)).toEqual({ saved: selected, pending: {} });
      const fresh = createCosmeticsSync(memoryStorage(), api);
      await fresh.sync(owner.accountId, await api.request('/v1/me', decodeCosmetics));
      expect(fresh.read(owner.accountId).saved).toEqual(selected);
      expect(await api.request('/v1/public/dome/WingGardener', decodeCosmetics)).toEqual(selected);
      await fresh.change(owner.accountId, { perchedPetId: null });
      expect(await api.request('/v1/public/dome/WingGardener', decodeCosmetics)).toEqual({ ...selected, perchedPetId: null });
    } finally { await f.h.close(); }
  });

  it('applies a player cut without reading vine kinds and polls settlement', async () => {
    const f = await fixture();
    try {
      const attackerApi = f.client(), defenderApi = f.client();
      const attacker = await attackerApi.guest('mobile-attacker'.padEnd(32, '0'));
      const defender = await defenderApi.guest('mobile-defender'.padEnd(32, '0'));
      await enableRaidAccount(f.h.store, attacker, f.h.clock.now());
      await enableRaidAccount(f.h.store, defender, f.h.clock.now());
      const fruit = await addFruit(f.h.deps, defender);
      await defenderApi.request('/v1/raid/defense', record, { method: 'POST', body: { bedId: fruit.bed_id, trapSlot: 5 } });
      const raid = await attackerApi.request('/v1/raid/lock', raids.decodeRaid,
        { method: 'POST', body: { plantId: fruit.id }, idempotencyKey: 'mobile-attack' });
      f.h.clock.set(raid.commitAtMs!);
      const active = await attackerApi.request('/v1/raid/commit', raids.decodeRaid, { method: 'POST', body: { raidId: raid.id } });
      const cut = await raids.cutServerRaid(attackerApi, active, 0);
      expect(cut?.game).toMatchObject({ cuts: [0] });
      expect(cut).not.toHaveProperty('revealed');
      expect(active.game?.vines[0]).not.toHaveProperty('kind');
      f.h.clock.advance(RAID.miniGameSeconds * 1_000);
      const inbox = await attackerApi.request('/v1/raid/inbound', raids.decodeInbox);
      expect(raids.refreshRaid(cut!, inbox)).toMatchObject({ status: 'RESOLVED' });
      expect(await raids.cutServerRaid(attackerApi, cut!, 1)).toMatchObject({ status: 'RESOLVED' });
    } finally { await f.h.close(); }
  });

  it('uses integer server time and immediately restores local time on failover and wall-clock jumps', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { api, store } = f.restart();
      await store.getState().sync();
      expect(api.clock.now() % 1).toBe(0);
      expect(store.getState().mode).toBe('server');
      f.setOffline(true);
      for (const jump of [-10_000, 60_000]) {
        f.jumpWall(jump);
        await store.getState().sync();
        expect(store.getState().nowMs).toBe(f.deps.now());
        expect(() => selectForecast(store.getState())).not.toThrow();
        expect(() => selectPrompt(store.getState())).not.toThrow();
      }
      f.setOffline(false);
      await store.getState().sync();
      expect(store.getState().mode).toBe('server');
      expect(Number.isInteger(store.getState().nowMs)).toBe(true);
    } finally { await f.h.close(); }
  });

  it('drops a server-rejected inviter and tells the player while claiming exactly once', async () => {
    const f = await fixture();
    try {
      f.finishDemo('bad-replay-code');
      const { store } = f.restart();
      await store.getState().sync();
      expect(store.getState().mode).toBe('server');
      expect(store.getState().demo.ftue.inviterCode).toBeUndefined();
      expect(store.getState().error).toMatch(/invite.*tutorial rewards/i);
      expect(selectSuncoins(store.getState())).toBe(600);
      expect(f.calls.filter(x => x.path === '/v1/ftue/claim')).toHaveLength(2);
      const restarted = f.restart().store;
      await restarted.getState().sync();
      expect(f.calls.filter(x => x.path === '/v1/ftue/claim')).toHaveLength(2);
      expect(selectSuncoins(restarted.getState())).toBe(600);
    } finally { await f.h.close(); }
  });

  it('replays only tutorial welcome plants after a lost response and restart', async () => {
    const f = await fixture();
    try {
      f.setOffline(true);
      const queue = createTelemetryQueue(f.storage);
      const { store } = f.restart(f.client(), queue);
      const demo = store.getState().demo;
      recordTutorialStep(f.storage, demo.userId, 'plant', demo.createdAtMs, demo.createdAtMs);
      const dispatch = (action: GardenAction) => store.getState().dispatch(action);
      await dispatch({ type: 'ftue', action: { kind: 'plant' } });
      await dispatch({ type: 'ftue', action: { kind: 'first_storm' } });
      await dispatch({ type: 'ftue', action: { kind: 'lightning' } });
      await dispatch({ type: 'ftue', action: { kind: 'blood_moon' } });
      await dispatch({ type: 'ftue', action: { kind: 'siren_choice', choice: 'hold' } });
      await dispatch({ type: 'ftue', action: { kind: 'aurora' } });
      await dispatch({ type: 'ftue', action: { kind: 'harvest' } });
      await dispatch({ type: 'ftue', action: { kind: 'north_wing' } });
      await dispatch({ type: 'ftue', action: { kind: 'start_raid' } });
      await dispatch({ type: 'ftue', action: { kind: 'leave_raid' } });
      f.jumpWall(4_000);
      await dispatch({ type: 'ftue', action: { kind: 'claim_consignment' } });
      for (const seed of selectSeeds(store.getState()) ?? []) await dispatch({ type: 'plant', seedId: seed.id, bed: seed.growthOverrideMs ? 4 : 3 });
      await dispatch({ type: 'ftue', action: { kind: 'complete' } });
      await store.getState().sync();
      expect(queue.snapshot()).toEqual([]);
      f.setOffline(false);
      f.lose('/v1/garden/plant');
      await store.getState().sync();
      const restoredQueue = createTelemetryQueue(f.storage);
      const { api, store: restarted } = f.restart(f.client(), restoredQueue);
      await restarted.getState().sync();
      expect(selectSuncoins(restarted.getState())).toBe(600);
      expect(ordinarySeeds(restarted.getState())).toEqual([]);
      const garden = restarted.getState().server?.snapshot.garden;
      const welcomeBeds = garden?.beds.filter(bed => bed.number >= 3).map(bed => bed.bedId);
      const planted = garden?.plants.filter(plant => welcomeBeds?.includes(plant.bedId));
      expect(planted).toHaveLength(2);
      expect(planted?.map(plant => plant.rarity).sort()).toEqual(['common', 'mythic']);
      const plants = f.calls.filter(x => x.path === '/v1/garden/plant');
      expect(plants).toHaveLength(3);
      expect(plants[0]).toEqual(plants[1]);
      const account = api.authenticatedAccountId;
      expect(restoredQueue.snapshot(account)).toMatchObject([
        { event: 'tutorial_step', account_id: account, properties: { step: 0 } },
        { event: 'tutorial_step', account_id: account, properties: { step: 14 } },
        { event: 'tutorial_completed', account_id: account, properties: { duration_ms: 4_000 } },
      ]);
      const delivery = createTelemetryDelivery(restoredQueue, api, () => api.authenticatedAccountId, f.deps.now);
      await delivery.flush(true);
      expect(restoredQueue.snapshot()).toEqual([]);
      const emitted = await f.h.store.read(reader => reader.find('telemetry_events', { account_id: account! }));
      expect(emitted.filter(event => event.event === 'tutorial_step')).toHaveLength(2);
      expect(emitted.filter(event => event.event === 'tutorial_completed')).toHaveLength(1);
    } finally { await f.h.close(); }
  });

  it('recovers a lost live seed purchase with the original body and key', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { store } = f.restart();
      await store.getState().sync();
      const shop = store.getState().server!.shop!;
      const slot = shop.slots[0]!;
      f.lose('/v1/shop/buy');
      await expect(store.getState().dispatch({ type: 'buySeed', epochId: shop.shopEpochId, slot: slot.slot }, 'test-buy')).rejects.toThrow();
      const next = f.restart().store;
      await next.getState().sync();
      expect(selectSuncoins(next.getState())).toBe(600 - slot.price);
      expect(ordinarySeeds(next.getState())).toHaveLength(3);
      const purchases = f.calls.filter(x => x.path === '/v1/shop/buy');
      expect(purchases).toHaveLength(2);
      expect(purchases[0]).toEqual(purchases[1]);
    } finally { await f.h.close(); }
  });

  it('reports timezone changes without invoking push registration', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { store } = f.restart();
      await store.getState().sync();
      expect(store.getState().server?.profile.quietHours.utcOffsetMinutes).toBe(-360);
      f.setOffset(-300);
      await store.getState().sync();
      expect(f.calls.filter(x => x.path === '/v1/auth/guest').map(x => JSON.parse(x.body ?? '{}').utcOffsetMinutes)).toEqual([-360, -300]);
      expect(store.getState().server?.profile.utcOffsetMinutes).toBe(-300);
      expect(f.calls.some(x => x.path.startsWith('/v1/push/device'))).toBe(false);
    } finally { await f.h.close(); }
  });

  it.each([401, 408, 425, 429, 503])('reconciles an unchanged purchase after HTTP %s', async status => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { store } = f.restart();
      await store.getState().sync();
      const quote = store.getState().server!.shop!;
      const slot = quote.slots[0]!;
      f.fail('/v1/shop/buy', status);
      await expect(store.getState().dispatch({ type: 'buySeed', epochId: quote.shopEpochId, slot: slot.slot }, 'transient')).rejects.toMatchObject({ status });
      const next = f.restart().store;
      await next.getState().sync();
      expect(selectSuncoins(next.getState())).toBe(600 - slot.price);
      const attempts = f.calls.filter(x => x.path === '/v1/shop/buy');
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toEqual(attempts[1]);
    } finally { await f.h.close(); }
  });

  it('fetches fresh disclosures for both targets and balance after a paid hatch', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { api, store } = f.restart();
      await store.getState().sync();
      const accountId = store.getState().server!.accountId;
      await f.h.store.transaction(tx => applyPostings(tx, { txId: 'mobile-tickets', nowMs: f.h.clock.now(), reason: 'test' }, [
        { account: walletAccount(accountId), currency: 'hatch_ticket', delta: 1 },
        { account: 'system:test', currency: 'hatch_ticket', delta: -1 },
      ]));
      const [target, other] = hatchRoster('launch').filter(id => id.startsWith('pet_m_'));
      const disclose = (id: string) => api.request(`/v1/gacha/disclosures?target=${id}`, decodeBanner);
      const before = await disclose(target!);
      const alternate = await disclose(other!);
      const receipt = await api.request('/v1/gacha/pull', decodeHatchReceipt, { method: 'POST', body: {
        target, count: 1, probTableVersion: before.probTableVersion, rosterVersion: before.rosterVersion,
      } });
      expect(receipt.pulls).toHaveLength(1);
      const [fresh, freshAlternate] = await Promise.all([disclose(target!), disclose(other!), store.getState().sync()]);
      if (fresh.locked || freshAlternate.locked || alternate.locked || before.locked) throw new Error('Expected open banners.');
      expect(fresh.c).toBe(receipt.c);
      expect(freshAlternate.c).toBe(receipt.c);
      expect(alternate.c).toBe(before.c);
      expect(store.getState().server?.profile.balances.hatchTickets).toBe(0);
    } finally { await f.h.close(); }
  });

  it('uses the archive seed and recovers ranked pieces after the placement response is lost', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { api, store } = f.restart();
      await store.getState().sync();
      await api.request('/v1/profile/handle', record, { method: 'POST', body: { handle: 'MobileRanked' } });
      const archive = await api.request('/v1/daily-storm/yesterday', decodeArchived);
      expect(archive.day).not.toBe(archive.dayNumber);
      expect(chooseArchive([archive], archive.dayNumber)).toEqual(archive);
      expect(chooseArchive([archive], archive.dayNumber + 1)).toBeUndefined();
      expect(revealPractice(archive.day, archive.seed, f.h.clock.now()).forecast).toEqual(dailyStormForecast(archive.seed));
      const revealed = await api.request('/v1/daily-storm/reveal', decodeRankedStorm, {
        method: 'POST', body: { mode: 'ranked', entryTicket: archive.entryTicket },
      });
      const placements = [{ pieceId: 'flora-5', cell: 0 }, { pieceId: 'copper_reed-1', cell: 2, redirect: 'W' }];
      f.lose('/v1/daily-storm/placement');
      await expect(api.request('/v1/daily-storm/placement', decodeRankedStorm, { method: 'POST',
        body: { attemptId: revealed.attemptId, placements } })).rejects.toThrow('Can’t reach Bloomshock');
      const recovered = await api.request(`/v1/daily-storm/attempt?attemptId=${revealed.attemptId}`, decodeRankedStorm);
      expect(placementsFromBoard(recovered.board)).toEqual(placements);
      expect(await api.request('/v1/daily-storm/submit', decodeRankedStorm, {
        method: 'POST', body: { attemptId: revealed.attemptId },
      })).toMatchObject({ phase: 'submitted' });
    } finally { await f.h.close(); }
  });

  it('reports an unavailable replay worker against the current server', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { api, store } = f.restart();
      await store.getState().sync();
      expect(await authenticatedReplayWorker(api).capabilities()).toMatchObject({ available: false });
      expect(f.calls.some(call => call.path === '/v1/replays/export/capabilities')).toBe(true);
      expect(f.calls.some(call => call.path === '/v1/replays/export')).toBe(false);
    } finally { await f.h.close(); }
  });

  it('refuses to dispatch a spend when writing the durable intent fails', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { store } = f.restart();
      await store.getState().sync();
      const stock = store.getState().server!.shop!;
      f.failStorage();
      await expect(store.getState().dispatch({ type: 'buySeed', epochId: stock.shopEpochId, slot: stock.slots[0]!.slot }))
        .rejects.toThrow('Can’t save to your device');
      expect(f.calls.some(call => call.path === '/v1/shop/buy')).toBe(false);
      expect(selectSuncoins(store.getState())).toBe(600);
    } finally { await f.h.close(); }
  });

  it('exposes Starter eligibility from the first server-confirmed post-FTUE harvest', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { store } = f.restart();
      await store.getState().sync();
      expect(store.getState().server?.firstHarvestAtMs).toBeUndefined();
      const plant = store.getState().server!.snapshot.garden.plants[0]!;
      f.h.clock.set(Math.max(plant.readyAtMs, f.h.clock.now()));
      await store.getState().dispatch({ type: 'harvest', plantId: plant.plantId });
      expect(store.getState().server?.firstHarvestAtMs).toBe(f.h.clock.now());
    } finally { await f.h.close(); }
  });

  it('plays First Front against the real server: plant, wait, fire, and reject a stale hand', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { store, api } = f.restart();
      await store.getState().sync();
      const front = selectFirstFront(store.getState())!;
      expect(front).toMatchObject({ active: true, handRevision: 0, remaining: FIRST_FRONT.deck.length });
      const pick = { type: 'fireFirstFront', jarIndex: 0, handRevision: 0, wind: 'W' } as const;
      f.h.clock.advance(FIRST_FRONT.fastIntervalMs);
      await expect(store.getState().dispatch(pick)).rejects.toMatchObject({ code: 'NO_ELIGIBLE_STRIKES' });
      expect(selectFirstFront(store.getState())).toMatchObject({ handRevision: 0, remaining: FIRST_FRONT.deck.length });
      const { garden } = store.getState().server!.snapshot;
      const open = garden.beds.find(bed => !garden.plants.some(plant => plant.bedId === bed.bedId || plant.cells.includes(bed.cell)))!;
      const sprint = selectSeeds(store.getState())!.find(seed => seed.provenance === 'first_front' && seed.rarity === 'common')!;
      await store.getState().dispatch({ type: 'plant', seedId: sprint.id, bed: open.number });
      f.h.clock.advance(sprint.growthOverrideMs! + FIRST_FRONT.fastIntervalMs);
      const receipt = await store.getState().dispatch(pick);
      const storm = decodeGardenStorm(receipt?.storm)!;
      expect(storm).toMatchObject({ weather: front.hand[0], wind: 'W' });
      expect(storm.beats.some(beat => beat.kind === 'resolution')).toBe(true);
      const replay = await api.request('/v1/garden/replays/latest', decodeLatestReplay);
      expect(replay).toMatchObject({ stormId: storm.stormId, weather: storm.weather, beats: storm.beats });
      expect(replayOccupants(replay!)).toMatchObject([{ strikes: [] }]);
      expect(store.getState().server!.snapshot.events.some(event => record(event.payload)?.stormId === storm.stormId)).toBe(true);
      expect(selectFirstFront(store.getState())).toMatchObject({ handRevision: 1, remaining: FIRST_FRONT.deck.length - 1 });
      expect(JSON.parse(f.calls.find(call => call.path === '/v1/garden/first-front/fire')!.body!)).toMatchObject({ jarIndex: 0, handRevision: 0, wind: 'W' });
      await expect(store.getState().dispatch(pick)).rejects.toMatchObject({ code: 'STALE_HAND' });
      expect(await api.request('/v1/almanac', decodeAlmanac)).toMatchObject({ discoveries: [] });
      expect(await api.request('/v1/garden/dares', decodeSentDares)).toEqual([]);
    } finally { await f.h.close(); }
  });

  it('redeems an Epic Selector token for the plant the player picked', async () => {
    const f = await fixture();
    try {
      f.finishDemo();
      const { store, api } = f.restart();
      await store.getState().sync();
      const now = f.h.clock.now();
      await receiveRevenueCat(f.h.deps, { id: 'starter', type: 'NON_RENEWING_PURCHASE', store: 'PLAY_STORE', environment: 'PRODUCTION',
        app_user_id: store.getState().server!.accountId, product_id: 'bs_starter_299', transaction_id: 'order', purchased_at_ms: now,
        event_timestamp_ms: now }, {});
      await store.getState().sync();
      const token = selectEpicSelector(store.getState())!;
      const choice = epicSelectorOptions(selectSeeds(store.getState()) ?? [])[0]!;
      const result = await redeemEpicSelector(api, token, choice.speciesId);
      expect(result).toMatchObject({ speciesId: choice.speciesId, duplicateDust: 0 });
      await store.getState().sync();
      expect(selectSeeds(store.getState())?.find(seed => seed.id === result.seedId)).toMatchObject({ rarity: 'epic', speciesId: choice.speciesId });
      expect(selectEpicSelector(store.getState())).toBeUndefined();
    } finally { await f.h.close(); }
  });
});
