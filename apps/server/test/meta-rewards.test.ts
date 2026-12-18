import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './support.js';

describe.each(['memory', 'pglite'] as const)('%s meta rewards, speed-up, bed expansion, and Day-1 NPC nemesis', store => {
  let h: Awaited<ReturnType<typeof createHarness>>;
  beforeAll(async () => { h = await createHarness({ store }); }, 20_000);
  afterAll(async () => { await h?.close(); });

  it('grants 1 welcome hatch ticket on FTUE, enforces 1/day Gauntlet & Daily Gift caps, and maintains ledger conservation', async () => {
    const guest = await h.guest();
    const ftue = await h.authed(guest, { method: 'POST', url: '/v1/ftue/claim', payload: {} });
    expect(ftue.statusCode, ftue.body).toBe(200);
    expect(ftue.json()).toMatchObject({ welcomeHatchTickets: 1 });

    const meAfterFtue = (await h.authed(guest, { method: 'GET', url: '/v1/me' })).json();
    expect(meAfterFtue.balances.hatchTickets).toBe(1);

    // Day-1 Weekly Nemesis is always present as a named [NPC] rival even before joining a Row.
    const targets = (await h.authed(guest, { method: 'GET', url: '/v1/raid/targets' })).json();
    expect(targets.weeklyNemesis).toMatchObject({ handle: expect.stringMatching(/^\[NPC\] /), npc: true });

    // Welcome Day 1 claims cleanly once and stays idempotent on replay; Day 2 is locked on Day 1.
    const day1 = await h.authed(guest, { method: 'POST', url: '/v1/rewards/welcome/claim', payload: { day: 1 } });
    expect(day1.statusCode, day1.body).toBe(200);
    expect(day1.json()).toMatchObject({ alreadyClaimed: false, reward: { hatchTickets: 1 } });
    const day1Again = await h.authed(guest, { method: 'POST', url: '/v1/rewards/welcome/claim', payload: { day: 1 } });
    expect(day1Again.json()).toMatchObject({ alreadyClaimed: true });
    const day2Locked = await h.authed(guest, { method: 'POST', url: '/v1/rewards/welcome/claim', payload: { day: 2 } });
    expect(day2Locked.statusCode).toBe(409);

    // Daily Free Shop Gift claims once per UTC day.
    const gift = await h.authed(guest, { method: 'POST', url: '/v1/rewards/daily-gift/claim', payload: {} });
    expect(gift.statusCode, gift.body).toBe(200);
    expect(gift.json().alreadyClaimed).toBe(false);
    const giftRepeat = await h.authed(guest, { method: 'POST', url: '/v1/rewards/daily-gift/claim', payload: {} });
    expect(giftRepeat.json().alreadyClaimed).toBe(true);

    // Daily First-Clear Gauntlet Chest pays 150 suncoins + 1 speed-grow fertilizer + 1 contract credit (capped 1/UTC day).
    const gauntlet = await h.authed(guest, {
      method: 'POST', url: '/v1/rewards/gauntlet-daily/claim', payload: { seed: 'seed-1', score: 4200 },
    });
    expect(gauntlet.statusCode, gauntlet.body).toBe(200);
    expect(gauntlet.json()).toMatchObject({
      alreadyClaimed: false,
      reward: { suncoins: 150, fertilizers: 1, contractCredit: 1 },
    });
    const gauntletRepeat = await h.authed(guest, {
      method: 'POST', url: '/v1/rewards/gauntlet-daily/claim', payload: { seed: 'seed-2', score: 9000 },
    });
    expect(gauntletRepeat.json().alreadyClaimed).toBe(true);

    const meAfterGauntlet = (await h.authed(guest, { method: 'GET', url: '/v1/me' })).json();
    expect(meAfterGauntlet.balances.suncoins).toBe(750);
    expect(meAfterGauntlet.balances.hatchTickets).toBe(2);
    expect(meAfterGauntlet.dailyContracts.harvests).toBe(1);

    // Speed-up consumes the Gauntlet Speed-Grow Fertilizer to trim 15m off a growing plant.
    const delta = (await h.authed(guest, { method: 'GET', url: '/v1/sync/delta' })).json();
    const mythicSeed = delta.inventory.seeds.find((s: { rarity: string }) => s.rarity === 'mythic');
    const emptyBed = delta.garden.beds.find((b: { bedId: string }) =>
      !delta.garden.plants.some((p: { bedId: string }) => p.bedId === b.bedId));
    const planted = (await h.authed(guest, {
      method: 'POST', url: '/v1/garden/plant',
      headers: { 'idempotency-key': 'plant-speedup-test' },
      payload: { seedId: mythicSeed.seedId, bedId: emptyBed.bedId },
    })).json();
    const sped = await h.authed(guest, {
      method: 'POST', url: '/v1/garden/speed-up',
      headers: { 'idempotency-key': 'speedup-test-1' },
      payload: { plantId: planted.plantId },
    });
    expect(sped.statusCode, sped.body).toBe(200);
    expect(sped.json().readyAtMs).toBe(planted.readyAtMs - 15 * 60_000);
    expect(sped.json().remainingFertilizers).toBe(0);

    // Bed Expansion unlocks 6 beds for 300 suncoins cleanly.
    const expanded = await h.authed(guest, {
      method: 'POST', url: '/v1/garden/beds/unlock',
      headers: { 'idempotency-key': 'expand-beds-6' },
      payload: {},
    });
    expect(expanded.statusCode, expanded.body).toBe(200);
    expect(expanded.json().unlockedBeds).toEqual([1, 2, 3, 4, 5, 6]);
    expect(expanded.json().paidSuncoins).toBe(300);

    // Verify double-entry conservation holds across every transaction.
    const ledger = await h.store.read(tx => tx.find('audit_ledger'));
    const sums = new Map<string, number>();
    for (const row of ledger) {
      const key = `${row.tx_id}:${row.currency}`;
      sums.set(key, (sums.get(key) ?? 0) + row.delta);
    }
    expect([...sums.values()].every(v => v === 0)).toBe(true);
  });

  it('supports Season Pass Free & Premium dual-track claims with strict entitlement checks', async () => {
    const guest = await h.guest();
    const now = h.clock.now();
    await h.store.transaction(async tx => {
      await tx.insertIfAbsent('seasons', {
        id: 'season-overhaul-test', starts_at: now - 10_000, resets_at: now + 30 * 86_400_000, rules: 'S1',
      });
      await tx.insert('daily_contracts', {
        account_id: guest.accountId, window_id: Math.floor(now / (8 * 3_600_000)), harvests: 4, completed_at: now,
      });
    });

    const status = (await h.authed(guest, { method: 'GET', url: '/v1/rewards/status' })).json();
    expect(status.seasonPass.earnedTier).toBe(1);
    expect(status.seasonPass.hasPremium).toBe(false);

    const freeClaim = await h.authed(guest, {
      method: 'POST', url: '/v1/rewards/season-pass/claim', payload: { track: 'free', tier: 1 },
    });
    expect(freeClaim.statusCode, freeClaim.body).toBe(200);
    expect(freeClaim.json().alreadyClaimed).toBe(false);

    const premBlocked = await h.authed(guest, {
      method: 'POST', url: '/v1/rewards/season-pass/claim', payload: { track: 'premium', tier: 1 },
    });
    expect(premBlocked.statusCode).toBe(403);

    await h.store.transaction(tx => tx.update('accounts', guest.accountId, { season_pass_id: 'season-overhaul-test' }));
    const premClaim = await h.authed(guest, {
      method: 'POST', url: '/v1/rewards/season-pass/claim', payload: { track: 'premium', tier: 1 },
    });
    expect(premClaim.statusCode, premClaim.body).toBe(200);
    expect(premClaim.json().alreadyClaimed).toBe(false);
  });
});
