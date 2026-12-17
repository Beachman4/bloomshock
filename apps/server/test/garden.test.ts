import { ECONOMY, offlineStream, shatterPayout, spendableSuncoins, SplitMix64 } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { weatherEpochSeed } from '../src/events.js';
import { weatherEpochId, weatherEpochMs } from '../src/services/weather.js';
import type { WeatherEpochsRow } from '../src/store/index.js';
import { createHarness } from './support.js';
import type { Guest } from './support.js';
import { seedSeason } from './raid-fixture.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;

function useGarden(h: Harness, guest: Guest, route: string, payload: object, key = h.deps.ids.next()) {
  return h.authed(guest, {
    method: 'POST', url: '/v1/garden/' + route, payload,
    headers: { 'idempotency-key': key },
  });
}

function delta(h: Harness, guest: Guest, cursor = 0) {
  return h.authed(guest, { method: 'GET', url: '/v1/sync/delta?cursor=' + cursor });
}

async function epochs(h: Harness, weather: readonly WeatherEpochsRow['weather'][]) {
  const start = weatherEpochId(h.clock.now());
  await h.store.transaction(async tx => {
    for (const [index, type] of weather.entries()) {
      const id = start + index;
      await tx.insert('weather_epochs', {
        id, starts_at: id * weatherEpochMs, epoch_seed: weatherEpochSeed(h.deps.config.serverSecret, id), weather: type, wind: 'N',
      });
    }
  });
}

async function starter(h: Harness, guest: Guest) {
  const [plant] = await h.store.read(tx => tx.find('plants', { account_id: guest.accountId }));
  return plant!;
}

describe.each(['memory', 'pglite'] as const)('garden synchronization (%s)', store => {
  it('clamps offline at two stacks and guards queued resolutions against double taps', async () => {
    const h = await createHarness({ store });
    try {
      const guest = await h.guest();
      await epochs(h, ['clear', 'frost', 'blood_moon', 'aurora']);
      h.clock.advance(3 * weatherEpochMs);
      const first = await delta(h, guest);
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json().garden.plants[0].strikes).toEqual(['rain', 'frost']);
      const prompt = first.json().nextPrompt;
      expect(prompt).toMatchObject({ weather: 'blood_moon', reaction: 'black_ice', shatterPercent: 0, interceptPercent: 10 });
      const act = () => h.authed(guest, { method: 'POST', url: '/v1/garden/queued-strike/resolve', payload: {
        promptId: prompt.promptId, choice: 'hold',
      } });
      const [a, b] = await Promise.all([act(), act()]);
      expect(a.statusCode).toBe(200);
      expect(b.statusCode).toBe(200);
      expect(a.json()).toEqual(b.json());
      expect(a.json().nextPrompt).toMatchObject({ weather: 'aurora' });
      const [plant] = await h.store.read(tx => tx.find('plants', { account_id: guest.accountId }));
      expect(plant?.checks_used).toBe(3);
      const next = await delta(h, guest, first.json().cursor);
      expect(next.json().nextPrompt.promptId).toBe(a.json().nextPrompt.promptId);
      expect(next.json().events.filter((event: { topic: string }) => event.topic === 'garden.strike')).toHaveLength(1);
    } finally { await h.close(); }
  }, 20_000);

  it('skips a Bad-Order second strike without spending a check', async () => {
    const h = await createHarness({ store });
    try {
      const guest = await h.guest();
      const plant = await starter(h, guest);
      await h.store.transaction(tx => tx.update('plants', plant.id, { strikes: ['frost'] }));
      await epochs(h, ['clear', 'lightning']);
      h.clock.advance(weatherEpochMs);
      const response = await delta(h, guest);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().nextPrompt).toBeNull();
      expect(response.json().garden.plants[0]).toMatchObject({ checksUsed: 1, strikes: ['frost'] });
    } finally { await h.close(); }
  }, 20_000);

  for (const order of ['harvest-first', 'raid-first'] as const) {
    it(`serializes a harvest and a raid at commit (${order})`, async () => {
      const h = await createHarness({ store });
      try {
        await seedSeason(h.deps);
        const defender = await h.guest();
        const attacker = await h.guest();
        const plant = await starter(h, defender);
        await epochs(h, ['clear', 'clear']);
        await h.store.transaction(async tx => {
          await tx.update('accounts', defender.accountId, { first_voluntary_hold_at: h.clock.now(), quiet_duration_minutes: 0 });
          await tx.update('plants', plant.id, { strikes: ['frost', 'rain', 'lightning'], checks_used: 3, good_reactions: 1 });
        });
        const name = await h.authed(attacker, { method: 'POST', url: '/v1/profile/handle', payload: { handle: 'StormRaider' } });
        expect(name.statusCode).toBe(200);
        const queued = await h.authed(attacker, {
          method: 'POST', url: '/v1/raid/lock', headers: { 'idempotency-key': 'queue' }, payload: { plantId: plant.id },
        });
        expect(queued.statusCode, queued.body).toBe(200);
        const raidId = queued.json().id;
        const raid = await h.store.read(tx => tx.get('raids', raidId));
        expect(raid?.state).toBe('LOCKED');
        h.clock.set(raid!.commit_at - (order === 'harvest-first' ? 1 : 0));
        const harvest = () => useGarden(h, defender, 'harvest', { plantId: plant.id });
        const commit = () => h.authed(attacker, { method: 'POST', url: '/v1/raid/commit', payload: { raidId } });
        const early = order === 'harvest-first';
        const [first, second] = await Promise.all(early ? [harvest(), commit()] : [commit(), harvest()]);
        const harvested = early ? first : second;
        const committed = early ? second : first;
        expect(harvested.statusCode, harvested.body).toBe(early ? 200 : 409);
        if (!early) expect(committed.statusCode, committed.body).toBe(200);
        expect((await h.store.read(tx => tx.get('raids', raidId)))?.state)
          .toBe(early ? 'CANCELLED' : 'COMMITTED');
        expect((await h.store.read(tx => tx.find('trophies', { plant_id: plant.id }))).length)
          .toBe(early ? 1 : 0);
      } finally { await h.close(); }
    }, 20_000);
  }
});

describe('garden actions', () => {
  it('settles both graft parents atomically and makes a deterministic hybrid seed', async () => {
    const h = await createHarness();
    try {
      const guest = await h.guest();
      await h.grant(guest, 1_000);
      h.clock.advance(4 * 86_400_000);
      const left = await starter(h, guest);
      const [bed] = await h.store.read(tx => tx.find('beds', { account_id: guest.accountId, number: 1 }));
      await epochs(h, ['clear']);
      await h.store.transaction(async tx => {
        await tx.update('plants', left.id, { ready_at: h.clock.now() });
        const right = await tx.insert('plants', {
          id: 'graft-partner', account_id: guest.accountId, bed_id: bed!.id, species_id: 'sp_rare_01', rarity: 'rare',
          kind: 'flora', planted_at: h.clock.now(), ready_at: h.clock.now(), base_value: 60, weight_grams: 2_000, no_fracture_drop: true,
        });
        await tx.insert('plant_cells', { plant_id: right.id, bed_id: bed!.id });
      });
      const payload = { plantId: left.id, partnerPlantId: 'graft-partner' };
      const response = await useGarden(h, guest, 'graft', payload, 'graft');
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ speciesId: expect.stringMatching(/^sp_hybrid_/), rarity: 'common', suncoins: -600 });
      expect((await useGarden(h, guest, 'graft', payload, 'graft')).json()).toEqual(response.json());
      expect((await h.store.read(tx => tx.find('plants', { account_id: guest.accountId }))).map(row => row.state)).toEqual(['GRAFT', 'GRAFT']);
      expect((await h.store.read(tx => tx.get('seed_inventory', response.json().seedId)))?.no_fracture_drop).toBe(true);
      expect((await h.store.read(tx => tx.get('wallets', guest.accountId)))?.suncoins).toBe(400);
    } finally { await h.close(); }
  }, 20_000);

  it('finishes a long replay over consecutive sync calls without dropping the final epoch', async () => {
    const h = await createHarness();
    try {
      const guest = await h.guest();
      const weather: WeatherEpochsRow['weather'][] = Array(244).fill('clear');
      weather.push('aurora');
      await epochs(h, weather);
      h.clock.advance(244 * weatherEpochMs);
      const first = await delta(h, guest);
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ catchingUp: true, nextPrompt: null, garden: { plants: [{ strikes: ['rain'] }] } });
      const second = await delta(h, guest, first.json().cursor);
      expect(second.statusCode).toBe(200);
      expect(second.json()).toMatchObject({ catchingUp: false, garden: { plants: [{ strikes: ['rain', 'aurora'] }] } });
      expect(second.json().events.filter((event: { topic: string }) => event.topic === 'garden.strike')).toHaveLength(1);
    } finally { await h.close(); }
  });

  it('skips a long offline tail once every possible strike is already queued or applied', async () => {
    const h = await createHarness();
    try {
      const guest = await h.guest('same-device'.padEnd(32, 'x'));
      await epochs(h, ['clear', 'frost', 'lightning', 'blood_moon', 'aurora', 'lightning', 'blood_moon', 'aurora']);
      h.clock.advance(7 * weatherEpochMs);
      const original = await delta(h, guest);
      expect(original.statusCode, original.body).toBe(200);
      const { cursor, nextPrompt } = original.json();
      expect(nextPrompt.weather).toBe('lightning');
      const before = await h.store.read(tx => tx.find('offline_queue', { account_id: guest.accountId }));
      expect(before).toHaveLength(6);
      h.clock.advance(10_000 * weatherEpochMs);
      // A new session covers the synthetic absence without changing the account's prior presence.
      const restored = await h.guest('same-device'.padEnd(32, 'x'));
      expect(restored.accountId).toBe(guest.accountId);
      const replayed = await delta(h, restored, cursor);
      expect(replayed.statusCode, replayed.body).toBe(200);
      expect(replayed.json()).toMatchObject({ catchingUp: false, nextPrompt, events: [] });
      expect(await h.store.read(tx => tx.find('offline_queue', { account_id: guest.accountId }))).toEqual(before);
    } finally { await h.close(); }
  }, 20_000);

  it('resolves an armed bed’s risky weather offline and settles shatter exactly once', async () => {
    const h = await createHarness();
    try {
      const guest = await h.guest();
      const plant = await starter(h, guest);
      const startId = weatherEpochId(h.clock.now());
      await epochs(h, ['clear', 'clear']);
      const armed = await useGarden(h, guest, 'overnight-risk-hold', { bedId: plant.bed_id, enabled: true });
      expect(armed.statusCode, armed.body).toBe(200);
      const id = startId + 2;
      let seed = 'risk';
      while (offlineStream(seed, guest.accountId, 1, plant.id).nextDouble() >= 0.25) seed += 'x';
      await h.store.transaction(async tx => {
        await tx.update('plants', plant.id, { strikes: ['rain', 'frost'], checks_used: 2, weight_grams: 2_000 });
        await tx.insert('weather_epochs', { id, starts_at: id * weatherEpochMs, epoch_seed: seed, weather: 'aurora', wind: 'N' });
      });
      h.clock.advance(2 * weatherEpochMs);
      const expected = shatterPayout(spendableSuncoins(plant.base_value, 2, 0, 2_000));
      const first = await delta(h, guest);
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json()).toMatchObject({ nextPrompt: null, suncoins: expected, garden: { plants: [] } });
      const second = await delta(h, guest, first.json().cursor);
      expect(second.json()).toMatchObject({ events: [], suncoins: expected });
    } finally { await h.close(); }
  });

  it('gates planting and harvest, consumes fertilizer or accelerated seeds, and hides weight on early harvest', async () => {
    const h = await createHarness();
    try {
      const guest = await h.guest();
      await epochs(h, ['clear']);
      expect((await h.authed(guest, { method: 'POST', url: '/v1/ftue/claim', payload: {} })).statusCode).toBe(200);
      const seeds = await h.store.read(tx => tx.find('seed_inventory', { account_id: guest.accountId }));
      const fast = seeds.find(seed => seed.source === 'ftue_accelerated_sprout')!;
      const [bed] = await h.store.read(tx => tx.find('beds', { account_id: guest.accountId, number: 1 }));
      const first = await useGarden(h, guest, 'plant', { seedId: fast.id, bedId: bed!.id }, 'plant');
      expect(first.statusCode, first.body).toBe(200);
      const planted = first.json();
      expect(planted.readyAtMs - planted.plantedAtMs).toBe(180_000);
      expect(planted.weightRange).toBeNull();
      expect(planted).not.toHaveProperty('weightGrams');
      expect((await useGarden(h, guest, 'plant', { seedId: fast.id, bedId: bed!.id }, 'plant')).json()).toEqual(planted);
      expect((await useGarden(h, guest, 'harvest', { plantId: planted.plantId })).statusCode).toBe(409);
      h.clock.advance(180_000);
      const harvest = await useGarden(h, guest, 'harvest', { plantId: planted.plantId });
      expect(harvest.statusCode, harvest.body).toBe(200);
      expect(harvest.json()).toMatchObject({ trophy: { provenance: 'earned' } });
      expect(harvest.json()).not.toHaveProperty('weightGrams');
      expect((await h.store.read(tx => tx.get('seed_inventory', fast.id)))?.redeemed_at).not.toBeNull();
      h.clock.advance(2 * 86_400_000);
      const mythic = seeds.find(seed => seed.rarity === 'mythic')!;
      const fertilizer = await h.store.transaction(tx => tx.insert('item_inventory', {
        id: 'fertilizer', account_id: guest.accountId, item_id: 'speed_grow_fertilizer', source: 'fixture', acquired_at: h.clock.now(),
      }));
      const second = await useGarden(h, guest, 'plant', { seedId: mythic.id, bedId: bed!.id, fertilizerId: fertilizer.id });
      expect(second.statusCode, second.body).toBe(200);
      expect(second.json().readyAtMs - h.clock.now()).toBe(45 * 60_000);
    } finally { await h.close(); }
  });

  it('conserves all ledger postings and wallet balances across seeded action sequences', async () => {
    const h = await createHarness();
    try {
      const guest = await h.guest();
      await h.grant(guest, 25_000);
      await epochs(h, ['clear']);
      const random = new SplitMix64(435n).nextDouble;
      const [bed] = await h.store.read(tx => tx.find('beds', { account_id: guest.accountId, number: 1 }));
      for (let i = 0; i < 20; i++) {
        const shop = await h.app.inject('/v1/shop/current');
        const { shopEpochId } = shop.json();
        const slot = random() < 0.5 ? 0 : 1;
        const purchase = await h.authed(guest, { method: 'POST', url: '/v1/shop/buy', payload: { shopEpochId, slot } });
        expect(purchase.statusCode, purchase.body).toBe(200);
        const plant = await useGarden(h, guest, 'plant', { seedId: purchase.json().seedId, bedId: bed!.id });
        expect(plant.statusCode, plant.body).toBe(200);
        h.clock.set(plant.json().readyAtMs);
        const terminal = random() < 0.4 ? 'preserve' : 'harvest';
        const settled = await useGarden(h, guest, terminal, { plantId: plant.json().plantId });
        expect(settled.statusCode, settled.body).toBe(200);
        if (terminal === 'preserve') expect(settled.json().suncoins).toBe(-600);
      }
      const ledger = await h.store.read(tx => tx.find('audit_ledger'));
      const byTransaction = new Map<string, number>();
      for (const posting of ledger) {
        const key = posting.tx_id + '/' + posting.currency;
        byTransaction.set(key, (byTransaction.get(key) ?? 0) + posting.delta);
      }
      expect([...byTransaction.values()].every(value => value === 0)).toBe(true);
      const total = ledger.filter(entry => entry.account_id === guest.accountId && entry.currency === 'suncoins')
        .reduce((sum, entry) => sum + entry.delta, 0);
      expect((await h.store.read(tx => tx.get('wallets', guest.accountId)))?.suncoins).toBe(total);
      expect(ledger.filter(entry => entry.account === 'burn:seed-shop').every(entry => entry.delta === ECONOMY.seedClasses.common.cost)).toBe(true);
    } finally { await h.close(); }
  });
});
