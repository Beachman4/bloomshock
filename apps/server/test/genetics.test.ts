import { GENES, utcDay } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { purgeDeletedAccounts } from '../src/services/account-deletion.js';
import { placeNpcBid } from '../src/services/auction.js';
import { assignGene, herbariumGoals, HERBARIUM_GOALS, roofBreakerBucket } from '../src/services/genetics.js';
import { awardMysteryBulb } from '../src/services/daily-storm.js';
import { weatherEpochSeed } from '../src/events.js';
import { weatherEpochId, weatherEpochMs } from '../src/services/weather.js';
import type { SeedInventoryRow } from '../src/store/index.js';
import { createHarness } from './support.js';
import type { Guest } from './support.js';
import { enableRaidAccount, idKey, raidClock, seedSeason, testDay } from './raid-fixture.js';

type Harness = Awaited<ReturnType<typeof createHarness>>;

const useGarden = (h: Harness, guest: Guest, route: string, payload: object, key = h.deps.ids.next()) =>
  h.authed(guest, { method: 'POST', url: '/v1/garden/' + route, payload, headers: { 'idempotency-key': key } });
const delta = (h: Harness, guest: Guest) => h.authed(guest, { method: 'GET', url: '/v1/sync/delta?cursor=0' });

async function clearEpochs(h: Harness, count = 1, weather: 'clear' | 'rain' | 'frost' = 'clear') {
  const start = weatherEpochId(h.clock.now());
  await h.store.transaction(async tx => {
    for (let index = 0; index < count; index++) {
      const id = start + index;
      if (await tx.get('weather_epochs', id)) continue;
      await tx.insert('weather_epochs', {
        id, starts_at: id * weatherEpochMs, epoch_seed: weatherEpochSeed(h.deps.config.serverSecret, id), weather, wind: 'N',
      });
    }
  });
}

function seedRow(accountId: string, id: string, overrides: Partial<SeedInventoryRow> = {}): SeedInventoryRow {
  return {
    id, account_id: accountId, species_id: 'sp_common_01', rarity: 'common', kind: 'flora', buy_price: 0, growth_override_ms: null,
    weight_floor_grams: null, provenance: 'ordinary', purchased_entitlement: false, no_fracture_drop: false, bound: false,
    exhibition_only: false, source: 'shop', acquired_at: 0, redeemed_at: null, revoked_at: null, purchase_id: null,
    gene: null, gene_pattern: null, ...overrides,
  };
}

describe.each(['memory', 'pglite'] as const)('Genes / Variants on the server (%s)', store => {
  it('scripts an account-bound Day-1 Half-Moon on the accelerated sprout, hidden until it unfurls', async () => {
    const h = await createHarness({ store });
    try {
      const guest = await h.guest();
      await clearEpochs(h, 4);
      expect((await h.authed(guest, { method: 'POST', url: '/v1/ftue/claim', payload: {} })).statusCode).toBe(200);
      const seeds = await h.store.read(tx => tx.find('seed_inventory', { account_id: guest.accountId }));
      const sprout = seeds.find(seed => seed.source === 'ftue_accelerated_sprout')!;
      const [bed] = await h.store.read(tx => tx.find('beds', { account_id: guest.accountId, number: 1 }));
      const planted = await useGarden(h, guest, 'plant', { seedId: sprout.id, bedId: bed!.id });
      expect(planted.statusCode, planted.body).toBe(200);
      expect(planted.json()).not.toHaveProperty('gene');
      const row = await h.store.read(tx => tx.get('plants', planted.json().plantId));
      expect(row).toMatchObject({ gene: 'half_moon', gene_source: 'day1_intro', bound: true });
      expect(row!.gene_pattern).toBeGreaterThanOrEqual(0);
      h.clock.advance(180_000);
      const synced = await delta(h, guest);
      const view = synced.json().garden.plants.find((plant: { plantId: string }) => plant.plantId === row!.id);
      expect(view).toMatchObject({ gene: 'half_moon', genePattern: row!.gene_pattern, geneIntro: true });
      const harvest = await useGarden(h, guest, 'harvest', { plantId: row!.id });
      expect(harvest.statusCode, harvest.body).toBe(200);
      expect(harvest.json().trophy).toMatchObject({ gene: 'half_moon', provenance: 'earned' });
      expect(harvest.json().herbariumEntryId).toEqual(expect.any(String));
      const trophy = await h.store.read(tx => tx.find('trophies', { plant_id: row!.id }));
      expect(trophy[0]).toMatchObject({ tradeable: false, gene: 'half_moon', gene_source: 'day1_intro', serial: 1 });
      const herbarium = await h.authed(guest, { method: 'GET', url: '/v1/herbarium' });
      expect(herbarium.statusCode, herbarium.body).toBe(200);
      expect(herbarium.json().entries).toHaveLength(1);
      expect(herbarium.json().entries[0]).toMatchObject({ gene: 'half_moon', source: 'day1_intro', terminal: 'harvest' });
      // The scripted reveal is excluded from organic discovery goals.
      expect(herbarium.json().goals.find((goal: { id: string }) => goal.id === 'first_light')).toMatchObject({ progress: 0, unlocked: false });
      // A second accelerated sprout never repeats the intro.
      const repeat = await h.store.transaction(async tx => {
        const account = (await tx.get('accounts', guest.accountId))!;
        return assignGene(tx, h.deps, account, seedRow(guest.accountId, 'again', { source: 'ftue_accelerated_sprout' }), h.clock.now());
      });
      expect(repeat).toBeNull();
    } finally { await h.close(); }
  }, 30_000);

  it('rolls only the first 8 earned ordinary flora seeds per UTC day and skips paid, tutorial, graft and experiment seeds', async () => {
    const h = await createHarness({ store });
    try {
      const guest = await h.guest();
      const now = h.clock.now();
      const results = await h.store.transaction(async tx => {
        const account = (await tx.get('accounts', guest.accountId))!;
        const excluded = [
          seedRow(guest.accountId, 'paid', { purchased_entitlement: true }),
          seedRow(guest.accountId, 'graft', { source: 'graft' }),
          seedRow(guest.accountId, 'experiment', { provenance: 'experiment' }),
          seedRow(guest.accountId, 'tutorial', { source: 'ftue_welcome_mythic' }),
          seedRow(guest.accountId, 'reed', { kind: 'copper_reed' }),
          seedRow(guest.accountId, 'exhibition', { exhibition_only: true }),
        ];
        const skipped = [];
        for (const seed of excluded) skipped.push(await assignGene(tx, h.deps, account, seed, now));
        const rolled = [];
        for (let i = 0; i < 12; i++) rolled.push(await assignGene(tx, h.deps, account, seedRow(guest.accountId, 'earned-' + i), now));
        return { skipped, rolled, counter: await tx.get('daily_gene_rolls', { account_id: guest.accountId, day: utcDay(now) }) };
      });
      expect(results.skipped.every(result => result === null)).toBe(true);
      expect(results.counter?.rolls).toBe(GENES.dailyPlantCap);
      expect(results.rolled.slice(8).every(result => result === null)).toBe(true);
      for (const result of results.rolled) if (result) {
        expect(result.gene_source).toBe('roll');
        expect(result.gene === 'half_moon' ? result.gene_pattern !== null : result.gene_pattern === null).toBe(true);
      }
      // A new UTC day refills the cap.
      const tomorrow = await h.store.transaction(async tx => {
        const account = (await tx.get('accounts', guest.accountId))!;
        await assignGene(tx, h.deps, account, seedRow(guest.accountId, 'tomorrow'), now + 86_400_000);
        return tx.get('daily_gene_rolls', { account_id: guest.accountId, day: utcDay(now) + 1 });
      });
      expect(tomorrow?.rolls).toBe(1);
    } finally { await h.close(); }
  }, 30_000);

  it('refuses to graft a sterile Ghost with GHOST_STERILE', async () => {
    const h = await createHarness({ store });
    try {
      const guest = await h.guest();
      await clearEpochs(h, 2);
      expect((await h.authed(guest, { method: 'POST', url: '/v1/ftue/claim', payload: {} })).statusCode).toBe(200);
      const now = h.clock.now();
      const [starter] = await h.store.read(tx => tx.find('plants', { account_id: guest.accountId }));
      const [bed] = await h.store.read(tx => tx.find('beds', { account_id: guest.accountId, number: 3 }));
      await h.store.transaction(async tx => {
        await tx.update('accounts', guest.accountId, { created_at: now - 5 * 86_400_000 });
        await tx.update('plants', starter!.id, { gene: 'ghost', gene_source: 'roll', ready_at: now, planted_at: now });
        await tx.insert('plants', {
          id: 'partner', account_id: guest.accountId, bed_id: bed!.id, species_id: 'sp_common_02', rarity: 'common', kind: 'flora',
          planted_at: now, ready_at: now, base_value: 100, weight_grams: 2_000,
        });
        await tx.insert('plant_cells', { plant_id: 'partner', bed_id: bed!.id });
      });
      const graft = await useGarden(h, guest, 'graft', { plantId: starter!.id, partnerPlantId: 'partner' });
      expect(graft.statusCode, graft.body).toBe(409);
      expect(graft.json().error.code).toBe('GHOST_STERILE');
    } finally { await h.close(); }
  }, 30_000);

  it('applies Ghost +10% fragility to strikes, tracks peak shatter odds beaten and stamps provenance', async () => {
    const h = await createHarness({ store });
    try {
      const guest = await h.guest();
      const [plant] = await h.store.read(tx => tx.find('plants', { account_id: guest.accountId }));
      await h.store.transaction(tx => tx.update('plants', plant!.id, { gene: 'ghost', gene_source: 'roll', strikes: ['rain'], checks_used: 1 }));
      const start = weatherEpochId(h.clock.now());
      await h.store.transaction(async tx => {
        for (const [index, weather] of (['clear', 'aurora', 'blood_moon'] as const).entries()) {
          const id = start + index;
          await tx.insert('weather_epochs', { id, starts_at: id * weatherEpochMs, epoch_seed: weatherEpochSeed(h.deps.config.serverSecret, id), weather, wind: 'N' });
        }
      });
      h.clock.advance(2 * weatherEpochMs);
      const synced = await delta(h, guest);
      expect(synced.statusCode, synced.body).toBe(200);
      const after = await h.store.read(tx => tx.get('plants', plant!.id));
      if (after!.state === 'SHATTER') {
        expect(after!.peak_shatter_pp).toBe(0);
      } else {
        // Aurora on rain is a 0% neutral second strike for an ordinary plant; Ghost makes it 10%.
        expect(after!.strikes).toEqual(['rain', 'aurora']);
        expect(after!.peak_shatter_pp).toBe(10);
        expect(synced.json().nextPrompt.shatterPercent).toBeGreaterThanOrEqual(10);
        const harvest = await h.authed(guest, { method: 'POST', url: '/v1/garden/queued-strike/resolve', payload: {
          promptId: synced.json().nextPrompt.promptId, choice: 'harvest',
        } });
        expect(harvest.statusCode, harvest.body).toBe(200);
        const [trophy] = await h.store.read(tx => tx.find('trophies', { plant_id: plant!.id }));
        expect(trophy).toMatchObject({ gene: 'ghost', storms_survived: 2, peak_shatter_pp: 10, weight_grams: after!.weight_grams });
        expect(trophy!.appraisal).toBeGreaterThan(trophy!.base_appraisal!);
        expect(trophy!.appraisal).toBeLessThanOrEqual(trophy!.base_appraisal! * 3 + 1);
      }
    } finally { await h.close(); }
  }, 30_000);

  it('scrubs cultivated_by on trophies owned by another account on deleteAccount and redacts retained plant genes on purge', async () => {
    const h = await createHarness({ store });
    try {
      const grower = await h.guest();
      const buyer = await h.guest();
      const now = h.clock.now();
      expect((await h.authed(grower, { method: 'POST', url: '/v1/profile/handle', payload: { handle: 'GrowerAlpha' } })).statusCode).toBe(200);
      const [plant] = await h.store.read(tx => tx.find('plants', { account_id: grower.accountId }));
      await h.store.transaction(async tx => {
        await tx.update('plants', plant!.id, {
          gene: 'half_moon', gene_pattern: 2, gene_source: 'roll', peak_shatter_pp: 45, state: 'HARVEST', terminal_at: now,
        });
        await tx.insert('trophies', {
          id: 'traded-trophy', account_id: buyer.accountId, plant_id: plant!.id, species_id: 'sp_common_01',
          appraisal: 1_200, base_appraisal: 600, provenance: 'earned', created_at: now,
          gene: 'half_moon', gene_pattern: 2, gene_source: 'roll', storms_survived: 2, peak_shatter_pp: 45,
          weight_grams: 4_000, cultivated_by: 'GrowerAlpha', serial: 3,
        });
      });
      const deleted = await h.authed(grower, { method: 'DELETE', url: '/v1/accounts/me', payload: { confirm: true } });
      expect(deleted.statusCode, deleted.body).toBe(200);
      expect(await h.store.read(tx => tx.get('trophies', 'traded-trophy'))).toMatchObject({
        account_id: buyer.accountId, cultivated_by: null, gene: 'half_moon', serial: 3,
      });
      h.clock.advance(31 * 86_400_000);
      await purgeDeletedAccounts(h.deps);
      expect(await h.store.read(tx => tx.get('trophies', 'traded-trophy'))).toMatchObject({
        account_id: buyer.accountId, cultivated_by: null,
      });
      expect(await h.store.read(tx => tx.get('plants', plant!.id))).toMatchObject({
        species_id: 'deleted_specimen', gene: null, gene_pattern: null, gene_source: null, peak_shatter_pp: 0,
      });
    } finally { await h.close(); }
  }, 30_000);
});

describe('Herbarium, Mystery Bulbs, auctions, polls and the Roof-Breaker badge', () => {
  it('records preserved and harvested genetic specimens and unlocks claimable curated goals', async () => {
    const h = await createHarness();
    try {
      const guest = await h.guest();
      const locked = await h.authed(guest, { method: 'POST', url: '/v1/rewards/herbarium/claim', payload: { goalId: 'first_light' } });
      expect(locked.statusCode).toBe(409);
      expect(locked.json().error.code).toBe('HERBARIUM_GOAL_LOCKED');
      const [plant] = await h.store.read(tx => tx.find('plants', { account_id: guest.accountId }));
      await h.grant(guest, 1_000);
      await h.store.transaction(tx => tx.update('plants', plant!.id, { gene: 'half_moon', gene_pattern: 2, gene_source: 'roll' }));
      await clearEpochs(h, 2);
      h.clock.set(plant!.ready_at + 1);
      const preserve = await useGarden(h, guest, 'preserve', { plantId: plant!.id });
      expect(preserve.statusCode, preserve.body).toBe(200);
      const status = await h.authed(guest, { method: 'GET', url: '/v1/rewards/status' });
      expect(status.statusCode, status.body).toBe(200);
      expect(status.json().herbarium.recorded).toBe(1);
      expect(status.json().herbarium.goals).toHaveLength(6);
      expect(status.json().herbarium.goals.find((goal: { id: string }) => goal.id === 'first_light')).toMatchObject({ unlocked: true, claimed: false });
      const claim = await h.authed(guest, { method: 'POST', url: '/v1/rewards/herbarium/claim', payload: { goalId: 'first_light' } });
      expect(claim.statusCode, claim.body).toBe(200);
      expect(claim.json()).toMatchObject({ alreadyClaimed: false, reward: { promoDewdrops: 60 } });
      const again = await h.authed(guest, { method: 'POST', url: '/v1/rewards/herbarium/claim', payload: { goalId: 'first_light' } });
      expect(again.json().alreadyClaimed).toBe(true);
    } finally { await h.close(); }
  }, 30_000);

  it('keeps all 6 curated goals attainable', () => {
    const entries = [
      { gene: 'half_moon', gene_pattern: 0, species_id: 'sp_common_01', rarity: 'common' },
      { gene: 'half_moon', gene_pattern: 1, species_id: 'sp_common_02', rarity: 'common' },
      { gene: 'half_moon', gene_pattern: 2, species_id: 'sp_rare_01', rarity: 'rare' },
      { gene: 'half_moon', gene_pattern: 3, species_id: 'sp_rare_02', rarity: 'rare' },
      { gene: 'ghost', gene_pattern: null, species_id: 'sp_common_03', rarity: 'common', storms_survived: 2 },
    ].map(entry => ({ storms_survived: 0, gene_source: 'roll' as const, ...entry })) as Parameters<typeof herbariumGoals>[0];
    expect(HERBARIUM_GOALS).toHaveLength(6);
    expect(herbariumGoals(entries, new Set()).every(goal => goal.unlocked)).toBe(true);
    const intro = entries.map(entry => ({ ...entry, gene_source: 'day1_intro' as const }));
    expect(herbariumGoals(intro, new Set()).some(goal => goal.unlocked)).toBe(false);
  });

  it('awards one bound Mystery Bulb per UTC day for Silver, Gold or Storm medals and plants it with its gene', async () => {
    const h = await createHarness();
    try {
      const guest = await h.guest();
      const now = h.clock.now();
      const results = await h.store.transaction(async tx => [
        await awardMysteryBulb(tx, h.deps, guest.accountId, 'Bronze', now),
        await awardMysteryBulb(tx, h.deps, guest.accountId, 'Silver', now),
        await awardMysteryBulb(tx, h.deps, guest.accountId, 'Gold', now + 1),
        await awardMysteryBulb(tx, h.deps, guest.accountId, 'Storm', now + 86_400_000),
      ]);
      expect(results[0]).toBeNull();
      expect(results[1]).toMatchObject({ source: 'daily_storm_mystery_bulb', gene: 'half_moon', bound: true });
      expect(results[2]).toBeNull();
      expect(['half_moon', 'ghost']).toContain(results[3]!.gene);
      const synced = await delta(h, guest);
      expect(synced.json().inventory.seeds.find((seed: { seedId: string }) => seed.seedId === results[1]!.id))
        .toMatchObject({ mysteryBulb: true });
      expect(JSON.stringify(synced.json().inventory.seeds)).not.toMatch(/half_moon|ghost/);
      const planted = await h.store.transaction(async tx => assignGene(tx, h.deps, (await tx.get('accounts', guest.accountId))!, results[1]!, now));
      expect(planted).toMatchObject({ gene: 'half_moon', gene_source: 'mystery_bulb' });
      expect(await h.store.read(tx => tx.get('daily_gene_rolls', { account_id: guest.accountId, day: utcDay(now) }))).toBeUndefined();
    } finally { await h.close(); }
  });

  it('exposes gene provenance on auctions, filters by gene and keeps NPC valuation at 1.00×', async () => {
    const h = await createHarness({ clock: raidClock() });
    try {
      await seedSeason(h.deps);
      const seller = await h.guest();
      await enableRaidAccount(h.store, seller, h.clock.now());
      await h.grant(seller, 2_000);
      const now = h.clock.now();
      const trophies = await h.store.transaction(async tx => [
        await tx.insert('trophies', { id: 'ghost-trophy', account_id: seller.accountId, species_id: 'sp_epic_01', appraisal: 12_000,
          base_appraisal: 4_000, gene: 'ghost', gene_source: 'roll', provenance: 'earned', created_at: now, storms_survived: 3,
          peak_shatter_pp: 55, weight_grams: 12_000, cultivated_by: 'GhostGrower', serial: 7 }),
        await tx.insert('trophies', { id: 'plain-trophy', account_id: seller.accountId, species_id: 'sp_epic_01', appraisal: 4_000,
          base_appraisal: 4_000, provenance: 'earned', created_at: now }),
      ]);
      const ids: string[] = [];
      for (const trophy of trophies) {
        const listed = await h.authed(seller, { method: 'POST', url: '/v1/auction/list', headers: idKey(trophy.id),
          payload: { trophyId: trophy.id, reserve: 50, durationMs: testDay } });
        expect(listed.statusCode, listed.body).toBe(200);
        ids.push(listed.json().id);
      }
      const all = await h.authed(seller, { method: 'GET', url: '/v1/auction' });
      expect(all.json().listings).toHaveLength(2);
      const ghosts = await h.authed(seller, { method: 'GET', url: '/v1/auction?gene=ghost' });
      expect(ghosts.statusCode, ghosts.body).toBe(200);
      expect(ghosts.json().listings).toHaveLength(1);
      expect(ghosts.json().listings[0]).toMatchObject({
        trophy: { gene: 'ghost' },
        provenance: { gene: 'ghost', stormsSurvived: 3, peakShatterPercent: 55, cultivatedBy: 'GhostGrower', serial: 7, weightGrams: 12_000 },
      });
      expect((await h.authed(seller, { method: 'GET', url: '/v1/auction?gene=half_moon' })).json().listings).toHaveLength(0);
      expect((await h.authed(seller, { method: 'GET', url: '/v1/auction?gene=prismatic' })).statusCode).toBe(400);
      await placeNpcBid(h.deps, ids[0]!);
      await placeNpcBid(h.deps, ids[1]!);
      const bids = await h.store.read(tx => tx.find('auction_bids', {}, { gt: { npc_id: '' } }));
      const byAuction = new Map(bids.map(bid => [bid.auction_id, bid.max_bid]));
      // A 3× Ghost display appraisal must not lift the Collector House above the 1.00× band.
      expect(byAuction.get(ids[0]!)).toBe(byAuction.get(ids[1]!));
    } finally { await h.close(); }
  });

  it('runs zero-stake SURVIVE or SHATTER polls on hold dares and shared replays', async () => {
    const h = await createHarness();
    try {
      const owner = await h.guest();
      const now = h.clock.now();
      await h.store.transaction(async tx => {
        await tx.insert('challenge_records', { code: 'pollcode', account_id: owner.accountId, created_at: now, appraisal: 900,
          preview: { kind: 'hold', artId: 'red_maw', bankSuncoins: 40, shatterPercent: 45, weather: 'frost', gene: 'ghost' },
          committed_result: { outcome: 'shattered', netSuncoins: 10 } });
        await tx.insert('dare_tallies', { code: 'pollcode' });
        await tx.insert('share_replays', { code: 'replaycode', account_id: owner.accountId, kind: 'harvest', created_at: now,
          event_log: { speciesId: 'rainspoon', strikes: ['rain'], gene: 'half_moon', genePattern: 1, shatterPercent: 25 } });
      });
      const preview = await h.app.inject('/v1/public/poll/pollcode');
      expect(preview.statusCode, preview.body).toBe(200);
      expect(preview.json()).toMatchObject({ shatterPercent: 45, gene: 'ghost', surviveCount: 0, shatterCount: 0, totalVotes: 0 });
      expect(preview.json()).not.toHaveProperty('outcome');
      const vote = (code: string, predict: string, anonWebId: string) =>
        h.app.inject({ method: 'POST', url: `/v1/public/poll/${code}/vote`, payload: { predict, anonWebId } });
      expect((await vote('pollcode', 'shatter', 'friend-a')).json()).toMatchObject({ prediction: 'shatter', outcome: 'shatter', correct: true });
      const second = await vote('pollcode', 'survive', 'friend-b');
      expect(second.json()).toMatchObject({ correct: false, surviveCount: 1, shatterCount: 1, survivePct: 50, shatterPct: 50 });
      expect((await vote('pollcode', 'shatter', 'friend-a')).json()).toMatchObject({ shatterCount: 1, totalVotes: 2 });
      const changed = await vote('pollcode', 'survive', 'friend-a');
      expect(changed.statusCode).toBe(409);
      expect(changed.json().error.code).toBe('POLL_ALREADY_VOTED');
      expect((await vote('pollcode', 'maybe', 'friend-c')).statusCode).toBe(400);
      const own = await h.authed(owner, { method: 'POST', url: '/v1/public/poll/pollcode/vote', payload: { predict: 'survive' } });
      expect(own.json().error.code).toBe('OWN_POLL');
      const replay = await vote('replaycode', 'shatter', 'friend-a');
      expect(replay.json()).toMatchObject({ source: 'replay', gene: 'half_moon', genePattern: 1, outcome: 'survive', correct: false, shatterPercent: 25 });
      for (const body of [preview.body, second.body, replay.body]) expect(body).not.toMatch(/\b(bet|wager)/i);
      expect((await h.app.inject('/v1/public/poll/missing')).statusCode).toBe(404);
    } finally { await h.close(); }
  });

  it('shows a Roof-Breaker badge for 50 kg+ and 250 kg+ revealed specimens on neighbor profiles', async () => {
    const h = await createHarness();
    try {
      const a = await h.guest();
      const b = await h.guest();
      const now = h.clock.now();
      for (const [guest, handle] of [[a, 'RoofOne'], [b, 'RoofTwo']] as const) {
        await h.authed(guest, { method: 'POST', url: '/v1/profile/handle', payload: { handle } });
      }
      const [plant] = await h.store.read(tx => tx.find('plants', { account_id: b.accountId }));
      await h.store.transaction(async tx => {
        await tx.insert('guilds', { id: 'roof-guild', created_at: now });
        for (const guest of [a, b]) {
          await tx.update('accounts', guest.accountId, { guild_id: 'roof-guild' });
          await tx.insert('guild_members', { guild_id: 'roof-guild', account_id: guest.accountId, joined_at: now });
        }
        await tx.update('plants', plant!.id, { strikes: ['rain', 'frost'], checks_used: 2, weight_grams: 60_000 });
      });
      const neighbors = await h.authed(a, { method: 'GET', url: '/v1/social/neighbors' });
      expect(neighbors.statusCode, neighbors.body).toBe(200);
      expect(neighbors.json().neighbors).toEqual(expect.arrayContaining([
        expect.objectContaining({ handle: 'RoofTwo', group: 'guild', roofBreakerBucket: 'kg50' }),
        expect.objectContaining({ handle: 'RoofOne', self: true, roofBreakerBucket: null }),
      ]));
      await h.store.transaction(tx => tx.update('plants', plant!.id, { weight_grams: 300_000 }));
      expect(await h.store.read(tx => roofBreakerBucket(tx, b.accountId))).toBe('kg250');
      await h.store.transaction(tx => tx.update('plants', plant!.id, { strikes: ['rain'], checks_used: 1 }));
      expect(await h.store.read(tx => roofBreakerBucket(tx, b.accountId))).toBeNull();
    } finally { await h.close(); }
  });
});
