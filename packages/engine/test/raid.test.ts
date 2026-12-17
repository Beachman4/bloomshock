import { describe, expect, it } from 'vitest';
import {
  applyRaidToPlant, applyStrike, armStandingGuard, commitRaid, completePactContract, createRaidPact, cutRaidVine, earnNpcRaidReward, editQuietHours, extendRaid,
  harvestPlant, lockRaid, planStrike, RAID, raidFruitFromPlant, raidAttackerView, raidBeacon, raidEligible, raidGuardSignals, raidHazardAppraisal, raidLocks,
  noteRevengeBeacon, reinforceRaid, resolveRaid, revengeValid, settleRaidFruit, SplitMix64, startRaidGame,
} from '../src/index.js';
import type { LockRaid, Plant, RaidState, TerminalState } from '../src/index.js';

const minute = 60_000;
const day = 1440 * minute;
const clock = { quiet: { startMinute: 1380, durationMinutes: 510 }, offsetMinutes: 0 };
const now = 13 * 60 * minute;

function fixture(suncoins = 400, lantern = true): RaidState {
  return {
    accounts: {
      a: { balance: 0, charges: 2, shields: 0, voluntaryHold: true },
      d: { balance: 500, charges: 0, shields: 1, voluntaryHold: true, ...(lantern ? { lanternBedId: 'bed' } : {}) },
    },
    fruits: { f: { owner: 'd', bedId: 'bed', stacks: 3, suncoins, releasedTransfers: 0 } },
    raids: {}, daily: {}, receipts: {},
  };
}

function locked(state = fixture(), changes: Partial<LockRaid> = {}): RaidState {
  return lockRaid(state, { id: 'r', attacker: 'a', fruitId: 'f', now, clock, randomMatch: true, trapSlot: 0, ...changes });
}

describe('raid rules', () => {
  it.each([
    [{ iris: now - minute }, { iris: now - 2 * minute }, false],
    [{ iris: now - RAID.exGuildHours * 60 * minute }, { iris: now - minute }, true],
    [{ iris: now - minute }, { fern: now - minute }, true],
    [{ iris: now - minute, rose: now }, { fern: now - minute, rose: now - minute }, false],
    [{ ['__proto__']: now }, { ['__proto__']: now - minute }, false],
    [{ ['__proto__']: now }, Object.create({ ['__proto__']: now }) as Record<string, number>, true],
  ] as [Record<string, number>, Record<string, number>, boolean][])(
    'checks former guild memberships in both directions (%j, %j)',
    (aGuilds, bGuilds, eligible) => {
      const a = { ...fixture().accounts.a!, formerGuilds: aGuilds };
      const b = { ...fixture().accounts.d!, formerGuilds: bGuilds };
      expect(raidEligible(a, b, now)).toBe(eligible);
      expect(raidEligible(b, a, now)).toBe(eligible);
    },
  );

  it('refunds the charge atomically for terminal actions and rejects replay', () => {
    for (const terminal of ['harvest', 'shatter', 'preserve', 'graft'] as const) {
      const initial = locked();
      const result = settleRaidFruit(initial, 'f', terminal, now + 10 * minute - 1);
      expect(result.state.raids.r).toMatchObject({ status: 'CANCELLED', reason: terminal });
      expect(result.state.accounts.a?.charges).toBe(2);
      expect(initial.accounts.a?.charges).toBe(1);
      expect(() => settleRaidFruit(result.state, 'f', terminal, now)).toThrow();
      expect(() => settleRaidFruit(initial, 'f', terminal, now + 10 * minute)).toThrow();
    }
  });

  it('keeps P3 settings irrelevant and detects both sides of a crossing Quiet Hours window', () => {
    const state = fixture();
    const account = state.accounts.d!;
    const fruit = state.fruits.f!;
    const settings = { ...clock, p3Muted: true, fatigued: true };
    expect(raidBeacon(account, fruit, settings, now).exposed).toBe(true);
    expect(raidBeacon(account, fruit, settings, day).exposed).toBe(false);
    expect(raidBeacon(account, { ...fruit, overnight: true }, settings, day)).toMatchObject({
      exposed: true, overnightWindow: day - 60 * minute,
    });
    expect(raidBeacon(account, fruit, settings, day + 450 * minute).exposed).toBe(true);
    expect(() => editQuietHours(clock.quiet, 0, 511, now)).toThrow();
    const edited = editQuietHours(clock.quiet, 0, 510, now);
    expect(() => editQuietHours(edited, 0, 0, now + 7 * day - 1)).toThrow();
    expect(editQuietHours(edited, 0, 0, now + 7 * day).durationMinutes).toBe(0);
  });

  it('shares a UTC day SOS ledger between Guard and live taps, and rejects a second extension', () => {
    const initial = armStandingGuard(fixture(), 'd', { id: 'friend', installed: true }, now - day + 1, true);
    const state = locked(initial);
    expect(state.raids.r?.commitAt).toBe(now + 25 * minute);
    expect(state.accounts.d?.guards).toEqual([]);
    expect(() => extendRaid(state, 'r', now, true)).toThrow();
    expect(raidGuardSignals(settleRaidFruit(state, 'f', 'harvest', now).state.raids.r!)).toEqual(['extension', 'saved']);
    expect(raidGuardSignals(settleRaidFruit(state, 'f', 'shatter', now).state.raids.r!)).toEqual(['extension']);
  });

  it('allows a last-millisecond start, limits the freeze, and keeps the layout server-side', () => {
    const committed = commitRaid(locked(), 'r', now + 10 * minute);
    expect(() => startRaidGame(committed, 'r', now + 20 * minute, () => 0)).toThrow();
    const start = now + 20 * minute - 1;
    const state = startRaidGame(committed, 'r', start, () => 0);
    expect(raidAttackerView(state.raids.r!)?.vines[0]).toEqual({ tell: 'trap' });
    expect(raidLocks(state.raids.r!, start + 20_000).weatherFrozen).toBe(false);
    expect(() => cutRaidVine(state, 'r', 0, start + 20_000)).toThrow();
    const trapped = cutRaidVine(state, 'r', 0, start);
    expect(raidHazardAppraisal(trapped.state.fruits.f!, 123)).toBe(141);
    expect(trapped.postings).toEqual([]);
    expect(() => resolveRaid(trapped.state, 'r', start + 20_000)).toThrow();
    expect(resolveRaid(committed, 'r', now + 20 * minute).state.raids.r).toMatchObject({ immediate: 0, claim: 0 });
  });

  it('applies both daily allowance and NPC pool limits and rejects duplicate rewards', () => {
    const first = earnNpcRaidReward(fixture(), 'first', 'a', 400, now);
    const second = earnNpcRaidReward(first.state, 'second', 'a', 200, now);
    expect(second.state.accounts.a?.balance).toBe(500);
    expect(() => earnNpcRaidReward(second.state, 'second', 'a', 200, now)).toThrow();
    expect(earnNpcRaidReward(second.state, 'next', 'a', 600, now + day).state.accounts.a?.balance).toBe(1000);
  });

  it('conserves every terminal branch after randomized cuts and Lantern reservations', () => {
    const random = new SplitMix64(19n).nextDouble;
    const terminals: TerminalState[] = ['harvest', 'shatter', 'preserve', 'graft'];
    for (let index = 0; index < 400; index++) {
      const gross = 1 + Math.floor(random() * 2000);
      const lantern = index % 2 === 0;
      const terminal = terminals[Math.floor(index / 2) % 4]!;
      const before = fixture(gross, lantern);
      const commitAt = now + 10 * minute;
      let state = startRaidGame(commitRaid(locked(before), 'r', commitAt), 'r', commitAt, random);
      const chosen = new Set<number>();
      const traces = [];
      for (let step = 0; step < 3 && state.raids.r?.status === 'COMMITTED'; step++) {
        let slot;
        do { slot = Math.floor(random() * 6); } while (chosen.has(slot));
        chosen.add(slot);
        const result = cutRaidVine(state, 'r', slot, commitAt + step);
        traces.push(...result.postings);
        state = result.state;
      }
      const raid = state.raids.r!;
      expect(raid.status).toBe('RESOLVED');
      if (raid.status !== 'RESOLVED') throw Error('Raid failed to resolve');
      expect(raid.immediate).toBeLessThanOrEqual(Math.floor(gross / 4));
      expect(raid.claim).toBeLessThanOrEqual(lantern ? Math.floor(gross * 35 / 100) - Math.floor(gross / 4) : 0);
      const fee = terminal === 'preserve' || terminal === 'graft' ? 1 : 0;
      const result = settleRaidFruit(state, 'f', terminal, commitAt + 20_000, fee);
      const net = result.state.accounts.a!.balance + result.state.accounts.d!.balance - 500;
      expect(net).toBe(terminal === 'harvest' ? gross : terminal === 'shatter' ? Math.floor(gross / 4) : -fee);
      expect([...traces, ...result.postings].reduce((sum, posting) => sum + posting.delta, 0)).toBe(0);
      expect(result.state.accounts.a?.balance).toBe(raid.immediate + (terminal === 'harvest' ? raid.claim : 0));
    }
  });
});

it('treats a decoy as a spent cut and reserves exact Lantern amounts against a shared cap', () => {
  const seeded = fixture(4000);
  const before = earnNpcRaidReward(seeded, 'npc', 'a', 500, now).state;
  const start = now + 10 * minute;
  const playing = startRaidGame(commitRaid(locked(before), 'r', start), 'r', start, () => 0);
  const real = cutRaidVine(playing, 'r', 1, start).state;
  const decoy = cutRaidVine(real, 'r', 4, start + 1).state;
  const finished = cutRaidVine(decoy, 'r', 2, start + 2).state;
  expect(finished.raids.r).toMatchObject({ status: 'RESOLVED', immediate: 500, claim: 0 });

  const uncapped = startRaidGame(commitRaid(locked(), 'r', start), 'r', start, () => 0);
  const first = cutRaidVine(uncapped, 'r', 1, start).state;
  const second = cutRaidVine(first, 'r', 4, start + 1).state;
  const two = cutRaidVine(second, 'r', 2, start + 2).state;
  expect(two.raids.r).toMatchObject({ immediate: 60, claim: 24, claimState: 'pending' });
  const shatter = settleRaidFruit(two, 'f', 'shatter', start + 3);
  expect(shatter.state.accounts.d?.balance).toBe(540);
  expect(shatter.state.raids.r).toMatchObject({ claimState: 'void' });
  expect(Object.values(shatter.state.daily)[0]?.used).toBe(60);
  expect(() => settleRaidFruit(two, 'f', 'graft', start + 3, 441)).toThrow();
});

it('snapshots Pact rewards at completion and brands a breaker for exactly seven days', () => {
  const original = completePactContract(fixture(), 'a', 'closed', 2000, now - 1).state;
  const pact = createRaidPact(original, 'a', 'd', now);
  expect(() => completePactContract(pact, 'a', 'closed', 2000, now)).toThrow();
  const earned = completePactContract(pact, 'a', 'later', 1960, now).state;
  const capped = completePactContract(earned, 'a', 'last', 1000, now).state;
  expect(capped.accounts.a?.balance).toBe(100);
  expect(() => locked(capped)).toThrow();
  const broken = locked(capped, { breakPact: true });
  expect(broken.accounts.a?.brandedUntil).toBe(now + 7 * day);
  expect(broken.wanted?.a).toEqual({ until: now + 7 * day, bounty: 'bound_bounty_hunter' });
  expect(() => createRaidPact(broken, 'a', 'd', now + 7 * day - 1)).toThrow();
});

const web = { kind: 'web', heldMs: 2000, firstPartyCookie: true,
  distinctIp: true, distinctAsn: true, rateLimitPassed: true } as const;

it('moves a pending Revenge Assist to the receipt only when there was a loss', () => {
  const start = now + 10 * minute;
  const committed = commitRaid(locked(), 'r', start);
  expect(() => reinforceRaid(committed, 'r', { ...web, heldMs: 1999 }, start + minute, start)).toThrow();
  const helped = reinforceRaid(committed, 'r', web, start + minute, start);
  const game = startRaidGame(helped, 'r', start, () => 0);
  const raid = game.raids.r!;
  if (raid.status !== 'COMMITTED' || !raid.game) throw new Error('Expected a live game.');
  const real = raid.game.vines.findIndex(vine => vine.kind === 'real');
  const trap = raid.game.vines.findIndex(vine => vine.kind === 'trap');
  const played = cutRaidVine(game, 'r', real, start + 1).state;
  const settled = resolveRaid(played, 'r', start + 20_000).state;
  expect(settled.receipts.r).toMatchObject({ attacker: 'a', recipient: 'd', assist: true });
  const exhausted = { ...played, daily: { '["a",0]': { used: 1000, rewarded: 5, sos: 0, npc: 0, pact: 0 } } };
  for (const noLoss of [
    cutRaidVine(game, 'r', trap, start + 1).state,
    resolveRaid(helped, 'r', start + 10 * minute).state,
    resolveRaid(exhausted, 'r', start + 20_000).state,
  ]) {
    expect(noLoss.receipts.r).toBeUndefined();
    expect(noLoss.pendingAssists?.r).toBeUndefined();
  }
  expect(settled.pendingAssists?.r).toBeUndefined();
});

it('limits extended Revenge to the first beacon fruit through the seventh day', () => {
  const base = fixture();
  const fruit = { ...base.fruits.f!, owner: 'a' };
  const state: RaidState = { ...base, accounts: { ...base.accounts, d: { ...base.accounts.d!, charges: 1 } },
    fruits: { f: fruit, later: fruit }, receipts: { loss: { attacker: 'a', recipient: 'd', issuedAt: now } } };
  const lock = (current: RaidState, fruitId: string, at: number) =>
    locked(current, { attacker: 'd', fruitId, now: at, revenge: 'loss' });
  const late = now + 30 * 60 * minute;
  expect(lock(state, 'f', now + minute).raids.r?.status).toBe('LOCKED');
  expect(() => lock(state, 'f', late)).toThrow('This Revenge raid is no longer available');
  const noted = noteRevengeBeacon(state, 'a', late, 'f');
  expect(noted.receipts.loss).toMatchObject({ nextBeaconAt: late, nextBeaconFruitId: 'f' });
  expect(lock(noted, 'f', late + 5 * minute).raids.r?.status).toBe('LOCKED');
  const another = noteRevengeBeacon(noted, 'a', late + minute, 'later');
  expect(() => lock(another, 'later', late + 5 * minute)).toThrow('This Revenge raid is no longer available');
  const early = noteRevengeBeacon(state, 'a', now + minute, 'f');
  expect(() => lock(early, 'f', now + 25 * 60 * minute)).toThrow('This Revenge raid is no longer available');
  expect(revengeValid(state.receipts.loss!, now + 7 * day)).toBe(false);
  expect(() => lock(noted, 'f', now + 7 * day)).toThrow('This Revenge raid is no longer available');
});

it('rejects a Quiet Hours change that would combine too much old and new quiet time', () => {
  const noon = 12 * 60 * minute;
  expect(() => editQuietHours(clock.quiet, 720, 510, noon)).toThrow('more than 8.5 quiet hours in one day');
});

it.each(['none', 'transfer', 'lantern'] as const)('agrees on Harvest and Shatter settlement after %s', mode => {
  const plant: Plant = { id: 'f', rarity: 'epic', baseValue: 120, weightGrams: 1000,
    strikes: ['rain', 'lightning', 'blood_moon'], goodReactions: 2, checksUsed: 3,
    glassShell: false, overloadUsed: true, releasedTransfers: 0, beaconCloakedUntilMs: now };
  const fruit = raidFruitFromPlant(plant, { owner: 'd', bedId: 'bed' });
  expect(fruit).toMatchObject({ stacks: 3, suncoins: 1348, cloakUntil: now, releasedTransfers: 0 });
  const base = fixture(0, mode === 'lantern');
  let state = { ...base, fruits: { f: fruit } } as RaidState;
  const start = now + 10 * minute;
  if (mode !== 'none') {
    state = commitRaid(locked(state), 'r', start);
    expect(applyRaidToPlant(plant, state, start)).toMatchObject({ harvestDisabled: true, weatherFrozen: true });
    state = startRaidGame(state, 'r', start, () => 0);
    const raid = state.raids.r!;
    if (raid.status !== 'COMMITTED' || !raid.game) throw new Error('Expected a live game.');
    const slot = raid.game.vines.findIndex(vine => vine.kind === 'real');
    state = resolveRaid(cutRaidVine(state, 'r', slot, start + 1).state, 'r', start + 20_000).state;
  }
  const at = start + 20_000;
  const updated = applyRaidToPlant(plant, state, at);
  expect(updated).toMatchObject({ harvestDisabled: false, weatherFrozen: false });
  const harvest = harvestPlant(updated, { nowMs: at, account: 'wallet:d', escrowAccount: 'wallet:a' });
  const shatter = applyStrike(updated, planStrike(updated, 'frost', at)!, { nowMs: at, failed: true, account: 'wallet:d' });
  for (const [terminal, chemistry] of [['harvest', harvest], ['shatter', shatter]] as const) {
    const settled = settleRaidFruit(state, 'f', terminal, at);
    const payouts = (postings: typeof settled.postings) => postings.filter(posting => posting.delta > 0);
    expect(payouts(settled.postings).slice().sort((a, b) => a.account.localeCompare(b.account)))
      .toEqual(payouts(chemistry.postings).slice().sort((a, b) => a.account.localeCompare(b.account)));
    expect(applyRaidToPlant(updated, settled.state, at)).toMatchObject({ terminal, escrowClaim: 0 });
  }
});
