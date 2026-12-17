import { SKU_REGISTRY } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { guildJobs } from '../src/services/guild.js';
import type { TotemSku } from '../src/services/guild.js';
import { createHarness } from './support.js';
import type { Guest } from './support.js';
import { enableRaidAccount, idKey, raidClock } from './raid-fixture.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;

async function joinable(h: Harness) {
  const player = await h.guest();
  await enableRaidAccount(h.store, player, h.clock.now());
  const row = await h.authed(player, { method: 'POST', url: '/v1/row/create' });
  expect(row.statusCode, row.body).toBe(200);
  return player;
}

async function createGuild(h: Harness, owner: Guest) {
  const guild = await h.authed(owner, { method: 'POST', url: '/v1/guild/create', payload: { name: 'Conservatory Society' } });
  expect(guild.statusCode, guild.body).toBe(200);
  return guild.json<{ guildId: string }>().guildId;
}

function reserve(h: Harness, who: Guest, key: string, sku: TotemSku = 'bs_totem_9999') {
  return h.authed(who, { method: 'POST', url: '/v1/guild/storm/reserve', headers: idKey(key), payload: { sku } });
}

function activate(h: Harness, who: Guest, reservationId: string, transactionId: string, sku: TotemSku = 'bs_totem_9999') {
  return h.authed(who, {
    method: 'POST', url: '/v1/guild/storm/activate', payload: { sku, transactionId, reservationId },
  });
}

function purchase(h: Harness, who: Guest, transactionId: string, sku: TotemSku = 'bs_totem_9999') {
  return h.store.transaction(tx => tx.insert('purchases', {
    id: h.deps.ids.next(), account_id: who.accountId, store: 'apple', store_transaction_id: transactionId, sku_id: sku,
    purchased_at: h.clock.now(),
  }));
}

describe.each(['memory', 'pglite'] as const)('guild storm transactions on %s', store => {
  it('reserves the slot once, accepts a verified purchase once and preserves the exact fallback', async () => {
    const h = await createHarness({ store, clock: raidClock() });
    try {
      const owner = await joinable(h);
      const guest = await joinable(h);
      const guildId = await createGuild(h, owner);
      const joined = await h.authed(guest, { method: 'POST', url: '/v1/guild/join', payload: { guildId } });
      expect(joined.statusCode, joined.body).toBe(200);

      const racing = await Promise.all([owner, guest].map(who => reserve(h, who, who.accountId)));
      expect(racing.map(result => result.statusCode).sort()).toEqual([200, 409]);
      const winner = racing[0]!.statusCode === 200 ? owner : guest;
      const winning = racing.find(result => result.statusCode === 200)!.json<{ reservationId: string }>();
      expect((await activate(h, winner, winning.reservationId, 'unverified')).statusCode).toBe(409);
      await purchase(h, winner, 'first');
      const accepted = await Promise.all([activate(h, winner, winning.reservationId, 'first'), activate(h, winner, winning.reservationId, 'first')]);
      expect(accepted.map(result => result.statusCode)).toEqual([200, 200]);
      expect(accepted[0]!.json()).toEqual(accepted[1]!.json());
      expect(await h.store.read(tx => tx.get('guild_monuments', guildId))).toMatchObject({ tier: 1 });
      expect(await h.store.read(tx => tx.find('guild_monument_honor_roll', { guild_id: guildId }))).toHaveLength(1);
      expect(await h.store.read(tx => tx.find('job_outbox', { topic: 'push.guild_totems' }))).toHaveLength(1);

      h.clock.advance(SKU_REGISTRY.bs_totem_9999.entitlements.durationMinutes * 60_000 + 1);
      await guildJobs[0]!.run(h.deps);
      for (const sku of ['bs_totem_1999', 'bs_totem_4999', 'bs_totem_9999'] as const) {
        const pending = await reserve(h, winner, 'expire-' + sku, sku);
        expect(pending.statusCode, pending.body).toBe(200);
        const { reservationId, expiresAtMs } = pending.json<{ reservationId: string; expiresAtMs: number }>();
        await purchase(h, winner, 'expired-' + sku, sku);
        h.clock.set(expiresAtMs);
        const first = await activate(h, winner, reservationId, 'expired-' + sku, sku);
        const replay = await activate(h, winner, reservationId, 'expired-' + sku, sku);
        expect(first.statusCode, first.body).toBe(200);
        expect(first.json()).toEqual({ status: 'fallback', purchasedDewdrops: SKU_REGISTRY[sku].fulfillmentFailure.dewdrops.amount });
        expect(replay.json()).toEqual(first.json());
      }
      expect(await h.store.read(tx => tx.get('wallets', winner.accountId))).toMatchObject({
        dewdrops_purchased: 20_800, dewdrops_promo: 0,
      });
    } finally { await h.close(); }
  }, 20_000);
});

it('discloses Tier X sponsorship on reserve and engraves a dated Honor Roll without advancing the Monument', async () => {
  const h = await createHarness({ clock: raidClock() });
  try {
    const owner = await joinable(h);
    const guildId = await createGuild(h, owner);
    await h.store.transaction(tx => tx.insert('guild_monuments', { guild_id: guildId, tier: 9, updated_at: h.clock.now() }));
    const ninth = await reserve(h, owner, 'upgrade');
    expect(ninth.statusCode, ninth.body).toBe(200);
    expect(ninth.json()).toMatchObject({ sponsorshipOnly: false });
    await purchase(h, owner, 'tier-x');
    const upgrade = await activate(h, owner, ninth.json<{ reservationId: string }>().reservationId, 'tier-x');
    expect(upgrade.statusCode, upgrade.body).toBe(200);
    expect(await h.store.read(tx => tx.get('guild_monuments', guildId))).toMatchObject({ tier: 10 });

    h.clock.advance(SKU_REGISTRY.bs_totem_9999.entitlements.durationMinutes * 60_000 + 1);
    const pending = await reserve(h, owner, 'honor-roll');
    expect(pending.statusCode, pending.body).toBe(200);
    expect(pending.json()).toMatchObject({ sponsorshipOnly: true, disclosure: expect.stringContaining('Honor Roll') });
    const verified = await purchase(h, owner, 'sponsorship');
    const committed = await activate(h, owner, pending.json<{ reservationId: string }>().reservationId, 'sponsorship');
    expect(committed.statusCode, committed.body).toBe(200);
    expect(await h.store.read(tx => tx.get('guild_monuments', guildId))).toMatchObject({ tier: 10 });
    expect(await h.store.read(tx => tx.find('guild_monument_honor_roll', { purchase_id: verified.id }))).toMatchObject([
      { sponsor_id: owner.accountId, sponsor_handle: expect.stringMatching(/^Player_/), tier: 10, sponsorship_only: true, engraved_at: h.clock.now() },
    ]);
  } finally { await h.close(); }
});

