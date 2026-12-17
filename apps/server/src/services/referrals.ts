import { deferEvent } from '../deferred-events.js';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, Reader, Transaction } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { linkedAccounts } from './accounts.js';
import { currentSeason } from './seasons.js';

const milestones = [
  { count: 1, item: 'referral_bound_seed_pack' },
  { count: 3, item: 'referral_exclusive_pet_skin' },
  { count: 5, item: 'referral_conservatory_crest' },
] as const;

export async function recordReferralProgress(tx: Transaction, deps: AppDeps, account: AccountsRow, day0Harvest = false) {
  const binding = await tx.get('referrals', account.id);
  if (!binding) return;
  const inviter = await tx.get('accounts', binding.inviter_id);
  if (!inviter || inviter.ejected_at !== null || inviter.deleted_at !== null || linkedAccounts(account, inviter)) return;
  const now = deps.clock.now();
  const grant = async (accountId: string, itemId: string, kind: string) => {
    await tx.insert('entitlements', {
      id: deps.ids.next(), account_id: accountId, item_id: itemId, kind, quantity: 1, granted_at: now, permanent: true,
    });
  };
  const telemetry = async (event: 'referral_day0' | 'referral_qualified') => writeTelemetry(tx, deps.ids, 'app', {
    account_id: account.id, cohort_id: account.cohort_id, config_version: deps.config.configVersion,
    tx_id: deps.ids.next(), ts_ms: now, event, balance_delta: [],
  });

  if (day0Harvest && binding.day0_at === null) {
    await tx.update('referrals', account.id, { day0_at: now });
    for (const id of [account.id, inviter.id]) {
      await grant(id, 'referral_paired_frame', 'bound_cosmetic');
      deferEvent(tx, deps.clock, { accountId: id, topic: 'referral.day0', payload: {} });
    }
    await telemetry('referral_day0');
  }
  if (binding.qualified_at !== null || account.active_days < 3 || account.harvests < 20 ||
      !(await tx.find('contract_sets', { account_id: account.id }, { limit: 1 })).length) return;
  const season = await currentSeason(tx, now);
  if (!season) return;

  // Progress callers lock the invitee and its inviter before changing counters.
  await tx.update('referrals', account.id, { qualified_at: now, qualified_season_id: season.id });
  const qualified = await tx.find('referrals', { inviter_id: inviter.id, qualified_season_id: season.id }, { limit: 5 });
  for (const milestone of milestones) {
    if (qualified.length < milestone.count) break;
    const claim = await tx.insertIfAbsent('referral_milestone_claims', {
      inviter_id: inviter.id, season_id: season.id, milestone: milestone.count, claimed_at: now,
    });
    if (claim) await grant(inviter.id, milestone.item, milestone.count === 1 ? 'bound_seed_pack' : 'bound_cosmetic');
  }
  deferEvent(tx, deps.clock, { accountId: inviter.id, topic: 'referral.qualified', payload: { qualified: qualified.length } });
  await telemetry('referral_qualified');
}

export async function referralProgress(tx: Reader, accountId: string, now: number) {
  const season = await currentSeason(tx, now);
  const invitee = await tx.get('referrals', accountId);
  const [qualifications, claims] = season ? await Promise.all([
    tx.find('referrals', { inviter_id: accountId, qualified_season_id: season.id }, { limit: 5 }),
    tx.find('referral_milestone_claims', { inviter_id: accountId, season_id: season.id }),
  ]) : [[], []];
  return {
    seasonId: season?.id ?? null, qualified: qualifications.length,
    milestones: milestones.map(({ count }) => ({ count, earned: claims.some(claim => claim.milestone === count) })),
    day0Earned: invitee?.day0_at != null, day3Qualified: invitee?.qualified_at != null,
  };
}

