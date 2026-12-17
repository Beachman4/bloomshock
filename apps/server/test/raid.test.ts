import { RAID, SplitMix64, shatterPayout, spendableSuncoins, utcDay } from '@bloomshock/engine';
import type { TerminalState } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { lockRaidScope, settleFruitTerminal } from '../src/services/raid-state.js';
import { raidJobs } from '../src/services/raid.js';
import { recordContractSet } from '../src/services/progress.js';
import { createHarness } from './support.js';
import type { Guest } from './support.js';
import { addFruit, enableRaidAccount, idKey, raidClock, seedSeason, testDay, testHour } from './raid-fixture.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;
const minutes = 60_000;
const lockMs = RAID.lockedMinutes * minutes;
const allowanceKey = (account_id: string, now: number) => ({ account_id, day: utcDay(now) });

async function accounts(h: Harness, n = 2) {
  const players = [];
  for (let i = 0; i < n; i++) {
    const who = await h.guest();
    await enableRaidAccount(h.store, who, h.clock.now());
    players.push(who);
  }
  return players;
}

async function lock(h: Harness, attacker: Guest, plantId: string, key = plantId) {
  return h.authed(attacker, { method: 'POST', url: '/v1/raid/lock', headers: idKey(key), payload: { plantId } });
}

async function command(h: Harness, who: Guest, action: string, raidId: string, args: Record<string, unknown> = {}) {
  return h.authed(who, { method: 'POST', url: '/v1/raid/' + action, payload: { raidId, ...args } });
}

async function commit(h: Harness, attacker: Guest, raidId: string) {
  const result = await command(h, attacker, 'commit', raidId);
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json()).toMatchObject({ status: 'COMMITTED', game: { vines: expect.any(Array) } });
  const { game } = result.json<{ game: { vines: object[] } }>();
  expect(game.vines).toHaveLength(6);
  expect(game.vines.every(vine => Object.keys(vine).join() === 'tell')).toBe(true);
}

async function realCuts(h: Harness, attacker: Guest, raidId: string, count = 3) {
  const vines = await h.store.read(tx => tx.find('raid_vines', { raid_id: raidId, kind: 'real' }));
  const cuts: number[] = [];
  for (const vine of vines.slice(0, count)) {
    const response = await command(h, attacker, 'cut', raidId, { slot: vine.slot });
    expect(response.statusCode, response.body).toBe(200);
    cuts.push(vine.slot);
    const view = response.json();
    expect(view).toMatchObject({ cuts, outcome: 'real', ...(cuts.length === 3 ? { status: 'RESOLVED' } : {}) });
    expect(response.body).not.toContain('revealed');
  }
}

describe.each(['memory', 'pglite'] as const)('raid transactions on %s', store => {
  it('atomically cancels and refunds on every precommit terminal and on shield', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const [attacker, defender] = (await accounts(h)) as [Guest, Guest];
      await h.grant(defender, 5_000);
      await h.store.transaction(tx => recordContractSet(tx, h.deps, defender.accountId, { id: 'earned', rewards: [20, 30, 40] }));
      for (const reason of ['harvest', 'preserve', 'graft', 'shatter', 'shield'] as const) {
        const plant = await addFruit(h.deps, defender);
        const response = await lock(h, attacker, plant.id);
        expect(response.statusCode, response.body).toBe(200);
        const { id } = response.json<{ id: string }>();
        expect((await h.store.read(tx => tx.get('accounts', attacker.accountId)))?.raid_charges).toBe(RAID.rewardedRaidsPerDay - 1);
        if (reason === 'shield') {
          const shield = await command(h, defender, 'shield', id);
          expect(shield.statusCode, shield.body).toBe(200);
        } else if (reason === 'graft') {
          const other = await addFruit(h.deps, defender);
          const graft = await h.authed(defender, { method: 'POST', url: '/v1/garden/graft', headers: idKey(id),
            payload: { plantId: plant.id, partnerPlantId: other.id } });
          expect(graft.statusCode, graft.body).toBe(200);
        } else if (reason === 'shatter') {
          await h.store.transaction(async tx => {
            await lockRaidScope(tx, [defender.accountId], [plant.id]);
            await settleFruitTerminal(tx, h.deps, { plantRow: (await tx.get('plants', plant.id))!, terminal: 'shatter' });
          });
        } else {
          const harvested = await h.authed(defender, { method: 'POST', url: '/v1/garden/' + reason, headers: idKey(id),
            payload: { plantId: plant.id } });
          expect(harvested.statusCode, harvested.body).toBe(200);
        }
        const row = await h.store.read(tx => tx.get('raids', id));
        expect(row).toMatchObject({ state: 'CANCELLED', cancellation_reason: reason });
        expect((await h.store.read(tx => tx.get('accounts', attacker.accountId)))?.raid_charges).toBe(RAID.rewardedRaidsPerDay);
      }
    } finally { await h.close(); }
  }, 20_000);

  it.each([false, true])('keeps a beacon exposed on a late first offset report (pending raid: %s)', async pending => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const [attacker, defender] = (await accounts(h)) as [Guest, Guest];
      await h.store.transaction(tx => tx.update('accounts', defender.accountId, { quiet_duration_minutes: 510 }));
      const plant = await addFruit(h.deps, defender);
      const first = pending ? await lock(h, attacker, plant.id) : undefined;
      if (first) expect(first.statusCode, first.body).toBe(200);

      // At noon UTC, UTC+12 would place this beacon inside the default Quiet Hours.
      const register = (utcOffsetMinutes: number) => h.authed(defender, {
        method: 'POST', url: '/v1/push/devices', payload: { token: 'late-report', platform: 'android', utcOffsetMinutes },
      });
      expect((await register(720)).statusCode).toBe(200);
      const raid = first ?? await lock(h, attacker, plant.id);
      expect(raid.statusCode, raid.body).toBe(200);
      const { id, commitAtMs } = raid.json<{ id: string; commitAtMs: number }>();
      expect(await h.store.read(tx => tx.get('raids', id))).toMatchObject({ state: 'LOCKED' });
      h.clock.set(commitAtMs);
      await commit(h, attacker, id);
      expect((await register(-300)).statusCode).toBe(200);
      const me = await h.authed(defender, { method: 'GET', url: '/v1/me' });
      expect(me.json()).toMatchObject({ utcOffsetMinutes: -300, quietHours: { utcOffsetMinutes: 0, editedAtMs: null } });
      expect(await h.store.read(tx => tx.get('accounts', defender.accountId))).toMatchObject({ quiet_anchor_set: true });
    } finally { await h.close(); }
  });

  it('gives T0 precedence when harvest arrives first or commit arrives first', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps);
      for (const order of ['harvest-first', 'commit-first']) {
        const [attacker, defender] = (await accounts(h)) as [Guest, Guest];
        const plant = await addFruit(h.deps, defender);
        const raid = await lock(h, attacker, plant.id);
        expect(raid.statusCode, raid.body).toBe(200);
        const { id, commitAtMs } = raid.json<{ id: string; commitAtMs: number }>();
        h.clock.set(commitAtMs);
        if (order === 'commit-first') await commit(h, attacker, id);
        const result = await h.authed(defender, { method: 'POST', url: '/v1/garden/harvest', headers: idKey(id), payload: { plantId: plant.id } });
        expect(result.statusCode, result.body).toBe(409);
        if (order === 'harvest-first') await commit(h, attacker, id);
        expect(await h.store.read(tx => tx.get('plants', plant.id))).toMatchObject({
          state: 'COMMITTED', harvest_disabled: true, weather_frozen: true,
        });
        h.clock.advance(RAID.miniGameSeconds * 1_000);
        await raidJobs[0]!.run(h.deps);
        const first = await command(h, attacker, 'resolve', id);
        const repeat = await command(h, attacker, 'resolve', id);
        expect(first.statusCode, first.body).toBe(200);
        expect(repeat.json()).toEqual(first.json());
        expect(await h.store.read(tx => tx.get('plants', plant.id))).toMatchObject({
          state: 'GROWING', harvest_disabled: false, weather_frozen: false,
        });
      }
    } finally { await h.close(); }
  }, 20_000);

  it('pays lantern escrow on harvest and voids it on shatter and preserve; conserves every ledger batch', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const random = new SplitMix64(319n);
      const terminals: TerminalState[] = ['harvest', 'shatter', 'preserve'];
      const count = store === 'pglite' ? terminals.length : 12;
      for (let index = 0; index < count; index++) {
        const terminal = index < terminals.length ? terminals[index]! : terminals[Math.floor(random.nextDouble() * terminals.length)]!;
        const [attacker, defender] = (await accounts(h)) as [Guest, Guest];
        const plant = await addFruit(h.deps, defender, { weight_grams: 1_000 + Math.floor(random.nextDouble() * 3_000) });
        await h.grant(defender, 5_000);
        await h.store.transaction(tx => tx.update('accounts', defender.accountId, { lantern_bed_id: plant.bed_id }));
        const response = await lock(h, attacker, plant.id);
        expect(response.statusCode, response.body).toBe(200);
        const { id, commitAtMs } = response.json<{ id: string; commitAtMs: number }>();
        const inbound = await h.authed(defender, { method: 'GET', url: '/v1/raid/inbound' });
        expect(inbound.json().inbound[0]).toMatchObject({ id, status: 'LOCKED',
          raidReserve: expect.any(Number), lanternEscrow: expect.any(Number) });
        const outbound = await h.authed(attacker, { method: 'GET', url: '/v1/raid/inbound' });
        expect(outbound.json().outbound[0]).not.toHaveProperty('raidReserve');
        expect(outbound.json().outbound[0]).not.toHaveProperty('lanternEscrow');
        h.clock.set(commitAtMs);
        expect((await command(h, attacker, 'commit', id)).json()).toMatchObject({
          raidReserve: inbound.json().inbound[0].raidReserve, lanternEscrow: inbound.json().inbound[0].lanternEscrow,
        });
        const committed = { id, status: 'COMMITTED', lanternEscrow: inbound.json().inbound[0].lanternEscrow };
        expect(committed.lanternEscrow).toBeGreaterThan(0);
        const committedInbound = await h.authed(defender, { method: 'GET', url: '/v1/raid/inbound' });
        const committedOutbound = await h.authed(attacker, { method: 'GET', url: '/v1/raid/inbound' });
        expect(committedInbound.json().inbound[0]).toMatchObject(committed);
        expect(committedOutbound.json().outbound[0]).toMatchObject(committed);
        const cuts = 1 + Math.floor(random.nextDouble() * RAID.maxCuts);
        await realCuts(h, attacker, id, cuts);
        const resolved = await command(h, attacker, 'resolve', id);
        expect(resolved.statusCode, resolved.body).toBe(200);
        expect(resolved.json().cutOutcomes).toEqual(Array(cuts).fill('real'));
        const raid = (await h.store.read(tx => tx.get('raids', id)))!;
        expect(raid.immediate_transfer).toBeGreaterThan(0);
        expect(raid.escrow_claim).toBeGreaterThan(0);
        expect((await command(h, attacker, 'resolve', id)).json()).toMatchObject({ replay: { cuts: expect.any(Array) } });
        const gross = spendableSuncoins(plant.base_value, plant.strikes.length, plant.good_reactions, plant.weight_grams);
        const fee = terminal === 'preserve' ? 600 : 0;
        await h.store.transaction(async tx => {
          await lockRaidScope(tx, [defender.accountId], [plant.id]);
          await settleFruitTerminal(tx, h.deps, { plantRow: (await tx.get('plants', plant.id))!, terminal, fee });
        });
        const [a, b, settled, daily] = await h.store.read(async tx => Promise.all([
          tx.get('wallets', attacker.accountId), tx.get('wallets', defender.accountId), tx.get('raids', id),
          tx.get('raid_daily_allowances', allowanceKey(attacker.accountId, h.clock.now())),
        ]));
        expect(a!.suncoins).toBe(raid.immediate_transfer + (terminal === 'harvest' ? raid.escrow_claim : 0));
        expect(a!.suncoins + b!.suncoins - 5_000).toBe(terminal === 'harvest' ? gross : terminal === 'shatter' ? shatterPayout(gross) : -fee);
        expect(settled!.claim_state).toBe(terminal === 'harvest' ? 'paid' : 'void');
        expect(daily!.used).toBe(a!.suncoins);
      }
      const ledger = await h.store.read(tx => tx.find('audit_ledger', { currency: 'suncoins' }));
      const batches = new Map<string, number>();
      for (const row of ledger) batches.set(row.tx_id, (batches.get(row.tx_id) ?? 0) + row.delta);
      expect([...batches.values()].every(value => value === 0)).toBe(true);
    } finally { await h.close(); }
  }, 20_000);
});

it('loads pair, revenge, hit-limit, one-success, and Quiet Hours history from separate persisted raids', async () => {
  const h = await createHarness({ clock: raidClock() });
  try {
    await seedSeason(h.deps);
    const [a, b, c, d] = (await accounts(h, 4)) as [Guest, Guest, Guest, Guest];
    const aFruit = await addFruit(h.deps, a);
    const bFruit = await addFruit(h.deps, b);
    const second = await addFruit(h.deps, b);
    const third = await addFruit(h.deps, b);
    const first = await lock(h, a, bFruit.id);
    expect(first.statusCode, first.body).toBe(200);
    const { id, commitAtMs } = first.json<{ id: string; commitAtMs: number }>();
    h.clock.set(commitAtMs);
    await commit(h, a, id);
    await realCuts(h, a, id);
    const receipt = await h.store.read(tx => tx.get('revenge_receipts', id));
    expect(receipt).toMatchObject({ attacker_id: a.accountId, recipient_id: b.accountId, consumed_at: null });
    // Reverse-direction ordinary lock fails even though the original attacker never had an immunity shield.
    expect((await lock(h, b, aFruit.id)).statusCode).toBe(409);
    const revenge = await h.authed(b, { method: 'POST', url: '/v1/raid/revenge', headers: idKey('revenge'),
      payload: { plantId: aFruit.id, receiptId: id } });
    expect(revenge.statusCode, revenge.body).toBe(200);
    const reversal = revenge.json<{ id: string; commitAtMs: number }>();
    h.clock.set(reversal.commitAtMs);
    await commit(h, b, reversal.id);
    await realCuts(h, b, reversal.id);
    expect((await h.store.read(tx => tx.get('revenge_receipts', id)))?.consumed_at).not.toBeNull();
    expect(await h.store.read(tx => tx.get('revenge_receipts', reversal.id))).toBeUndefined();

    // Remove immunity to independently test predicates whose windows otherwise overlap.
    await h.store.transaction(tx => tx.update('accounts', b.accountId, { immunity_until: null }));
    expect((await lock(h, c, bFruit.id)).statusCode).toBe(409);
    const other = await lock(h, c, second.id);
    expect(other.statusCode, other.body).toBe(200);
    expect((await lock(h, d, third.id)).statusCode).toBe(409);

    h.clock.advance(RAID.pairCooldownHours * testHour + minutes);
    const quiet = await addFruit(h.deps, a, { overnight_risk_hold: true });
    const quiet2 = await addFruit(h.deps, a, { overnight_risk_hold: true });
    const localMinute = Math.floor(h.clock.now() % testDay / minutes);
    await h.store.transaction(tx => tx.update('accounts', a.accountId, {
      immunity_until: null, quiet_start_minute: localMinute, quiet_duration_minutes: 510,
    }));
    const overnight = await lock(h, c, quiet.id);
    expect(overnight.statusCode, overnight.body).toBe(200);
    h.clock.set(overnight.json<{ commitAtMs: number }>().commitAtMs);
    await commit(h, c, overnight.json<{ id: string }>().id);
    const vines = await h.store.read(tx => tx.find('raid_vines', { raid_id: overnight.json<{ id: string }>().id }));
    expect(vines.filter(vine => vine.kind === 'trap')).toHaveLength(2);
    expect((await lock(h, d, quiet2.id)).statusCode).toBe(409);
  } finally { await h.close(); }
});

it('applies the daily allowance, gives the defender a trap replay, and brands a Pact breaker', async () => {
  const h = await createHarness({ clock: raidClock() });
  try {
    await seedSeason(h.deps);
    const [a, b, c] = (await accounts(h, 3)) as [Guest, Guest, Guest];
    const fruit = await addFruit(h.deps, b);
    const pact = await h.authed(a, { method: 'POST', url: '/v1/raid/pact', headers: idKey('pact'),
      payload: { action: 'create', accountId: b.accountId } });
    expect(pact.statusCode, pact.body).toBe(200);
    const progress = await h.store.transaction(tx => recordContractSet(tx, h.deps, a.accountId, { id: 'pact', rewards: [1_000, 2_000] }));
    expect(progress).toEqual({ count: 2, shieldEarned: true, bonus: 100 });
    expect((await lock(h, a, fruit.id)).statusCode).toBe(409);
    const broken = await h.authed(a, { method: 'POST', url: '/v1/raid/pact', headers: idKey('break'),
      payload: { action: 'break', plantId: fruit.id } });
    expect(broken.statusCode, broken.body).toBe(200);
    expect(await h.store.read(tx => tx.find('wanted_posters', { oathbreaker_id: a.accountId })))
      .toMatchObject([{ bounty: 'bound_bounty_hunter' }]);
    await h.store.transaction(tx => tx.update('raid_daily_allowances', allowanceKey(a.accountId, h.clock.now()), { used: 999, rewarded: 4 }));
    h.clock.set(broken.json<{ commitAtMs: number }>().commitAtMs);
    await commit(h, a, broken.json<{ id: string }>().id);
    await realCuts(h, a, broken.json<{ id: string }>().id);
    expect(await h.store.read(tx => tx.get('raid_daily_allowances', allowanceKey(a.accountId, h.clock.now()))))
      .toMatchObject({ used: 1_000, rewarded: 5 });

    const trappedFruit = await addFruit(h.deps, c);
    const match = await h.authed(a, { method: 'POST', url: '/v1/raid/lock', headers: idKey('random'), payload: {} });
    expect(match.statusCode, match.body).toBe(200);
    expect(match.json()).toMatchObject({ fruitId: trappedFruit.id });
    const randomRaid = match.json<{ id: string; commitAtMs: number }>();
    h.clock.set(randomRaid.commitAtMs);
    await commit(h, a, randomRaid.id);
    const cut = await command(h, a, 'cut', randomRaid.id, { slot: 5 });
    expect(cut.statusCode, cut.body).toBe(200);
    expect(cut.json()).toMatchObject({ status: 'RESOLVED', cuts: [5], outcome: 'trap', vines: expect.any(Array) });
    expect((await h.store.read(tx => tx.get('plants', trappedFruit.id)))?.hazard_bonus).toBe(true);
    const inbound = await h.authed(c, { method: 'GET', url: '/v1/raid/inbound' });
    expect(inbound.json()).toMatchObject({ inbound: [{ cutOutcomes: ['trap'], replay: { seconds: 6, trapped: true, cuts: [5] } }] });
  } finally { await h.close(); }
});

it('limits repeated NPC wins to the per-account pool and resolves timeouts once', async () => {
  const h = await createHarness({ clock: raidClock() });
  try {
    await seedSeason(h.deps);
    const [attacker] = (await accounts(h, 1)) as [Guest];
    async function npc(key: string) {
      const queued = await h.authed(attacker, { method: 'POST', url: '/v1/raid/lock', headers: idKey(key), payload: {} });
      expect(queued.statusCode, queued.body).toBe(200);
      expect(queued.json()).toMatchObject({ status: 'LOCKED', rival: '[NPC] Collector House' });
      const raid = queued.json<{ id: string; commitAtMs: number }>();
      h.clock.set(raid.commitAtMs);
      return raid.id;
    }
    for (const expected of [RAID.npcPoolPerDay, 0]) {
      const id = await npc('npc-' + expected);
      await commit(h, attacker, id);
      const row = (await h.store.read(tx => tx.get('npc_raid_sessions', id)))!;
      for (const [index, vine] of row.vines.entries()) {
        if (vine.kind !== 'real') continue;
        const cut = await command(h, attacker, 'cut', id, { slot: index });
        expect(cut.statusCode, cut.body).toBe(200);
        if (cut.json()?.status === 'RESOLVED') break;
      }
      expect((await command(h, attacker, 'resolve', id)).json()).toMatchObject({ status: 'RESOLVED', amount: expected });
    }
    const id = await npc('npc-timeout');
    h.clock.advance(RAID.playWindowMinutes * minutes);
    await raidJobs[0]!.run(h.deps);
    await raidJobs[0]!.run(h.deps);
    expect((await command(h, attacker, 'resolve', id)).json()).toMatchObject({ status: 'RESOLVED', amount: 0 });
    const rewards = await h.store.read(tx => tx.find('npc_raid_rewards', { account_id: attacker.accountId }));
    expect(rewards).toHaveLength(3);
    expect(rewards.reduce((sum, reward) => sum + reward.amount, 0)).toBe(RAID.npcPoolPerDay);
  } finally { await h.close(); }
});

