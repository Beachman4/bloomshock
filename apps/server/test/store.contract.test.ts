import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { utcDay } from '@bloomshock/engine';
import { appendEvent } from '../src/events.js';
import { applyPostings } from '../src/services/wallet.js';
import { migrate } from '../src/store/migrate.js';
import { createHarness, pgliteSource } from './support.js';

describe.each(['memory', 'pglite'] as const)('%s store contract', adapter => {
  let harness: Awaited<ReturnType<typeof createHarness>>;
  beforeAll(async () => { harness = await createHarness({ store: adapter }); }, 20_000);
  afterAll(async () => { await harness?.close(); });

  it('commits, copies rows in and out, and rolls back earlier writes on throw', async () => {
    const guest = await harness.guest();
    const key = guest.accountId;
    const committed = await harness.store.transaction(async tx => {
      await tx.update('accounts', key, { handle: 'SunVine' });
      return tx.get('accounts', key, { forUpdate: true });
    });
    expect(committed?.handle).toBe('SunVine');
    if (!committed) throw new Error('Missing account');
    committed.handle = 'EditedOutside';
    await expect(harness.store.transaction(async tx => {
      await tx.update('accounts', key, { handle: 'WillRollback' });
      await tx.update('wallets', key, { suncoins: 30 });
      throw new Error('abort');
    })).rejects.toThrow('abort');
    expect((await harness.store.read(reader => reader.get('accounts', key)))?.handle).toBe('SunVine');
    expect((await harness.store.read(reader => reader.get('wallets', key)))?.suncoins).toBe(0);
  });

  it('enforces primary and case-insensitive unique conflicts and supports insert-if-absent', async () => {
    const a = await harness.guest();
    const b = await harness.guest();
    await harness.store.transaction(tx => tx.update('accounts', a.accountId, { handle: 'CopperReed' }));
    await expect(harness.store.transaction(tx => tx.update('accounts', b.accountId, { handle: 'cOpPeRrEeD' })))
      .rejects.toMatchObject({ code: 'unique' });
    await expect(harness.store.transaction(tx => tx.insert('wallets', { account_id: a.accountId })))
      .rejects.toMatchObject({ code: 'unique' });
    await harness.store.transaction(async tx => {
      expect(await tx.insertIfAbsent('wallets', { account_id: a.accountId, suncoins: 40 })).toBeUndefined();
      expect((await tx.insertIfAbsent('item_inventory', {
        id: 'winner', account_id: a.accountId, item_id: 'frame', source: 'test', acquired_at: harness.clock.now(),
      }))?.quantity).toBe(1);
      expect(await tx.insertIfAbsent('item_inventory', {
        id: 'winner', account_id: b.accountId, item_id: 'other', source: 'test', acquired_at: harness.clock.now(),
      })).toBeUndefined();
      expect((await tx.get('wallets', a.accountId, { forUpdate: true }))?.suncoins).toBe(0);
    });
    await expect(harness.store.read(reader => reader.get('accounts', a.accountId, { forUpdate: true })))
      .rejects.toMatchObject({ code: 'read_only' });
  });

  it('rejects negative and unsafe money without losing a committed balance', async () => {
    const guest = await harness.guest();
    await harness.grant(guest, 40);
    for (const suncoins of [-1, Number.MAX_SAFE_INTEGER + 1, 1.5]) {
      await expect(harness.store.transaction(tx => tx.update('wallets', guest.accountId, { suncoins })))
        .rejects.toMatchObject({ code: 'constraint' });
    }
    await expect(harness.grant(guest, -41)).rejects.toMatchObject({ code: 'constraint' });
    const account = 'wallet:' + guest.accountId;
    await expect(harness.store.transaction(tx => applyPostings(tx, {
      txId: 'unbalanced', nowMs: harness.clock.now(), reason: 'test',
    }, [
      { account, currency: 'suncoins', delta: 1 },
      { account: 'system', currency: 'essence', delta: -1 },
    ]))).rejects.toMatchObject({ code: 'constraint' });
    expect((await harness.store.read(reader => reader.get('wallets', guest.accountId)))?.suncoins).toBe(40);
    const postings = await harness.store.read(reader => reader.find('audit_ledger', { account_id: guest.accountId }));
    expect(postings.map(entry => entry.delta)).toEqual([40]);
    await expect(harness.store.transaction(tx => tx.delete('audit_ledger', postings[0]!.id)))
      .rejects.toMatchObject({ code: 'constraint' });
  });

  it('accepts engine hatch account names, and preserves purchased and promo legs', async () => {
    const { accountId } = await harness.guest();
    await harness.store.transaction(tx => applyPostings(tx, {
      txId: 'hatch', nowMs: harness.clock.now(), reason: 'test hatch',
    }, [
      { account: 'system:hatchery', currency: 'hatch_ticket', delta: -2 },
      { account: 'account:' + accountId, currency: 'hatch_ticket', delta: 2 },
      { account: 'system:hatchery', currency: 'dewdrops', subledger: 'promo', delta: -20 },
      { account: 'account:' + accountId, currency: 'dewdrops', subledger: 'promo', delta: 20 },
      { account: 'system:hatchery', currency: 'dewdrops', subledger: 'purchased', delta: -30 },
      { account: 'wallet:' + accountId, currency: 'dewdrops', subledger: 'purchased', delta: 30 },
    ]));
    expect(await harness.store.read(reader => reader.get('wallets', accountId)))
      .toMatchObject({ hatch_tickets: 2, dewdrops_promo: 20, dewdrops_purchased: 30 });
  });

  it('limits ranked attempts and leaves archived practice unlimited', async () => {
    const { accountId } = await harness.guest();
    const now = harness.clock.now();
    const attempt = { account_id: accountId, day: 41, revealed_at: now, updated_at: now,
      placement: {}, board: {}, pending: {}, storms: [] };
    await harness.store.transaction(async tx => {
      await tx.insert('daily_storm_days', { day: 41, seed: 'test', published_at: now });
      await tx.insert('daily_storm_attempts', { ...attempt, id: 'ranked-first', ranked: true });
      expect(await tx.insertIfAbsent('daily_storm_attempts', { ...attempt, id: 'ranked-second', ranked: true })).toBeUndefined();
      await tx.insert('daily_storm_attempts', { ...attempt, id: 'practice-1', ranked: false });
      await tx.insert('daily_storm_attempts', { ...attempt, id: 'practice-2', ranked: false });
    });
    expect((await harness.store.read(reader => reader.find('daily_storm_attempts', { account_id: accountId })))
      .map(row => row.id)).toEqual(['practice-1', 'practice-2', 'ranked-first']);
  });

  it('round-trips ad attempts and enforces unique receipts and state timestamps', async () => {
    const { accountId } = await harness.guest();
    const now = harness.clock.now();
    const intended = { kind: 'item', item_id: 'contract_cosmetic_fragment', quantity: 1 } as const;
    const base = { user_id: accountId, placement: 'contract_fragment', reward_payload: { intended, actual: null }, created_at: now } as const;
    const attempt_id = 'ad-store-first';
    const receipt = { transaction_id: 'store-receipt', custom_data: { attempt_id, user_id: accountId }, ad_unit: 'store-unit' };
    const verified = { ssv_transaction_id: receipt.transaction_id, ssv_verified_at: now + 1, ssv_receipt: receipt };
    await harness.store.transaction(async tx => {
      const first = await tx.insert('ad_reward_attempts', { ...base, attempt_id });
      expect(first).toMatchObject({ status: 'started', ssv_receipt: null, client_completed_at: null, granted_at: null, player_notified_at: null });
      await tx.insert('ad_reward_attempts', { ...base, attempt_id: 'ad-store-second' });
      expect(await tx.insertIfAbsent('ad_reward_attempts', { ...base, attempt_id })).toBeUndefined();
      await tx.update('ad_reward_attempts', attempt_id, { ...verified, status: 'ssv_verified' });
    });
    await expect(harness.store.transaction(tx => tx.update('ad_reward_attempts', 'ad-store-second', {
      ...verified, status: 'ssv_verified',
    }))).rejects.toMatchObject({ code: 'unique' });
    await expect(harness.store.transaction(tx => tx.insert('ad_reward_attempts', {
      ...base, attempt_id: 'ad-store-foreign', user_id: 'unknown-account',
    }))).rejects.toMatchObject({ code: 'foreign_key' });
    for (const patch of [
      { ssv_verified_at: null }, { granted_at: now + 1 }, { client_completed_at: now + 1 },
      { ssv_verified_at: now - 1 }, { player_notified_at: now + 1 }, { status: 'granted' },
      { status: 'compensated', granted_at: now }, { status: 'compensated', granted_at: now + 2, player_notified_at: now + 1 },
    ] as const) {
      await expect(harness.store.transaction(tx => tx.update('ad_reward_attempts', attempt_id, patch)))
        .rejects.toMatchObject({ code: 'constraint' });
    }
    const result = await harness.store.transaction(tx => tx.update('ad_reward_attempts', attempt_id, {
      status: 'compensated', granted_at: now + 2, player_notified_at: now + 3, reward_payload: { intended, actual: intended },
    }));
    expect(result).toMatchObject({ status: 'compensated', ssv_receipt: receipt, reward_payload: { actual: intended } });
    expect(await harness.store.read(tx => tx.get('ad_reward_attempts', attempt_id))).toEqual(result);
  });

  it('enforces competitive slot bounds and uniqueness for an account across seasons and guilds', async () => {
    const guest = await harness.guest();
    const now = harness.clock.now();
    const ids = ['competitive-first', 'competitive-second'] as const;
    await harness.store.transaction(async tx => {
      for (const [index, id] of ids.entries()) {
        await tx.insert('seasons', { id, starts_at: now + index, resets_at: now + index + 1, rules: 'S1' });
        await tx.insert('guilds', { id, created_at: now });
      }
    });
    const slot = { account_id: guest.accountId, day: utcDay(now), season_id: ids[0] };
    await harness.store.transaction(async tx => {
      await tx.insert('championship_attempts', { ...slot, attempt_number: 12, score: 1 });
      await tx.insert('guild_cup_attempts', { ...slot, attempt_number: 3, guild_id: ids[0], points: 1 });
      expect(await tx.insertIfAbsent('championship_attempts', {
        ...slot, season_id: ids[1], attempt_number: 12, score: 1,
      })).toBeUndefined();
      expect(await tx.insertIfAbsent('guild_cup_attempts', {
        ...slot, season_id: ids[1], attempt_number: 3, guild_id: ids[1], points: 1,
      })).toBeUndefined();
    });
    for (const attempt_number of [0, 13]) {
      await expect(harness.store.transaction(tx => tx.insert('championship_attempts', { ...slot, attempt_number, score: 1 })))
        .rejects.toMatchObject({ code: 'constraint' });
    }
    for (const attempt_number of [0, 4]) {
      await expect(harness.store.transaction(tx => tx.insert('guild_cup_attempts', {
        ...slot, guild_id: ids[0], attempt_number, points: 1,
      }))).rejects.toMatchObject({ code: 'constraint' });
    }
  });

  it('enforces gene shapes, provenance bounds, Herbarium uniqueness and append-only poll votes', async () => {
    const guest = await harness.guest();
    const now = harness.clock.now();
    const [plant] = await harness.store.read(reader => reader.find('plants', { account_id: guest.accountId }));
    if (!plant) throw new Error('Missing starter plant');
    const seed = { account_id: guest.accountId, species_id: 'sp_common_01', rarity: 'common', kind: 'flora', source: 'test', acquired_at: now } as const;
    await harness.store.transaction(async tx => {
      await tx.insert('seed_inventory', { ...seed, id: 'gene-moon', gene: 'half_moon', gene_pattern: 3 });
      await tx.insert('seed_inventory', { ...seed, id: 'gene-ghost', gene: 'ghost' });
      await tx.insert('daily_gene_rolls', { account_id: guest.accountId, day: utcDay(now), rolls: 8 });
    });
    for (const bad of [{ gene: 'half_moon' }, { gene: 'ghost', gene_pattern: 1 }, { gene_pattern: 2 }, { gene: 'half_moon', gene_pattern: 4 }] as const) {
      await expect(harness.store.transaction(tx => tx.insert('seed_inventory', { ...seed, id: 'bad-' + JSON.stringify(bad), ...bad as unknown as Record<string, never> })))
        .rejects.toMatchObject({ code: 'constraint' });
    }
    await expect(harness.store.transaction(tx => tx.update('daily_gene_rolls', { account_id: guest.accountId, day: utcDay(now) }, { rolls: 9 })))
      .rejects.toMatchObject({ code: 'constraint' });
    await expect(harness.store.transaction(tx => tx.update('plants', plant.id, { gene: 'ghost' })))
      .rejects.toMatchObject({ code: 'constraint' });
    await expect(harness.store.transaction(tx => tx.update('plants', plant.id, { peak_shatter_pp: 101 })))
      .rejects.toMatchObject({ code: 'constraint' });
    const entry = {
      account_id: guest.accountId, plant_id: plant.id, species_id: plant.species_id, art_id: 'rainspoon', rarity: 'common',
      gene: 'ghost', gene_source: 'roll', terminal: 'harvest', weight_grams: 2_000, appraisal: 10, recorded_at: now,
    } as const;
    await harness.store.transaction(async tx => {
      await tx.update('plants', plant.id, { gene: 'ghost', gene_source: 'roll', peak_shatter_pp: 35 });
      await tx.insert('herbarium_entries', { ...entry, id: 'herbarium-1' });
      expect(await tx.insertIfAbsent('herbarium_entries', { ...entry, id: 'herbarium-2' })).toBeUndefined();
      await tx.insert('hold_poll_votes', { code: 'poll', voter_hash: 'v1', prediction: 'shatter', voted_at: now });
      await tx.insert('hold_poll_tallies', { code: 'poll', shatter_count: 1 });
      await tx.insert('specimen_serials', { species_id: 'sp_common_01', last_serial: 1 });
    });
    await expect(harness.store.transaction(tx => tx.update('hold_poll_votes', { code: 'poll', voter_hash: 'v1' }, { prediction: 'survive' })))
      .rejects.toMatchObject({ code: 'constraint' });
    await expect(harness.store.transaction(tx => tx.insert('hold_poll_votes', {
      code: 'poll', voter_hash: 'v2', prediction: 'maybe' as 'survive', voted_at: now,
    }))).rejects.toMatchObject({ code: 'constraint' });
    expect(await harness.store.read(reader => reader.get('plants', plant.id))).toMatchObject({ gene: 'ghost', gene_pattern: null, peak_shatter_pp: 35 });
  });

  it('gives the same outbox ordering and cursor semantics on both adapters', async () => {
    const clock = harness.clock;
    const [first, second] = await harness.store.transaction(async tx => [
      await appendEvent(tx, clock, { topic: 'first', payload: ['json array'] }),
      await appendEvent(tx, clock, { topic: 'second', payload: { ok: true } }),
    ]);
    expect(second.id).toBeGreaterThan(first.id);
    expect(await harness.store.read(reader => reader.find('event_outbox', {}, { gt: { id: first.id }, limit: 1 })))
      .toEqual([second]);
    expect(first.payload).toEqual(['json array']);
  });

  it('shares the purchase key across shop sources and the extension ledger across SOS sources', async () => {
    const defender = await harness.guest();
    const attacker = await harness.guest();
    const now = harness.clock.now();
    await harness.store.transaction(async tx => {
      await tx.insert('shop_epochs', { id: 17, starts_at: now, expires_at: now + 1 });
      await tx.insert('shop_slots', { shop_epoch_id: 17, slot_id: 1, species_id: 'sp_mythic_01',
        rarity: 'mythic', kind: 'flora', base_price: 1_000 });
      const purchase = { account_id: defender.accountId, shop_epoch_id: 17, slot_id: 1,
        paid_suncoins: 1_000, purchased_at: now };
      for (const id of ['seed-live', 'seed-bell-jar']) {
        await tx.insert('seed_inventory', { id, account_id: defender.accountId, species_id: 'sp_mythic_01',
          rarity: 'mythic', kind: 'flora', source: 'test', acquired_at: now });
      }
      await tx.insert('shop_purchases', { ...purchase, id: 'live', source: 'live', seed_id: 'seed-live' });
      expect(await tx.insertIfAbsent('shop_purchases', {
        ...purchase, id: 'bell-jar', source: 'bell_jar', seed_id: 'seed-bell-jar',
      })).toBeUndefined();

      const [plant] = await tx.find('plants', { account_id: defender.accountId });
      for (const suffix of [1, 2, 3]) {
        await tx.insert('raids', {
          id: 'raid-' + suffix, attacker_id: attacker.accountId, defender_id: defender.accountId,
          plant_id: plant!.id, state: 'RESOLVED', locked_at: now, commit_at: now, base_reserve: 0, lantern_escrow: 0,
        });
      }
      const common = { defender_id: defender.accountId, day: utcDay(now), extended_at: now };
      await tx.insert('sos_ledger', { ...common, raid_id: 'raid-1', day_slot: 1 });
      expect(await tx.insertIfAbsent('sos_ledger', { ...common, raid_id: 'raid-1', day_slot: 2 })).toBeUndefined();
      await tx.insert('sos_ledger', { ...common, raid_id: 'raid-2', day_slot: 2 });
      expect(await tx.insertIfAbsent('sos_ledger', { ...common, raid_id: 'raid-3', day_slot: 2 })).toBeUndefined();
    });
    await expect(harness.store.transaction(tx => tx.insert('sos_ledger', {
      defender_id: defender.accountId, day: utcDay(now), extended_at: now, raid_id: 'raid-3', day_slot: 3,
    }))).rejects.toMatchObject({ code: 'constraint' });
  });
});

it('migrates an empty Postgres schema and records a single application on rerun', async () => {
  const { database, source } = await pgliteSource();
  try {
    const before = await database.query("SELECT to_regclass('public.accounts') AS accounts");
    expect(before.rows).toEqual([{ accounts: null }]);
    const expected = ['001_init.sql', '002_ad_rewards.sql', '002_push_segments.sql', '003_replay_exports.sql',
      '004_competitive_modes.sql', '005_account_deletion.sql', '006_ops.sql', '007_purchase_transfer.sql', '008_season_settlement.sql',
      '009_wave0_launch_contracts.sql', '010_wave2a.sql', '011_round4.sql', '012_overhaul_meta.sql', '013_genetics_and_polls.sql',
      '014_oauth_identities.sql'];
    expect(await migrate(source)).toEqual(expected);
    expect(await migrate(source)).toEqual([]);
    const versions = await database.query<{ version: string }>('SELECT version FROM schema_migrations ORDER BY version');
    expect(versions.rows.map(row => row.version)).toEqual(expected);
    const state = await database.query("SELECT to_regclass('public.sos_ledger')::text AS name");
    expect(state.rows).toEqual([{ name: 'sos_ledger' }]);
  } finally {
    await database.close();
  }
}, 20_000);
