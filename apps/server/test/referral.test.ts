import { expect, it } from 'vitest';
import { lockEconomyAccounts } from '../src/services/wallet.js';
import { progressAccountIds, recordActiveDay, recordContractSet, recordHarvest } from '../src/services/progress.js';
import { createHarness } from './support.js';
import { raidClock, seedSeason, testDay } from './raid-fixture.js';

it('gives the paired Day 0 frame and atomically claims only the 1/3/5 seasonal milestones', async () => {
  const h = await createHarness({ clock: raidClock() });
  try {
    const season = await seedSeason(h.deps);
    const inviter = await h.guest();
    const code = (await h.store.read(tx => tx.get('accounts', inviter.accountId)))!.invite_code;
    const invitees = [];
    for (let index = 0; index < 6; index++) {
      const invitee = await h.guest(('unique-referral-' + index).padEnd(32, 'x'));
      invitees.push(invitee);
      const bound = await h.authed(invitee, { method: 'POST', url: '/v1/ftue/claim', payload: { inviterCode: code } });
      expect(bound.statusCode, bound.body).toBe(200);
      await h.store.transaction(async tx => {
        await lockEconomyAccounts(tx, await progressAccountIds(tx, invitee.accountId));
        await recordHarvest(tx, h.deps, invitee.accountId, 2);
        await recordHarvest(tx, h.deps, invitee.accountId, 3);
        await recordHarvest(tx, h.deps, invitee.accountId, 4);
        for (let harvest = 3; harvest < 20; harvest++) await recordHarvest(tx, h.deps, invitee.accountId, 0);
        await recordContractSet(tx, h.deps, invitee.accountId, { id: 'day-1', rewards: [2, 4, 6] });
        await recordContractSet(tx, h.deps, invitee.accountId, { id: 'day-1', rewards: [2, 4, 6] });
        await recordActiveDay(tx, h.deps, invitee.accountId);
      });
    }
    const record = await h.store.read(tx => tx.find('entitlements', { account_id: inviter.accountId, item_id: 'referral_paired_frame' }));
    expect(record).toHaveLength(6);
    expect(await h.store.read(tx => tx.find('referral_milestone_claims', { inviter_id: inviter.accountId }))).toEqual([]);
    const inviterAccount = (await h.store.read(tx => tx.get('accounts', inviter.accountId)))!;
    expect(await h.store.read(tx => tx.get('rows', inviterAccount.row_id!))).toMatchObject({ kind: 'starter', capacity: 6 });
    expect(await h.store.read(tx => tx.find('row_members', { row_id: inviterAccount.row_id!, left_at: null }))).toHaveLength(6);
    expect(await h.store.read(tx => tx.find('sister_row_invites', { row_id: inviterAccount.row_id! }))).toHaveLength(1);

    for (const _ of [1, 2]) {
      h.clock.advance(testDay);
      await Promise.all(invitees.map(invitee => h.store.transaction(tx => recordActiveDay(tx, h.deps, invitee.accountId))));
    }
    const milestones = await h.store.read(tx => tx.find('referral_milestone_claims', { inviter_id: inviter.accountId, season_id: season }));
    expect(milestones.map(row => row.milestone)).toEqual([1, 3, 5]);
    const status = await h.authed(inviter, { method: 'GET', url: '/v1/referral/progress' });
    expect(status.json()).toMatchObject({ qualified: 5, milestones: [{ count: 1, earned: true }, { count: 3, earned: true }, { count: 5, earned: true }] });
    const referrals = await h.store.read(tx => tx.find('referrals', { inviter_id: inviter.accountId }));
    expect(referrals.filter(entry => entry.day0_at !== null && entry.qualified_at !== null)).toHaveLength(6);
    expect(await h.store.read(tx => tx.find('contract_sets'))).toHaveLength(6);
  } finally { await h.close(); }
}, 20_000);

