import {
  compareCompetitiveParity, dailyStormBoard, dailyStormDecisionScore, dailyStormForecast, dailyStormTray, effectiveCompetitiveLoadout,
  GACHA, hatchRoster, realizeDailyStorm, specimenEligibility,
} from '@bloomshock/engine';
import type { ExhibitionLoadout, RankedLoadoutContext } from '@bloomshock/engine';
import { expect, it } from 'vitest';
import { applyPostings, walletAccount } from '../src/services/wallet.js';
import { createHarness } from './support.js';
import { seedSeason, testDay } from './raid-fixture.js';

it('keeps free and max-spend account outcomes identical in all three ranked contexts', async () => {
  const h = await createHarness();
  try {
    const free = await h.guest();
    const paid = await h.guest();
    const now = h.clock.now();
    const account = walletAccount(paid.accountId);
    const owned = hatchRoster('year1');
    await h.store.transaction(async tx => {
      await applyPostings(tx, { txId: 'paid-account', nowMs: now, reason: 'parity_fixture' }, [
        { account, currency: 'dewdrops', subledger: 'purchased', delta: 1_000_000 },
        { account: 'system:test', currency: 'dewdrops', subledger: 'purchased', delta: -1_000_000 },
      ]);
      await tx.update('accounts', paid.accountId, { greenhouse_pass_until: now + 86_400_000 });
      await tx.insert('seed_inventory', { id: 'paid-seed', account_id: paid.accountId, species_id: 'sp_rare_01',
        rarity: 'rare', kind: 'flora', source: 'tested_paid', acquired_at: now, purchased_entitlement: true });
      await tx.insert('trophies', { id: 'paid-specimen', account_id: paid.accountId, species_id: 'sp_mythic_01',
        appraisal: 1_000_000, provenance: 'purchased', ladder_eligible: false, created_at: now });
      // Genes / Variants never reach ranked Contexts 1–3: a Ghost trophy, a Half-Moon bulb and a Ghost in the garden.
      await tx.insert('trophies', { id: 'paid-ghost', account_id: paid.accountId, species_id: 'sp_epic_01', appraisal: 30_000,
        base_appraisal: 10_000, gene: 'ghost', gene_source: 'roll', provenance: 'earned', created_at: now });
      await tx.insert('seed_inventory', { id: 'paid-bulb', account_id: paid.accountId, species_id: 'sp_rare_01', rarity: 'rare',
        kind: 'flora', source: 'daily_storm_mystery_bulb', acquired_at: now, bound: true, gene: 'half_moon', gene_pattern: 2 });
      const [garden] = await tx.find('plants', { account_id: paid.accountId });
      await tx.update('plants', garden!.id, { gene: 'ghost', gene_source: 'roll' });
      await tx.insert('entitlements', { id: 'paid-storm', account_id: paid.accountId, kind: 'guild_storm_cosmetic',
        item_id: 'permanent_monument', granted_at: now });
      await tx.insert('entitlements', { id: 'paid-legacy', account_id: paid.accountId, kind: 'legacy_crate',
        item_id: 'head_start', granted_at: now });
      for (const id of owned) {
        const rarity = id.startsWith('pet_m_') ? 'mythic' : id.startsWith('pet_e_') ? 'epic' :
          id.startsWith('pet_r_') ? 'rare' : 'common';
        await tx.insert('pets', { account_id: paid.accountId, pet_id: id, rarity, copies: GACHA.fusionCopies[4], acquired_at: now });
      }
    });
    const profiles = await h.store.read(async tx => {
      async function profile(id: string): Promise<ExhibitionLoadout> {
        const row = (await tx.get('accounts', id))!;
        const benefits = await tx.find('entitlements', { account_id: id });
        return {
          inventory: (await tx.find('seed_inventory', { account_id: id })).map(seed => seed.id),
          paidPetStatsAndProcs: (await tx.find('pets', { account_id: id })).map(pet => pet.pet_id + ':' + pet.copies),
          specimens: (await tx.find('trophies', { account_id: id })).map(trophy => ({
            specimenId: trophy.id, purchased: trophy.provenance === 'purchased', gene: trophy.gene, genePattern: trophy.gene_pattern,
          })),
          exhibitionRows: row.greenhouse_pass_until ? [['extra-plot-1'], ['extra-plot-2']] : [],
          bellJar: row.greenhouse_pass_until ? ['extra-bell-jar-slot'] : [],
          paidGuildStorms: benefits.filter(item => item.kind === 'guild_storm_cosmetic').map(item => item.id),
          legacyCrates: benefits.filter(item => item.kind === 'legacy_crate').map(item => item.id),
          bottledStorms: [], fertilizers: [],
        };
      }
      return { free: await profile(free.accountId), paid: await profile(paid.accountId) };
    });
    expect(profiles.free.inventory).toHaveLength(0);
    expect(profiles.paid.specimens.map(specimen => specimen.gene)).toContain('ghost');
    expect(profiles.paid.paidPetStatsAndProcs).toHaveLength(owned.length);
    expect(effectiveCompetitiveLoadout({ kind: 'open_exhibition' }, profiles.paid)).not.toEqual(
      effectiveCompetitiveLoadout({ kind: 'open_exhibition' }, profiles.free));

    const placements = [{ pieceId: 'flora-1', cell: 0 }, { pieceId: 'titan-1', cell: 5 }] as const;
    const entryTicket = (await h.app.inject('/v1/daily-storm/yesterday')).json<{ entryTicket: string }>().entryTicket;
    for (const [player, handle] of [[free, 'FreeGrower'], [paid, 'PaidGrower']] as const) {
      await h.authed(player, { method: 'POST', url: '/v1/profile/handle', payload: { handle } });
      const tutorial = await h.authed(player, { method: 'POST', url: '/v1/ftue/claim', payload: {} });
      expect(tutorial.statusCode, tutorial.body).toBe(200);
      const revealed = await h.authed(player, { method: 'POST', url: '/v1/daily-storm/reveal', payload: { entryTicket } });
      expect(revealed.statusCode, revealed.body).toBe(200);
      const placed = await h.authed(player, { method: 'POST', url: '/v1/daily-storm/placement', payload: { placements } });
      expect(placed.statusCode, placed.body).toBe(200);
    }
    h.clock.advance(90_000);
    const outcome = async (player: typeof free) => {
      const response = await h.authed(player, { method: 'POST', url: '/v1/daily-storm/submit', payload: {} });
      expect(response.statusCode, response.body).toBe(200);
      const state = response.json<{ storms: unknown; board: unknown; result: { score: number }; phase: string }>();
      expect(JSON.stringify([state.board, state.storms])).not.toMatch(/"gene(Pattern)?"|half_moon|ghost/);
      return JSON.stringify([state.board, state.storms, state.result.score, state.phase]);
    };
    expect(await outcome(free)).toBe(await outcome(paid));

    await seedSeason(h.deps, 0);
    await h.store.transaction(async tx => {
      for (const [player, guildId] of [[free, 'parity-free'], [paid, 'parity-paid']] as const) {
        await tx.insert('guilds', { id: guildId, created_at: now });
        await tx.update('accounts', player.accountId, { created_at: now - 4 * testDay, guild_id: guildId });
        await tx.insert('guild_members', { guild_id: guildId, account_id: player.accountId, joined_at: now });
      }
      await tx.insert('guild_storm_slot_reservations', {
        id: 'paid-active-storm', guild_id: 'parity-paid', sponsor_id: paid.accountId, sku_id: 'bs_totem_1999',
        slot_at: now, created_at: now, expires_at: now + 600_000, status: 'active', active_until: now + 600_000,
      });
    });

    for (const [mode, endpoint, poolKey] of [
      ['championship', 'attempt', 'pool'], ['guild-cup', 'contribute', 'virtualInventory'],
    ] as const) {
      const runs = [];
      for (const player of [free, paid]) {
        const statusResponse = await h.authed(player, { method: 'GET', url: '/v1/' + mode + '/status' });
        expect(statusResponse.statusCode, statusResponse.body).toBe(200);
        const status = statusResponse.json();
        expect(status.next).toMatchObject({ attemptNumber: 1 });
        const response = await h.authed(player, {
          method: 'POST', url: '/v1/' + mode + '/' + endpoint, headers: { 'idempotency-key': mode + '-parity' },
          payload: { day: status.day, attemptNumber: 1, placements, decisions: [[{ cell: 0, choice: 'hold' }]] },
        });
        expect(response.statusCode, response.body).toBe(200);
        const result = response.json();
        runs.push(JSON.stringify({
          eligibility: { pool: status[poolKey], remaining: status.remainingAttempts, next: status.next },
          score: result.score, points: result.points, board: result.board, storms: result.storms,
          realizedAppraisal: result.realizedAppraisal, remaining: result.remainingAttempts,
        }));
      }
      expect(runs[0]).toBe(runs[1]);
    }

    const inventory = dailyStormTray().map(piece => ({ virtualId: piece.id, kind: piece.kind }));
    const contexts = [
      { kind: 'botanical_championship', standardizedPool: inventory },
      { kind: 'guild_conservation_cup', virtualInventory: inventory },
    ] as const satisfies readonly RankedLoadoutContext[];
    for (const context of contexts) {
      expect(specimenEligibility(context.kind, profiles.paid.specimens.find(specimen => specimen.purchased)!).eligible).toBe(false);
      const parity = compareCompetitiveParity(context, profiles.free, profiles.paid, placements,
        (loadout, actions) => {
          const eligibility = actions.map(action => loadout.pieces.some(piece => piece.virtualId === action.pieceId));
          expect(eligibility).toEqual([true, true]);
          const placed = dailyStormBoard(actions.filter((_action, index) => eligibility[index]));
          const forecast = dailyStormForecast(16);
          let board = placed;
          for (const [index, storm] of forecast.entries()) {
            board = realizeDailyStorm(board, storm, 16, {}, index === forecast.length - 1).board;
          }
          return { state: board, score: dailyStormDecisionScore(placed, forecast), eligibility };
        }, value => JSON.stringify(value));
      expect(parity).toEqual({ identical: true, state: true, score: true, eligibility: true });
    }
  } finally { await h.close(); }
}, 30_000);
