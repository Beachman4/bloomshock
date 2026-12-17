import { randomUUID } from 'node:crypto';
import { FIRST_FRONT, utcDay } from '@bloomshock/engine';
import pg from 'pg';
import { expect, it } from 'vitest';
import { plantFromRow } from '../src/services/plants.js';
import { PostgresStore } from '../src/store/index.js';
import { migrate } from '../src/store/migrate.js';
import { createHarness } from './support.js';

async function verifyLaunch(h: Awaited<ReturnType<typeof createHarness>>) {
  const guest = await h.guest();
  const account_id = guest.accountId;
  for (const placement of ['restock_peek', 'shatter_seed', 'extra_replay']) {
    const response = await h.authed(guest, { method: 'POST', url: '/v1/ads/start', payload: { placement } });
    expect(response.statusCode).toBe(400);
  }
  const now = h.clock.now();
  const { store } = h;
  const [ordinary] = await store.read(tx => tx.find('plants', { account_id }));
  expect(ordinary?.provenance).toBe('ordinary');
  const [bed] = await store.read(tx => tx.find('beds', { account_id, number: 1 }));
  const rack = { account_id, day: utcDay(now), rack_number: 1, created_at: now,
    epoch_ids: [101, 102, 103], jars: FIRST_FRONT.deck.slice(0, 3) };
  const record = { account_id, code: 'dare', created_at: now, preview: { kind: 'ghost', archivedDay: 10 },
    committed_result: { score: 999, replayId: 'secret' } } as const;
  await store.transaction(async tx => {
    await tx.update('accounts', account_id, { onboarding_immunity_until: now + FIRST_FRONT.expiryMs });
    await tx.insert('first_front', { account_id, started_at: now, expires_at: now + FIRST_FRONT.expiryMs,
      next_jar_at: now + FIRST_FRONT.fastIntervalMs, deck: FIRST_FRONT.deck, hand: rack.jars });
    const hand = await tx.get('first_front', account_id, { forUpdate: true });
    expect(hand).toMatchObject({ hand: rack.jars, deck: FIRST_FRONT.deck, hand_revision: 0, draw_index: 3 });
    await tx.update('first_front', account_id, { hand_revision: 1, draw_index: 4, hand: FIRST_FRONT.deck.slice(1, 4) });
    expect(await tx.insert('storm_racks', rack)).toEqual({ ...rack, hand_revision: 0 });
    await tx.insert('seed_inventory', { ...FIRST_FRONT.seeds[5]!, account_id, id: 'sprint',
      source: 'first_front', species_id: 'brinewick', acquired_at: now });
    await tx.insert('recipe_counters', { recipe_id: 'one' });
    await tx.insert('recipe_counters', { recipe_id: 'two' });
    await tx.update('recipe_counters', 'one', { last_serial: 1 });
    await tx.insert('recipe_discoveries', { account_id, recipe_id: 'one', plant_id: ordinary!.id, serial: 1, discovered_at: now });
    await tx.insert('challenge_records', record);
    for (const placement of ['restock_peek', 'shatter_seed'] as const) {
      await tx.insert('ad_reward_attempts', { attempt_id: placement, user_id: account_id, placement, created_at: now,
        reward_payload: { intended: { kind: 'item', item_id: placement, quantity: 1 }, actual: null } });
    }
  });
  const planted = await h.authed(guest, { method: 'POST', url: '/v1/garden/plant',
    headers: { 'idempotency-key': 'sprint' }, payload: { seedId: 'sprint', bedId: bed!.id } });
  expect(planted.statusCode, planted.body).toBe(200);
  const id = planted.json().plantId as string;
  const row = await store.read(tx => tx.get('plants', id));
  expect(plantFromRow(row!)).toMatchObject({ provenance: 'first_front', noFractureDrop: true, baseValue: FIRST_FRONT.baseValue });
  expect(row!.weight_grams).toBeGreaterThanOrEqual(50_000);
  expect(await store.read(tx => tx.get('accounts', account_id))).toMatchObject({
    immunity_until: null, onboarding_immunity_until: now + FIRST_FRONT.expiryMs,
  });
  expect(await store.read(tx => tx.get('challenge_records', record.code))).toEqual({ ...record, version: 1 });
  await expect(store.transaction(tx => tx.insert('storm_racks', { ...rack, rack_number: 4 }))).rejects.toMatchObject({ code: 'constraint' });
  const large = { ...rack, rack_number: 2, jars: FIRST_FRONT.deck.slice(0, 5), epoch_ids: [104, 105, 106, 107, 108] };
  await expect(store.transaction(tx => tx.insert('storm_racks', large))).rejects.toMatchObject({ code: 'constraint' });
  await store.transaction(tx => tx.insert('storm_racks', { ...large, created_at: now + 86_400_000, day: rack.day + 1 }));
  await expect(store.transaction(tx => tx.update('plants', id, { provenance: 'ordinary' }))).rejects.toMatchObject({ code: 'constraint' });
  await expect(store.transaction(tx => tx.insert('recipe_discoveries', {
    account_id, recipe_id: 'two', plant_id: id, serial: 1, discovered_at: now,
  }))).rejects.toMatchObject({ code: 'foreign_key' });
  await expect(store.transaction(tx => tx.delete('challenge_records', record.code))).rejects.toMatchObject({ code: 'constraint' });
  const spoiler = { ...record.preview, outcome: 'win' };
  await expect(store.transaction(tx => tx.insert('challenge_records', { ...record, code: 'spoiled', preview: spoiler })))
    .rejects.toMatchObject({ code: 'constraint' });
}

it.each(['memory', 'pglite'] as const)('round-trips launch contracts through %s', async store => {
  const h = await createHarness({ store });
  try { await verifyLaunch(h); } finally { await h.close(); }
}, 30_000);

const connectionString = process.env.TEST_DATABASE_URL;
it.skipIf(!connectionString)('rolls back a failed 009, then migrates and round-trips on PostgreSQL', async () => {
  const schema = 'launch_test_' + randomUUID().replaceAll('-', '');
  const admin = new pg.Pool({ connectionString });
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    await expect(migrate({
      async connect() {
        const client = await pool.connect();
        return {
          async query(sql, params) {
            const result = await client.query(sql, params);
            if (params?.[0] === '009_wave0_launch_contracts.sql') throw new Error('fail before commit');
            return result;
          },
          release: destroy => client.release(destroy),
        };
      },
    })).rejects.toThrow('fail before commit');
    expect((await pool.query("SELECT to_regclass('first_front') AS table_name, to_regtype('ad_placement') AS ad")).rows)
      .toEqual([{ table_name: null, ad: null }]);
    expect((await migrate(pool)).at(-1)).toBe('009_wave0_launch_contracts.sql');
    expect(await migrate(pool)).toEqual([]);
    const h = await createHarness({ overrides: { store: new PostgresStore(pool) } });
    try { await verifyLaunch(h); } finally { await h.close(); }
    await expect(pool.query('DELETE FROM challenge_records')).rejects.toMatchObject({ code: '23514' });
  } finally {
    await pool.end();
    try { await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); } finally { await admin.end(); }
  }
}, 30_000);
