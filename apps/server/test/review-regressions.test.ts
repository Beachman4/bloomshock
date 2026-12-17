import { offlineStream, RAID, SplitMix64, utcDay } from '@bloomshock/engine';
import { describe, expect, it, vi } from 'vitest';
import { auctionJobs } from '../src/services/auction.js';
import { resolveDueWeather } from '../src/services/plants.js';
import { raidJobs } from '../src/services/raid.js';
import { currentSeason } from '../src/services/seasons.js';
import { getShop, shopEpochMs } from '../src/services/shop.js';
import { weatherEpochId, weatherEpochMs, weatherJobs } from '../src/services/weather.js';
import type { WeatherEpochsRow } from '../src/store/index.js';
import { earnedTrophy } from './auction-fixture.js';
import { addFruit, enableRaidAccount, idKey, raidClock, seedSeason, testDay, testHour, testNow } from './raid-fixture.js';
import { createHarness } from './support.js';
import type { Guest } from './support.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;

const get = (h: Harness, guest: Guest, path: string) => h.authed(guest, { method: 'GET', url: '/v1/' + path });
const post = (h: Harness, guest: Guest, path: string, payload: object = {}) =>
  h.authed(guest, { method: 'POST', url: '/v1/' + path, payload, headers: idKey(h.deps.ids.next()) });

async function player(h: Harness) {
  const guest = await h.guest();
  await enableRaidAccount(h.store, guest, h.clock.now());
  return guest;
}

async function storm(h: Harness, at: number, weather: WeatherEpochsRow['weather'], owner: Guest, plantId: string,
  low = 0, high = 1) {
  let seed: string;
  let value = 0;
  do {
    seed = (value++).toString(16).padStart(64, '0');
    const roll = offlineStream(seed, owner.accountId, 0, plantId).nextDouble();
    if (roll >= low && roll < high) break;
  } while (value < 10_000);
  await h.store.transaction(tx => tx.insert('weather_epochs', {
    id: weatherEpochId(at), starts_at: at, epoch_seed: seed, weather, wind: 'N',
  }));
}

describe('server review regressions', () => {
  it('keeps a presented Hold at its displayed depth and shatter odds through a live epoch', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      const guest = await player(h);
      const fruit = await addFruit(h.deps, guest, { strikes: ['rain', 'lightning'], checks_used: 2 });
      await storm(h, testNow + weatherEpochMs, 'blood_moon', guest, fruit.id, .11, .44);
      await storm(h, testNow + 2 * weatherEpochMs, 'aurora', guest, fruit.id, .9);
      h.clock.set(testNow + 2 * weatherEpochMs - 1);
      const before = (await get(h, guest, 'sync/delta')).json().nextPrompt;
      expect(before).toMatchObject({ weather: 'blood_moon', shatterPercent: 10 });
      h.clock.advance(1);
      expect((await get(h, guest, 'sync/delta')).json().nextPrompt).toEqual(before);
      const held = await post(h, guest, 'garden/queued-strike/resolve', { promptId: before.promptId, choice: 'hold' });
      expect(held.statusCode, held.body).toBe(200);
      expect(held.json().nextPrompt).toMatchObject({ weather: 'aurora', shatterPercent: 30 });
      expect((await h.store.read(tx => tx.get('plants', fruit.id)))?.strikes).toEqual(['rain', 'lightning', 'blood_moon']);
    } finally { await h.close(); }
  }, 30_000);

  it('returns the fresh decision when a different queued prompt is submitted', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      const guest = await player(h);
      const fruit = await addFruit(h.deps, guest, { strikes: ['rain', 'lightning'], checks_used: 2 });
      await storm(h, testNow + weatherEpochMs, 'blood_moon', guest, fruit.id, .9);
      h.clock.advance(weatherEpochMs);
      const original = (await get(h, guest, 'sync/delta')).json().nextPrompt;
      expect(original).toMatchObject({ shatterPercent: 10 });
      await h.store.transaction(tx => tx.update('plants', fruit.id, { glass_shell: true }));
      const bad = await post(h, guest, 'garden/queued-strike/resolve', { promptId: original.promptId, choice: 'hold' });
      expect(bad.statusCode).toBe(409);
      const fresh = (await get(h, guest, 'sync/delta')).json().nextPrompt;
      expect(fresh).toMatchObject({ shatterPercent: 0, interceptPercent: 10 });
      expect(fresh.promptId).not.toBe(original.promptId);
      expect(bad.json()).toMatchObject({ error: { code: 'STALE_PROMPT' }, nextPrompt: fresh });
    } finally { await h.close(); }
  });

  it('does not restore later-day raid charges after replaying a prior-day cancellation', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const midnight = testNow + 12 * testHour;
      h.clock.set(midnight - 2 * weatherEpochMs);
      const attacker = await player(h), defender = await player(h), other = await player(h);
      const fruit = await addFruit(h.deps, defender, { overnight_risk_hold: true });
      const second = await addFruit(h.deps, other);
      await storm(h, midnight - weatherEpochMs, 'aurora', defender, fruit.id, 0, .1);
      await storm(h, midnight, 'clear', defender, fruit.id);
      h.clock.set(midnight - weatherEpochMs - 20_000);
      const first = await post(h, attacker, 'raid/lock', { plantId: fruit.id });
      expect(first.statusCode, first.body).toBe(200);
      h.clock.set(midnight + 1_000);
      const later = await post(h, attacker, 'raid/lock', { plantId: second.id });
      expect(later.statusCode, later.body).toBe(200);
      await get(h, defender, 'sync/delta');
      expect((await h.store.read(tx => tx.get('raids', first.json().id)))?.state).toBe('CANCELLED');
      expect(await h.store.read(tx => tx.get('accounts', attacker.accountId))).toMatchObject({
        raid_charges: 4, raid_charge_day: utcDay(midnight),
      });
    } finally { await h.close(); }
  });

  it('issues each Daily Contract once and completes the referral set on the third UTC window', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      h.clock.set(testNow - 12 * testHour + 1_000);
      await seedSeason(h.deps);
      const inviter = await h.guest(), guest = await player(h), pactMate = await player(h);
      const inviteCode = (await get(h, inviter, 'me')).json().inviteCode;
      const claim = await post(h, guest, 'ftue/claim', { inviterCode: inviteCode });
      expect(claim.statusCode, claim.body).toBe(200);
      await h.store.transaction(tx => tx.update('accounts', guest.accountId, { contracts: 0 }));
      const pact = await post(h, guest, 'raid/pact', { action: 'create', accountId: pactMate.accountId });
      expect(pact.statusCode, pact.body).toBe(200);
      for (let window = 0; window < 3; window++) {
        if (window) h.clock.advance(8 * testHour);
        for (let harvest = 0; harvest < 5; harvest++) {
          const plant = await addFruit(h.deps, guest);
          const done = await post(h, guest, 'garden/harvest', { plantId: plant.id });
          expect(done.statusCode, done.body).toBe(200);
        }
        expect(await h.store.read(tx => tx.find('contract_sets', { account_id: guest.accountId }))).toHaveLength(window === 2 ? 1 : 0);
      }
      expect((await get(h, guest, 'me')).json()).toMatchObject({
        activity: { contracts: 3 }, dailyContracts: { harvests: 5, completed: true, completedToday: 3 },
      });
      expect((await get(h, guest, 'referral/progress')).json().day3Qualified).toBe(true);
      expect((await h.store.read(tx => tx.get('accounts', guest.accountId)))?.shield_charges).toBe(2);
      const ledger = await h.store.read(tx => tx.find('audit_ledger', { account_id: guest.accountId }));
      expect(ledger.filter(row => row.reason === 'contract.reward').map(row => row.delta)).toEqual([583, 583, 583]);
      expect(ledger.filter(row => row.reason === 'contract.pact-bonus').map(row => row.delta)).toEqual([29, 29, 29]);
    } finally { await h.close(); }
  });

  it('makes an armed plant raidable through the epoch job without a defender sync', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const attacker = await player(h), defender = await player(h), lazy = await player(h);
      const armed = { strikes: ['rain', 'lightning'] as const, checks_used: 2, overnight_risk_hold: true };
      const fruit = await addFruit(h.deps, defender, { ...armed, strikes: [...armed.strikes] });
      const control = await addFruit(h.deps, lazy, { ...armed, strikes: [...armed.strikes] });
      const at = testNow + weatherEpochMs;
      await storm(h, at, 'blood_moon', defender, fruit.id, .9);
      await h.store.transaction(tx => tx.update('plants', control.id, { overnight_risk_hold: false }));
      h.clock.set(at);
      for (const job of weatherJobs) await job.run(h.deps);
      const updated = await h.store.read(tx => tx.get('plants', fruit.id));
      expect(updated?.strikes).toHaveLength(3);
      expect((await get(h, attacker, 'raid/targets')).json().targets).toEqual(expect.arrayContaining([
        expect.objectContaining({ plantId: fruit.id }),
      ]));
      await h.store.transaction(tx => tx.update('plants', control.id, { overnight_risk_hold: true }));
      await get(h, lazy, 'sync/delta');
      expect((await h.store.read(tx => tx.get('plants', control.id)))?.strikes).toEqual(updated?.strikes);
    } finally { await h.close(); }
  });

  it('keeps a newer garden cursor when an armed weather worker resumes an older epoch', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      const guest = await player(h);
      await addFruit(h.deps, guest, { overnight_risk_hold: true });
      const priorEpoch = h.clock.now();
      h.clock.advance(2 * weatherEpochMs);
      expect((await get(h, guest, 'sync/delta')).statusCode).toBe(200);
      const current = await h.store.read(tx => tx.get('sync_cursors', guest.accountId));
      expect(current?.last_epoch_id).toBe(weatherEpochId(h.clock.now()));
      await h.store.transaction(tx => resolveDueWeather(tx, { ...h.deps, clock: { now: () => priorEpoch } }, guest.accountId));
      expect(await h.store.read(tx => tx.get('sync_cursors', guest.accountId))).toEqual(current);
    } finally { await h.close(); }
  });

  it('sells a due prior-season listing and releases its escrow after reset', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      const season = await seedSeason(h.deps);
      const seller = await player(h), bidder = await player(h);
      await h.grant(seller, 500);
      await h.grant(bidder, 500);
      const trophy = await earnedTrophy(h.deps, seller);
      const sale = await post(h, seller, 'auction/list', { trophyId: trophy.id, reserve: 100, durationMs: testDay });
      expect(sale.statusCode, sale.body).toBe(200);
      const { id } = sale.json();
      expect((await post(h, bidder, 'auction/bid', { auctionId: id, maxBid: 150 })).statusCode).toBe(200);
      h.clock.advance(30 * testDay);
      await seedSeason(h.deps, 0, 0, 'next');
      expect(await h.store.read(tx => currentSeason(tx, h.clock.now()))).toBeUndefined();
      for (const job of auctionJobs) await job.run(h.deps);
      expect(await h.store.read(tx => tx.get('auctions', id))).toMatchObject({ status: 'sold', season_id: season });
      expect((await h.store.read(tx => tx.find('auction_escrow', { auction_id: id, released_at: null })))).toHaveLength(0);
      expect((await h.store.read(tx => tx.get('auction_treasury', 'next')))?.balance).toBe(0);
      expect((await h.store.read(tx => currentSeason(tx, h.clock.now())))?.id).toBe('next');
    } finally { await h.close(); }
  });

  it.each(['memory', 'pglite'] as const)('recomputes %s seasonal supply including late backdated and harvest issuance', async store => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const season = await seedSeason(h.deps, 0, 0);
      const guest = await player(h);
      const original = h.clock.now();
      const sweep = async () => { for (const job of auctionJobs) await job.run(h.deps); };
      await h.grant(guest, 8_000);
      h.clock.advance(testHour);
      await sweep();
      h.clock.set(original - 1);
      await h.grant(guest, 900);
      h.clock.set(original + testHour);
      const fruit = await addFruit(h.deps, guest);
      const harvest = await post(h, guest, 'garden/harvest', { plantId: fruit.id });
      expect(harvest.statusCode, harvest.body).toBe(200);
      const shop = await getShop(h.deps);
      expect((await post(h, guest, 'shop/buy', { shopEpochId: shop.shopEpochId, slot: 0 })).statusCode).toBe(200);
      await sweep();
      await sweep();
      const computed = (await h.store.read(tx => tx.find('audit_ledger', { currency: 'suncoins' })))
        .filter(row => row.delta < 0 && ['issuance:', 'plant-gross:', 'npc-raid-pool:'].some(prefix => row.account.startsWith(prefix)))
        .reduce((sum, row) => sum - row.delta, 0);
      expect(computed).toBe(8_900 + harvest.json().suncoins);
      expect((await h.store.read(tx => tx.get('auction_treasury', season)))?.seasonal_supply).toBe(computed);
    } finally { await h.close(); }
  }, 20_000);

  it('returns stable tutorial seed ids and the current owned inventory in sync', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      const guest = await h.guest();
      const claim = (await post(h, guest, 'ftue/claim')).json();
      expect(claim).toMatchObject({ welcomeMythicSeedId: expect.any(String), acceleratedSproutSeedId: expect.any(String) });
      const { inventory, garden } = (await get(h, guest, 'sync/delta')).json();
      expect(inventory).toMatchObject({ seeds: expect.arrayContaining([
        expect.objectContaining({ seedId: claim.welcomeMythicSeedId }),
        expect.objectContaining({ seedId: claim.acceleratedSproutSeedId }),
      ]), items: [] });
      expect((await post(h, guest, 'garden/plant', {
        seedId: claim.acceleratedSproutSeedId, bedId: garden.beds[0].bedId,
      })).statusCode).toBe(200);
      expect((await post(h, guest, 'ftue/claim')).json()).toEqual(claim);
      const remaining = (await get(h, guest, 'sync/delta')).json().inventory.seeds;
      expect(remaining).toEqual(inventory.seeds.filter((seed: { seedId: string }) => seed.seedId !== claim.acceleratedSproutSeedId));
    } finally { await h.close(); }
  });

  it('catches up seasonal supply before applying an auction Treasury cap', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      const season = await seedSeason(h.deps, 0, 0);
      const seller = await player(h);
      await h.grant(seller, 20_000);
      const trophy = await earnedTrophy(h.deps, seller);
      const sale = await post(h, seller, 'auction/list', { trophyId: trophy.id, reserve: 10_000, durationMs: testDay });
      expect(sale.statusCode, sale.body).toBe(200);
      expect(await h.store.read(tx => tx.get('auction_treasury', season))).toMatchObject({
        seasonal_supply: 20_000, balance: 100,
      });
    } finally { await h.close(); }
  });

  it('reconciles Bell Jar overflow when a common live purchase occurs before the worker', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      const guest = await h.guest();
      await h.grant(guest, 5_000);
      const rare = async () => {
        for (let i = 0; i < 1_000; i++) {
          const stock = await getShop(h.deps);
          if (stock.slots.some(slot => slot.rarity === 'mythic' || slot.rarity === 'prismatic')) return stock;
          h.clock.advance(shopEpochMs);
        }
        throw new Error('No rare stock');
      };
      let first = await rare();
      h.clock.advance(shopEpochMs);
      let second = await rare();
      while (second.startsAtMs - first.startsAtMs >= 10 * testHour) {
        first = second;
        h.clock.advance(shopEpochMs);
        second = await rare();
      }
      h.clock.set(first.startsAtMs);
      const old = (await get(h, guest, 'belljar')).json().reservations[0].reservationId;
      h.clock.set(second.startsAtMs);
      expect(second.shopEpochId).toBeGreaterThan(first.shopEpochId);
      expect((await post(h, guest, 'shop/buy', { shopEpochId: second.shopEpochId, slot: 0 })).statusCode).toBe(200);
      const reservations = await h.store.read(tx => tx.find('bell_jar_reservations', { account_id: guest.accountId }));
      expect(reservations).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: old, replaced_at: second.startsAtMs }),
        expect.objectContaining({ shop_epoch_id: second.shopEpochId, replaced_at: null }),
      ]));
    } finally { await h.close(); }
  });

  it.each(['player', 'npc'])('replays the %s cut response without revealing an uncut vine kind', async kind => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const attacker = await player(h);
      const fruit = kind === 'player' ? await addFruit(h.deps, await player(h)) : undefined;
      const queued = await post(h, attacker, 'raid/lock', fruit ? { plantId: fruit.id } : {});
      expect(queued.statusCode, queued.body).toBe(200);
      const { id: raidId, commitAtMs } = queued.json();
      h.clock.set(commitAtMs);
      expect((await post(h, attacker, 'raid/commit', { raidId })).statusCode).toBe(200);
      const slot = await h.store.read(async tx => kind === 'npc'
        ? (await tx.get('npc_raid_sessions', raidId))!.vines.findIndex(vine => vine.kind === 'trap')
        : (await tx.find('raid_vines', { raid_id: raidId, kind: 'decoy' }))[0]!.slot);
      const outcome = kind === 'npc' ? 'trap' : 'decoy';
      const inbox = (await get(h, attacker, 'raid/inbound')).json();
      if (kind === 'npc') expect(inbox.npcRaids[0]).toMatchObject({ raidReserve: RAID.npcPoolPerDay });
      const cut = await post(h, attacker, 'raid/cut', { raidId, slot });
      expect(cut.statusCode, cut.body).toBe(200);
      expect(cut.json()).toEqual({ startAt: commitAtMs, vines: expect.any(Array), cuts: [slot], outcome,
        ...(outcome === 'trap' ? { status: 'RESOLVED' } : {}) });
      expect(cut.json().vines.every((entry: object) => Object.keys(entry).join() === 'tell')).toBe(true);
      h.clock.advance(RAID.miniGameSeconds * 1_000);
      expect((await post(h, attacker, 'raid/resolve', { raidId })).json()).toMatchObject({
        status: 'RESOLVED', cutOutcomes: [outcome], raidReserve: expect.any(Number),
      });
      const repeat = await post(h, attacker, 'raid/cut', { raidId, slot });
      expect(repeat.statusCode, repeat.body).toBe(200);
      expect(repeat.json()).toEqual(cut.json());
      expect((await post(h, attacker, 'raid/cut', { raidId, slot: (slot + 1) % 6 })).json()).toBeNull();
    } finally { await h.close(); }
  });

  it.each(['started', 'unstarted'] as const)('settles a %s NPC raid at the deadline during an inbox read', async state => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const attacker = await player(h);
      const { id: raidId, commitAtMs } = (await post(h, attacker, 'raid/lock')).json();
      h.clock.set(commitAtMs);
      if (state === 'started') {
        expect((await post(h, attacker, 'raid/commit', { raidId })).statusCode).toBe(200);
        h.clock.advance(RAID.miniGameSeconds * 1_000);
      } else {
        h.clock.advance(RAID.playWindowMinutes * 60_000);
      }
      const inbox = await get(h, attacker, 'raid/inbound');
      expect(inbox.json().npcRaids).toEqual(expect.arrayContaining([expect.objectContaining({ id: raidId, status: 'RESOLVED' })]));
      expect((await post(h, attacker, 'raid/commit', { raidId })).json()).toMatchObject({ status: 'RESOLVED', amount: 0 });
    } finally { await h.close(); }
  });

  it('excludes both former guildmates until 72 hours from separation', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const a = await player(h), b = await player(h);
      const fruit = await addFruit(h.deps, b);
      await h.store.transaction(async tx => {
        await tx.insert('guilds', { id: 'shared-guild', created_at: testNow - testDay });
        for (const [guest, left] of [[a, testNow], [b, testNow + testHour]] as const) {
          await tx.insert('guild_members', {
            guild_id: 'shared-guild', account_id: guest.accountId,
            joined_at: testNow - testDay, left_at: left,
          });
        }
      });
      h.clock.advance(testHour);
      expect((await get(h, a, 'raid/targets')).json().targets).toEqual([]);
      expect((await post(h, a, 'raid/lock', { plantId: fruit.id })).statusCode).toBe(409);
      h.clock.set(testNow + 72 * testHour);
      expect((await get(h, a, 'raid/targets')).json().targets).toContainEqual(expect.objectContaining({ plantId: fruit.id }));
    } finally { await h.close(); }
  });

  it.each(['cloak', 'immunity', 'quiet'] as const)('records the true first revenge exposure at %s expiry', async timer => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const attacker = await player(h), defender = await player(h);
      const victim = await addFruit(h.deps, defender);
      const locked = await post(h, attacker, 'raid/lock', { plantId: victim.id });
      expect(locked.statusCode, locked.body).toBe(200);
      const { id: raidId, commitAtMs } = locked.json();
      h.clock.set(commitAtMs);
      await post(h, attacker, 'raid/commit', { raidId });
      const [vine] = await h.store.read(tx => tx.find('raid_vines', { raid_id: raidId, kind: 'real' }));
      await post(h, attacker, 'raid/cut', { raidId, slot: vine!.slot });
      await post(h, attacker, 'raid/resolve', { raidId });
      const exposedAt = testNow + testDay + 3 * testHour;
      h.clock.set(exposedAt - testHour);
      const target = await addFruit(h.deps, attacker, {
        strikes: ['rain', 'lightning', 'blood_moon', 'frost', 'aurora'], checks_used: 5,
        ...(timer === 'cloak' ? { cloak_until: exposedAt } : {}),
      });
      if (timer !== 'cloak') await h.store.transaction(tx => tx.update('accounts', attacker.accountId,
        timer === 'immunity' ? { immunity_until: exposedAt } : { quiet_start_minute: 12 * 60, quiet_duration_minutes: 180 }));
      h.clock.set(exposedAt + 20_000);
      expect((await get(h, defender, 'raid/inbound')).json().revenge).toContainEqual(
        expect.objectContaining({ receiptId: raidId, beaconPlantId: target.id }));
      const response = await post(h, defender, 'raid/revenge', { plantId: target.id, receiptId: raidId });
      expect(response.statusCode, response.body).toBe(200);
      expect(await h.store.read(tx => tx.get('revenge_receipts', raidId))).toMatchObject({
        next_beacon_at: exposedAt, next_beacon_plant_id: target.id,
      });
    } finally { await h.close(); }
  });

  it('binds just the fired Standing Guard token to each raid', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const a = await player(h), b = await player(h), defender = await player(h);
      for (const friend of [await player(h), await player(h)]) {
        const { token } = (await post(h, defender, 'raid/sos/token')).json();
        const guard = await post(h, friend, 'raid/standing-guard/arm', { token, phase: 'app' });
        expect(guard.statusCode, guard.body).toBe(200);
        h.clock.advance(1);
      }
      for (const attacker of [a, b]) {
        const fruit = await addFruit(h.deps, defender);
        const queued = await post(h, attacker, 'raid/lock', { plantId: fruit.id });
        expect(queued.statusCode, queued.body).toBe(200);
        const { id } = queued.json();
        const [guard] = await h.store.read(tx => tx.find('standing_guards', { fired_raid_id: id }));
        const tokens = await h.store.read(tx => tx.find('sos_tokens', { raid_id: id }));
        expect(tokens.map(token => token.id)).toEqual([guard!.token_id]);
      }
    } finally { await h.close(); }
  });

  it('finds beacons and draws a weekly nemesis beyond the first hundred accounts', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const actor = await player(h), rival = await player(h);
      await h.store.transaction(async tx => {
        for (const id of ['mine', 'rival']) await tx.insert('rows', {
          id, kind: 'standard', utc_offset_bucket: 0, install_week: 0, created_at: testNow,
        });
        await tx.update('accounts', actor.accountId, { row_id: 'mine' });
        await tx.update('accounts', rival.accountId, { row_id: 'rival' });
        for (let i = 0; i < 105; i++) {
          const id = 'early-' + i;
          await tx.insert('accounts', { id, invite_code: id, created_at: testNow, row_id: 'mine', first_voluntary_hold_at: testNow });
          await tx.insert('wallets', { account_id: id });
        }
      });
      const fruit = await addFruit(h.deps, rival);
      const result = (await get(h, actor, 'raid/targets')).json();
      expect(result.targets).toContainEqual(expect.objectContaining({ plantId: fruit.id }));
      expect(result.weeklyNemesis).toMatchObject({ handle: expect.any(String) });
    } finally { await h.close(); }
  });

  it.each(['history', 'telemetry'] as const)('enforces SOS network %s on web taps', async check => {
    const h = await createHarness({ clock: raidClock(), overrides: { asnResolver: {
      async resolve(ip) { return Number(ip.split('.').at(-1)) || null; },
    } } });
    try {
      await seedSeason(h.deps);
      const a = await player(h), b = await player(h);
      const address = (n: number) => '203.0.113.' + n;
      await h.authed(b, { method: 'GET', url: '/v1/me', remoteAddress: address(2) });
      const fruit = await addFruit(h.deps, b);
      const raid = (await post(h, a, 'raid/lock', { plantId: fruit.id })).json();
      const token = (await h.authed(b, {
        method: 'POST', url: '/v1/raid/sos/token', headers: idKey('network-regression'), remoteAddress: address(1),
        payload: { raidId: raid.id },
      })).json().token;
      const url = '/v1/raid/sos/tap';
      const start = (n: number) => h.app.inject({ method: 'POST', url, remoteAddress: address(n), payload: { token, phase: 'start' } });
      const [stored] = await h.store.read(tx => tx.find('sos_tokens', { raid_id: raid.id }));
      const started = await start(3);
      expect(started.statusCode, started.body).toBe(200);
      if (check === 'history') expect((await start(2)).statusCode).toBe(409);
      h.clock.advance(2_000);
      const finish = await h.app.inject({
        method: 'POST', url, remoteAddress: address(3),
        headers: { cookie: String(started.headers['set-cookie']).split(';')[0]! },
        payload: { token, phase: 'finish', nonce: started.json().nonce },
      });
      expect(finish.statusCode, finish.body).toBe(200);
      if (check === 'telemetry') {
        const [event] = await h.store.read(tx => tx.find('telemetry_events', { event: 'web_reinforce_tap' }));
        expect(event?.payload).toMatchObject({ share_code: stored!.id });
        expect(JSON.stringify(event)).not.toContain(token);
        return;
      }
      await vi.waitFor(async () => {
        const observed = await h.store.read(tx => tx.find('account_network_observations', { account_id: b.accountId }));
        expect(observed.map(row => row.asn)).toEqual(expect.arrayContaining([1, 2]));
        expect(observed.filter(row => row.asn === 2)).toHaveLength(1);
        expect(JSON.stringify(observed)).not.toContain(address(2));
      });
      h.clock.advance(testDay);
      await raidJobs.find(job => job.name === 'raid-sos-network-prune')!.run(h.deps);
      expect(await h.store.read(tx => tx.find('account_network_observations'))).toEqual([]);
    } finally { await h.close(); }
  });

  it('conserves every transaction and reconciles all wallets across randomized multi-account actions', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps, 0, 0);
      const rng = new SplitMix64(86n);
      const players = await Promise.all(Array.from({ length: 4 }, () => h.guest()));
      for (const account of players) {
        await enableRaidAccount(h.store, account, h.clock.now());
        await h.grant(account, 20_000);
      }
      const acted = new Set<string>();
      const action = async (who: Guest, path: string, payload: object = {}) => {
        let response = await post(h, who, path, payload);
        if (response.statusCode === 409 && response.json().error?.code === 'GARDEN_CATCH_UP') {
          let catchingUp: boolean;
          do {
            const page = await get(h, who, 'sync/delta');
            expect(page.statusCode, page.body).toBe(200);
            catchingUp = page.json<{ catchingUp: boolean }>().catchingUp;
          } while (catchingUp);
          response = await post(h, who, path, payload);
        }
        expect(response.statusCode, path + ' ' + response.body).toBe(200);
        acted.add(path);
        return response.json();
      };
      const readyFruit = (owner: Guest) => addFruit(h.deps, owner, {
        strikes: ['rain', 'lightning', 'blood_moon', 'frost', 'aurora'], checks_used: 5,
      });
      const shuffled = [...players];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng.nextDouble() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
      }
      for (const [index, owner] of shuffled.entries()) {
        const rival = shuffled[(index + (rng.nextDouble() < .5 ? 1 : 2)) % shuffled.length]!;
        const claim = await action(owner, 'ftue/claim');
        // The defender's onboarding shield must expire before the player raid below.
        h.clock.advance(testDay);
        for (let page = 0; ; page++) {
          const sync = await get(h, owner, 'sync/delta');
          expect(sync.statusCode, sync.body).toBe(200);
          if (!sync.json().catchingUp) break;
          expect(page).toBeLessThan(3);
        }
        const bed = await h.store.read(tx => tx.get('beds', owner.accountId + ':bed:01'));
        const { plantId } = await action(owner, 'garden/plant', { bedId: bed!.id, seedId: claim.acceleratedSproutSeedId });
        h.clock.advance(3 * 60_000);
        await action(owner, 'garden/harvest', { plantId });

        const raidable = await readyFruit(owner);
        const raid = await action(rival, 'raid/lock', { plantId: raidable.id });
        h.clock.set(raid.commitAtMs);
        await action(rival, 'raid/commit', { raidId: raid.id });
        const real = await h.store.read(tx => tx.find('raid_vines', { raid_id: raid.id, kind: 'real' }));
        const slot = real[Math.floor(rng.nextDouble() * real.length)]!.slot;
        await action(rival, 'raid/cut', { raidId: raid.id, slot });
        await action(rival, 'raid/resolve', { raidId: raid.id });
        const partner = await readyFruit(owner);
        if (index % 2 === 0) {
          await action(owner, 'garden/preserve', { plantId: raidable.id });
          await action(owner, 'garden/harvest', { plantId: partner.id });
        } else {
          await action(owner, 'garden/graft', { plantId: raidable.id, partnerPlantId: partner.id });
        }

        const trophy = await earnedTrophy(h.deps, owner);
        const reserve = 100 + Math.floor(rng.nextDouble() * 100);
        const sale = await action(owner, 'auction/list', { trophyId: trophy.id, reserve, durationMs: testDay });
        await action(rival, 'auction/bid', { auctionId: sale.id, maxBid: reserve + 50 });
        h.clock.set(sale.endAt);
        await action(owner, 'auction/settle', { auctionId: sale.id });
      }
      expect(acted.size).toBe(12);
      const ledger = await h.store.read(tx => tx.find('audit_ledger'));
      const transactions = new Map<string, number>();
      for (const row of ledger) {
        const key = JSON.stringify([row.tx_id, row.currency]);
        transactions.set(key, (transactions.get(key) ?? 0) + row.delta);
      }
      expect([...transactions.values()].every(amount => amount === 0)).toBe(true);
      for (const { account_id, ...balances } of await h.store.read(tx => tx.find('wallets'))) {
        const posted = Object.fromEntries(Object.keys(balances).map(field => [field, 0]));
        for (const row of ledger.filter(row => row.account_id === account_id)) {
          const field = row.currency === 'dewdrops' ? 'dewdrops_' + row.subledger :
            row.currency === 'hatch_ticket' ? 'hatch_tickets' : row.currency;
          posted[field] = (posted[field] ?? 0) + row.delta;
        }
        expect(balances, account_id).toEqual(posted);
      }
      expect(await h.store.read(tx => tx.find('auction_escrow', { released_at: null }))).toEqual([]);
    } finally { await h.close(); }
  }, 20_000);
});
