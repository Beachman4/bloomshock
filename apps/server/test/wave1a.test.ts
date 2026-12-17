import { FIRST_FRONT, offlineStream, RAID, STORM_RACK, utcDay } from '@bloomshock/engine';
import type { GardenStormPayload, Weather } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { addBed } from '../src/services/accounts.js';
import { weatherEpochId, weatherEpochMs } from '../src/services/weather.js';
import { addFruit, idKey, raidClock, seedSeason, testDay } from './raid-fixture.js';
import { createHarness, type Guest } from './support.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;

function client(h: Harness, who: Guest) {
  const post = (path: string, payload: object = {}, key = h.deps.ids.next()) =>
    h.authed(who, { method: 'POST', url: '/v1/' + path, headers: idKey(key), payload });
  const sync = async () => {
    const response = await h.authed(who, { method: 'GET', url: '/v1/sync/delta' });
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  };
  return { post, sync };
}

async function epoch(h: Harness, at: number, weather: Weather, seed = 'a'.repeat(64)) {
  const id = weatherEpochId(at);
  await h.store.transaction(tx => tx.insert('weather_epochs', {
    id, starts_at: id * weatherEpochMs, epoch_seed: seed, weather, wind: 'N',
  }));
}

describe.each(['memory', 'pglite'] as const)('Wave 1A on %s', store => {
  it('serializes the private hand, protects a ready Welcome Mythic and ends only the onboarding shield', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const who = await h.guest();
      const { accountId } = who;
      const { post, sync } = client(h, who);
      const now = h.clock.now();
      await epoch(h, now, 'rain');
      await h.store.transaction(tx => tx.update('accounts', accountId, { immunity_until: now + 2 * testDay }));
      await post('profile/handle', { handle: 'CloudGrower' });
      const claim = (await post('ftue/claim')).json();
      expect((await post('ftue/claim')).json()).toEqual(claim);
      const { garden } = await sync();
      expect(garden.beds).toHaveLength(4);
      expect(garden.plants).toHaveLength(1);
      expect(garden.firstFront).toMatchObject({
        hand: ['rain', 'lightning', 'frost'], remaining: 12, handRevision: 0, nextJarAtMs: now + 25_000,
      });
      expect(garden.firstFront).not.toHaveProperty('deck');
      const view = await h.authed(who, { method: 'GET', url: '/v1/garden/first-front' });
      expect(view.json()).toEqual({ firstFront: garden.firstFront });
      expect(await h.store.read(tx => tx.get('accounts', accountId))).toMatchObject({
        onboarding_immunity_until: now + testDay, immunity_until: now + 2 * testDay,
      });
      expect((await post('daily-storm/reveal')).json().error.code).toBe('DAILY_STORM_LOCKED');
      expect((await post('garden/bottle-storm', { action: 'capture' })).json().error.code).toBe('FIRST_FRONT_ACTIVE');
      const seeds = await h.store.read(tx => tx.find('seed_inventory', { account_id: accountId, provenance: 'first_front' },
        { orderBy: [['id', 'asc']] }));
      expect(seeds).toMatchObject(FIRST_FRONT.seeds);
      const plant = async (seedId: string, bed: number) => {
        const response = await post('garden/plant', { seedId, bedId: accountId + ':bed:0' + bed });
        expect(response.statusCode, response.body).toBe(200);
        return response.json<{ plantId: string }>().plantId;
      };
      const sprint = await plant(seeds[1]!.id, 1);
      const mythic = await plant(claim.welcomeMythicSeedId, 3);
      const heavy = await plant(seeds[5]!.id, 4);
      const row = await h.store.read(tx => tx.get('plants', sprint));
      expect(row).toMatchObject({ base_value: 14, bound: true, no_fracture_drop: true, ready_at: now + 20_000 });
      expect(row!.weight_grams).toBeGreaterThanOrEqual(10_000);
      expect((await h.store.read(tx => tx.get('plants', heavy)))!.weight_grams).toBeGreaterThanOrEqual(50_000);
      // A wet, mature Mythic directly behind the Sprint is also a possible conducted arc target.
      await h.store.transaction(tx => tx.update('plants', mythic, { ready_at: now, strikes: ['rain'], checks_used: 1 }));
      const fire = (handRevision: number, key = h.deps.ids.next(), discard = false) =>
        post('garden/first-front/fire', { handRevision, jarIndex: 0, wind: 'N', ...(discard ? { discard: true } : {}) }, key);
      expect((await fire(0)).json().error.code).toBe('JAR_COOLDOWN');
      h.clock.advance(25_000);
      const [first, repeat, stale] = await Promise.all([fire(0, 'one'), fire(0, 'one'), fire(0, 'two')]);
      expect(first.statusCode, first.body).toBe(200);
      expect(repeat.json()).toEqual(first.json());
      expect(stale.json().error.code).toBe('STALE_HAND');
      expect(first.json().firstFront).toMatchObject({ hand: ['lightning', 'frost', 'blood_moon'], handRevision: 1 });
      expect(first.body).not.toMatch(/weight|appraisal|candidate|revealedGain|draw_index/i);
      const seen = await sync();
      expect(seen.garden.plants.find((p: { plantId: string }) => p.plantId === sprint)).not.toHaveProperty('weightGrams');
      expect(seen.events.filter((e: { topic: string }) => e.topic === 'garden.storm')).toMatchObject([{ payload: first.json().storm }]);
      h.clock.advance(25_000);
      const second = await fire(1);
      expect(second.json().storm.beats.at(-1)).toMatchObject({ phase: 7, outcome: 'accepted', revealedGain: expect.any(Number) });
      const revealed = (await sync()).garden.plants.find((p: { plantId: string }) => p.plantId === sprint);
      expect(revealed.weightGrams).toBe(row!.weight_grams);
      for (let revision = 2; revision < FIRST_FRONT.deck.length; revision++) {
        const delay = revision < FIRST_FRONT.fastJars ? 25_000 : 60_000;
        h.clock.advance(delay - 1);
        expect((await fire(revision)).json().error.code).toBe('JAR_COOLDOWN');
        h.clock.advance(1);
        const initial = await fire(revision);
        if (initial.statusCode !== 200) expect(initial.json().error.code).toBe('NO_ELIGIBLE_STRIKES');
        const fired = initial.statusCode === 200 ? initial : await fire(revision, undefined, true);
        expect(fired.statusCode, fired.body).toBe(200);
        expect(fired.json().storm.weather).toBe(FIRST_FRONT.deck[revision]);
      }
      expect(await h.store.read(tx => tx.get('plants', mythic))).toMatchObject({ strikes: ['rain'], checks_used: 1 });
      expect(await h.store.read(tx => tx.get('first_front', accountId))).toMatchObject({
        hand: [], draw_index: 12, hand_revision: 12, completed_at: h.clock.now(),
      });
      expect(await h.store.read(tx => tx.get('accounts', accountId))).toMatchObject({
        onboarding_immunity_until: null, immunity_until: now + 2 * testDay,
      });
      expect((await fire(12)).statusCode).toBe(409);
      expect((await post('daily-storm/reveal')).statusCode).toBe(200);
      expect((await post('daily-storm/reveal')).json().error.code).toBe('ATTEMPT_UNAVAILABLE');
      expect((await post('garden/bottle-storm', { action: 'capture' })).statusCode).toBe(200);
    } finally { await h.close(); }
  }, 30_000);

  it('preserves a jar until a Sprint Seed can be struck on the tutorial exit board and saves the private replay', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const who = await h.guest();
      const other = await h.guest();
      const { post, sync } = client(h, who);
      await epoch(h, h.clock.now(), 'clear');
      const claim = (await post('ftue/claim')).json();
      const plant = (seedId: string, bed: number) => post('garden/plant', { seedId, bedId: who.accountId + ':bed:0' + bed });
      expect((await plant(claim.welcomeMythicSeedId, 3)).statusCode).toBe(200);
      expect((await plant(claim.acceleratedSproutSeedId, 4)).statusCode).toBe(200);
      h.clock.advance(25_000);
      const fire = (index: number, discard = false, handRevision = 0) => post('garden/first-front/fire', {
        handRevision, jarIndex: index, wind: 'N', ...(discard ? { discard: true } : {}),
      });
      const latest = (player = who) => h.authed(player, { method: 'GET', url: '/v1/garden/replays/latest' });
      for (let jar = 0; jar < 3; jar++) expect((await fire(jar)).json().error.code).toBe('NO_ELIGIBLE_STRIKES');
      const empty = await sync();
      expect(empty.garden).toMatchObject({ rows: 2, columns: 2, firstFront: { handRevision: 0, remaining: 12 } });
      expect((await latest()).json()).toEqual({ replay: null });
      const sprint = empty.inventory.seeds.find((seed: { source: string }) => seed.source === 'first_front');
      const planted = await plant(sprint.seedId, 1);
      expect(planted.statusCode, planted.body).toBe(200);
      h.clock.advance(20_000);
      const fired = await fire(0);
      expect(fired.statusCode, fired.body).toBe(200);
      expect(fired.json().storm.beats).toContainEqual(expect.objectContaining({ kind: 'resolution', outcome: 'accepted' }));
      const saved = await latest();
      expect(saved.json()).toMatchObject({ replay: { ...fired.json().storm,
        preStormSnapshots: [{ plantId: planted.json().plantId, strikes: [] }] } });
      expect(saved.body).not.toMatch(/epochSeed|epoch_seed|weightGrams|candidate/);
      expect((await latest(other)).json()).toEqual({ replay: null });
      h.clock.advance(25_000);
      const discarded = await fire(0, true, 1);
      expect(discarded.json()).toMatchObject({ firstFront: { handRevision: 2, remaining: 10 }, storm: { beats: [] } });
      expect((await latest()).json()).toEqual(saved.json());
    } finally { await h.close(); }
  }, 30_000);

  it('does not reserve a rack behind First Front across UTC midnight', async () => {
    const clock = raidClock();
    clock.set((utcDay(clock.now()) + 1) * testDay - 5 * weatherEpochMs);
    const h = await createHarness({ store, clock });
    try {
      const who = await h.guest();
      const { post, sync } = client(h, who);
      await epoch(h, clock.now(), 'clear');
      await post('ftue/claim');
      await sync();
      for (const weather of ['rain', 'lightning', 'frost', 'blood_moon', 'aurora'] as const) {
        clock.advance(weatherEpochMs);
        await epoch(h, clock.now(), weather);
        if (weather === 'blood_moon') expect((await sync()).garden.stormRacks).toEqual([]);
      }
      expect((await sync()).garden).toMatchObject({ firstFront: { active: true }, stormRacks: [] });
      expect(await h.store.read(tx => tx.find('storm_racks', { account_id: who.accountId }))).toEqual([]);
    } finally { await h.close(); }
  }, 30_000);

  it('runs live species passives against the authoritative open garden', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const who = await h.guest();
      const { post, sync } = client(h, who);
      await epoch(h, h.clock.now(), 'clear');
      await post('ftue/claim');
      const thistle = await addFruit(h.deps, who, { species_id: 'sp_rare_01', rarity: 'rare', strikes: [], checks_used: 0 });
      expect(thistle.bed_id).toBe(who.accountId + ':bed:01');
      const back = await addFruit(h.deps, who, { species_id: 'brinewick', rarity: 'common', strikes: [], checks_used: 0 });
      expect(back.bed_id).toBe(who.accountId + ':bed:03');
      const frostAt = h.clock.now() + weatherEpochMs;
      await epoch(h, frostAt, 'frost');
      h.clock.set(frostAt - 1_000);
      await sync();
      h.clock.set(frostAt);
      const live = await sync();
      const storm = live.events.find((event: { topic: string }) => event.topic === 'garden.storm').payload as GardenStormPayload;
      const cells = storm.beats.flatMap(beat => beat.kind === 'resolution' ? [beat.cell] : []);
      expect(cells).toContain(0);
      expect(cells).not.toContain(2);
      expect(await h.store.read(tx => tx.get('plants', back.id))).toMatchObject({ strikes: [], checks_used: 0 });
    } finally { await h.close(); }
  }, 30_000);

  it('expires at 24 hours, preserving the handle requirement for ranked play', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const { post } = client(h, await h.guest());
      await post('ftue/claim');
      h.clock.advance(FIRST_FRONT.expiryMs);
      expect((await post('daily-storm/reveal')).json().error.code).toBe('HANDLE_REQUIRED');
      await post('profile/handle', { handle: 'StormKeeper' });
      expect((await post('daily-storm/reveal')).statusCode).toBe(200);
      const expired = await post('garden/first-front/fire', { handRevision: 0, jarIndex: 0, wind: 'E' });
      expect(expired.json().error.code).toBe('FIRST_FRONT_ENDED');
    } finally { await h.close(); }
  }, 30_000);

  it('reserves missed storms exactly once, consumes a chosen jar and caps returns per UTC day', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const who = await h.guest();
      const { post, sync } = client(h, who);
      await epoch(h, h.clock.now(), 'clear');
      await post('ftue/claim');
      const initial = await sync();
      const sprint = initial.inventory.seeds.find((seed: { source: string }) => seed.source === 'first_front');
      const planted = await post('garden/plant', { seedId: sprint.seedId, bedId: who.accountId + ':bed:01' });
      await h.store.transaction(tx => tx.update('first_front', who.accountId, {
        hand: [], draw_index: FIRST_FRONT.deck.length, hand_revision: FIRST_FRONT.deck.length, completed_at: h.clock.now(),
      }));
      const day = utcDay(h.clock.now());
      const away = async (weather: Weather[]) => {
        for (const type of weather) {
          h.clock.advance(weatherEpochMs);
          await epoch(h, h.clock.now(), type);
        }
        return sync();
      };
      const returned = await away(['clear', 'aurora', 'lightning', 'frost']);
      const racks = [{ day, rackNumber: 1, jars: ['aurora', 'lightning', 'frost'], handRevision: 0 }];
      expect(returned.garden.stormRacks).toEqual(racks);
      expect((await sync()).garden.stormRacks).toEqual(racks);
      expect(returned.events.some((e: { topic: string }) => e.topic === 'garden.strike')).toBe(false);
      const fire = (handRevision: number, jarIndex: number, key = h.deps.ids.next()) =>
        post('garden/storm-rack/fire', { day, rackNumber: 1, handRevision, jarIndex, wind: 'N', discard: true }, key);
      const first = await fire(0, 1, 'bolt');
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json()).toMatchObject({ storm: { source: 'jar', weather: 'lightning' },
        stormRack: { jars: ['aurora', 'frost'], handRevision: 1 } });
      expect((await fire(0, 1, 'bolt')).json()).toEqual(first.json());
      expect((await fire(0, 1)).json().error.code).toBe('STALE_HAND');
      expect((await fire(1, 1)).statusCode).toBe(200);
      expect((await fire(2, 0)).statusCode).toBe(200);
      expect((await sync()).garden.stormRacks).toEqual([]);
      for (let index = 0; index < 3; index++) await away(['rain', 'frost', 'blood_moon']);
      const stored = await h.store.read(tx => tx.find('storm_racks', { account_id: who.accountId, day }));
      expect(stored).toHaveLength(STORM_RACK.racksPerUtcDay);
      expect(new Set(stored.flatMap(row => row.epoch_ids)).size).toBe(9);
      expect(await h.store.read(tx => tx.get('plants', planted.json().plantId))).toMatchObject({ strikes: [], checks_used: 0 });
      h.clock.advance(testDay);
      const later = await sync();
      expect(later.garden.stormRacks).toHaveLength(1);
      expect(later.garden.stormRacks[0].jars).toHaveLength(5);
      expect((await fire(3, 0)).statusCode).toBe(409);
    } finally { await h.close(); }
  }, 30_000);

  it('keeps every jar and the hand revision on an empty returning board unless explicitly discarded', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const who = await h.guest();
      const { post, sync } = client(h, who);
      await epoch(h, h.clock.now(), 'clear');
      await post('ftue/claim');
      const { garden } = await sync();
      expect((await post('garden/harvest', { plantId: garden.plants[0].plantId })).statusCode).toBe(200);
      await h.store.transaction(tx => tx.update('first_front', who.accountId, {
        hand: [], draw_index: FIRST_FRONT.deck.length, hand_revision: FIRST_FRONT.deck.length, completed_at: h.clock.now(),
      }));
      for (const weather of ['clear', 'aurora', 'lightning', 'frost'] as const) {
        h.clock.advance(weatherEpochMs);
        await epoch(h, h.clock.now(), weather);
      }
      const day = utcDay(h.clock.now());
      const rack = { day, rackNumber: 1, jars: ['aurora', 'lightning', 'frost'], handRevision: 0 };
      expect((await sync()).garden).toMatchObject({ plants: [], stormRacks: [rack] });
      const input = { day, rackNumber: 1, handRevision: 0, jarIndex: 0, wind: 'N' };
      const rejected = await post('garden/storm-rack/fire', input);
      expect(rejected.statusCode, rejected.body).toBe(409);
      expect(rejected.json()).toMatchObject({ error: { code: 'NO_ELIGIBLE_STRIKES' } });
      expect((await sync()).garden.stormRacks).toEqual([rack]);
      const discarded = await post('garden/storm-rack/fire', { ...input, discard: true });
      expect(discarded.statusCode, discarded.body).toBe(200);
      expect(discarded.json()).toMatchObject({ storm: { beats: [] }, stormRack: { handRevision: 1, jars: ['lightning', 'frost'] } });
    } finally { await h.close(); }
  }, 30_000);
  it('keeps all seven phases together when fern rain conducts lightning to a wet neighbor', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const who = await h.guest();
      const { sync } = client(h, who);
      const [starter] = await h.store.read(tx => tx.find('plants', { account_id: who.accountId }));
      await h.store.transaction(async tx => {
        await tx.update('plants', starter!.id, { strikes: [], checks_used: 0 });
        for (let number = 3; number <= 5; number++) await addBed(tx, who.accountId, number, h.clock.now());
      });
      const empty = { strikes: [], checks_used: 0, good_reactions: 0 };
      await addFruit(h.deps, who, { ...empty, kind: 'mist_fern' });
      await addFruit(h.deps, who, { ...empty, kind: 'canopy' });
      await addFruit(h.deps, who, { ...empty, strikes: ['rain'], checks_used: 1 });
      await epoch(h, h.clock.now(), 'clear');
      h.clock.advance(weatherEpochMs - 1);
      await sync();
      h.clock.advance(1);
      await epoch(h, h.clock.now(), 'lightning');
      const { events } = await sync();
      const storms = events.filter((event: { topic: string }) => event.topic === 'garden.storm');
      expect(storms).toHaveLength(1);
      const storm: GardenStormPayload = storms[0].payload;
      expect([...new Set(storm.beats.map(beat => beat.phase))]).toEqual([1, 2, 3, 4, 5, 6, 7]);
      expect(events.filter((event: { topic: string }) => event.topic === 'garden.strike')).toHaveLength(3);
    } finally { await h.close(); }
  }, 30_000);

  it.each([false, true])('publishes one private online cascade with a revealed shatter = %s', async revealed => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const owner = await h.guest();
      const spectator = await h.guest();
      const { sync } = client(h, owner);
      const [plant] = await h.store.read(tx => tx.find('plants', { account_id: owner.accountId }));
      const strikes = revealed ? ['rain', 'frost'] as const : ['frost'] as const;
      await h.store.transaction(tx => tx.update('plants', plant!.id, {
        strikes, checks_used: strikes.length, weight_grams: 87_654,
      }));
      await epoch(h, h.clock.now(), 'clear');
      const at = h.clock.now() + weatherEpochMs;
      let i = 0, seed: string;
      do { seed = (++i).toString(16).padStart(64, '0'); }
      while (offlineStream(seed, owner.accountId, 1, plant!.id).nextDouble() >= .15);
      await epoch(h, at, 'lightning', seed);
      h.clock.set(at - 1);
      const before = await sync();
      h.clock.set(at);
      const after = await sync();
      const storms = after.events.filter((event: { topic: string }) => event.topic === 'garden.storm');
      expect(storms).toHaveLength(1);
      const payload: GardenStormPayload = storms[0].payload;
      expect(payload).toMatchObject({
        version: 2, stormId: expect.any(String), resolvedAtMs: at, source: 'epoch', weather: 'lightning', wind: 'N',
        preShatterSnapshots: [{ plantId: plant!.id, cells: [1], artId: 'brinewick', strikes }],
      });
      expect(payload.beats.map(beat => beat.phase)).toEqual([3, 4, 5, 7]);
      expect(after.suncoins).toBeGreaterThan(before.suncoins);
      expect(payload.settlements).toEqual(revealed ? [{
        plantId: plant!.id, provenance: 'ordinary', netSuncoins: after.suncoins - before.suncoins,
      }] : []);
      expect(JSON.stringify(payload)).not.toMatch(/weight|appraisal|candidate|revealedGain|87654/i);
      const legacy = after.events.filter((event: { topic: string }) => event.topic === 'garden.strike');
      expect(legacy).toHaveLength(1);
      if (!revealed) expect(legacy[0].payload).not.toHaveProperty('weightGrams');
      expect((await sync()).events.filter((e: { topic: string }) => e.topic === 'garden.storm')).toEqual(storms);
      expect((await client(h, spectator).sync()).events).not.toContainEqual(storms[0]);
    } finally { await h.close(); }
  }, 30_000);

  it('consumes one immediate NPC start per UTC day before any rewards exist', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const who = await h.guest();
      const { post } = client(h, who);
      await post('profile/handle', { handle: 'VineChopper' });
      const now = h.clock.now();
      const attempts = await Promise.all(['a', 'b'].map(key => post('raid/lock', {}, key)));
      const [first, second] = attempts.map(r => r.json()).sort((a, b) => a.commitAtMs - b.commitAtMs);
      expect(first.commitAtMs).toBe(now);
      expect(second.commitAtMs).toBe(now + RAID.lockedMinutes * 60_000);
      expect((await post('raid/commit', { raidId: first.id })).statusCode).toBe(200);
      expect((await post('raid/commit', { raidId: second.id })).statusCode).toBe(409);
      expect(await h.store.read(tx => tx.find('npc_raid_rewards', { account_id: who.accountId }))).toHaveLength(0);
      h.clock.set((utcDay(now) + 1) * testDay);
      expect((await post('raid/lock')).json().commitAtMs).toBe(h.clock.now());
    } finally { await h.close(); }
  }, 30_000);

  it('validates and atomically attributes once, then uses that cohort for all telemetry', async () => {
    const h = await createHarness({ store });
    try {
      const who = await h.guest();
      const { post } = client(h, who);
      const path = 'attribution/install';
      expect((await h.app.inject({ url: '/v1/' + path, method: 'POST', payload: { cohortId: 'test' } })).statusCode).toBe(401);
      for (const cohortId of ['', 'organic', 'x'.repeat(65), 'https://invalid', 'not valid', 'x\u0000']) {
        expect((await post(path, { cohortId })).statusCode).toBe(400);
      }
      const responses = await Promise.all([
        post(path, { cohortId: 'spring-01', channel: 'social' }), post(path, { cohort_id: 'spring-02', channel: 'social' }),
      ]);
      const [a, b] = responses.map(response => response.json());
      expect(a.cohortId).toBe(b.cohortId);
      expect([a.attributed, b.attributed].sort()).toEqual([false, true]);
      expect((await post(path, { cohortId: 'replacement' })).json()).toEqual({ attributed: false, cohortId: a.cohortId });
      const me = await h.authed(who, { method: 'GET', url: '/v1/me' });
      expect(me.json().cohortId).toBe(a.cohortId);
      const base = { account_id: who.accountId, ts_ms: h.clock.now(), cohort_id: 'forged', tx_id: 'client',
        config_version: 'test', balance_delta: [] };
      expect((await post('telemetry', { events: [
        { ...base, event: 'install_attributed', properties: { channel: 'other' } },
        { ...base, event: 'tutorial_step', properties: { step: 1 } },
      ] })).json()).toEqual({ accepted: 1, rejected: 1 });
      await post('ftue/claim');
      const events = await h.store.read(tx => tx.find('telemetry_events', { account_id: who.accountId }));
      expect(events.filter(event => event.event === 'install_attributed')).toMatchObject([
        { payload: { cohort_id: a.cohortId, balance_delta: [], properties: { channel: 'social' } } },
      ]);
      expect(events).toHaveLength(4);
      for (const event of events) expect(event.payload).toMatchObject({ cohort_id: a.cohortId });
    } finally { await h.close(); }
  }, 30_000);
});
