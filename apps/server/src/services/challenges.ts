import { createHmac } from 'node:crypto';
import { canonicalArtIdV1, plantAppraisal, raidHazardAppraisal, spendableSuncoins } from '@bloomshock/engine';
import type { Plant, StormEvent } from '@bloomshock/engine';
import { deferEvent } from '../deferred-events.js';
import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, ChallengeRecordsRow, PlantsRow, Reader, Transaction } from '../store/index.js';
import { eligibleSpecimen } from './discoveries.js';
import { isBlocked } from './moderation.js';
import { raidFruit } from './raid-state.js';

function bank(plant: Plant) {
  return spendableSuncoins(plant.baseValue, plant.strikes.length, plant.goodReactions, plant.weightGrams)
    - plant.releasedTransfers - (plant.escrowClaim ?? 0);
}

export async function recordDare(tx: Transaction, deps: AppDeps, account: AccountsRow, row: PlantsRow,
  { candidate, result }: Extract<StormEvent, { kind: 'resolution' }>, at: number, payout?: number) {
  const { plant, plan } = candidate;
  if (!eligibleSpecimen(account, row) || row.provenance !== 'ordinary' || plant.glassShell ||
      result.outcome === 'intercepted' || plan.shatterProbability < 0.25) return;
  const code = deps.ids.next();
  const preview = { kind: 'hold', artId: canonicalArtIdV1(row.species_id, row.rarity),
    bankSuncoins: bank(plant), shatterPercent: Math.round(plan.shatterProbability * 100), weather: plan.weather,
    ...(row.gene ? { gene: row.gene } : {}), ...(row.gene === 'half_moon' && row.gene_pattern !== null ? { genePattern: row.gene_pattern } : {}) } as const;
  const appraisal = raidHazardAppraisal(raidFruit(row), plantAppraisal(plant));
  await tx.insert('challenge_records', {
    code, account_id: account.id, created_at: at, preview, appraisal,
    committed_result: { outcome: result.outcome, netSuncoins: payout ?? bank(result.plant) },
  });
  await tx.insert('dare_tallies', { code });
  deferEvent(tx, deps.clock, { accountId: account.id, topic: 'garden.dare', payload: { code, plantId: row.id } });
}

function unavailable(): never {
  throw new HttpError(404, 'DARE_NOT_FOUND', 'This challenge is unavailable.');
}

export async function publicChallenge(tx: Reader, code: string, viewerId?: string) {
  const record = await tx.get('challenge_records', code);
  if (!record) return unavailable();
  const owner = await tx.get('accounts', record.account_id);
  if (!owner || owner.deleted_at !== null || owner.ejected_at !== null || owner.privacy_enabled ||
    (viewerId && await isBlocked(tx, viewerId, owner.id))) return unavailable();
  return record;
}

export function darePreview(record: ChallengeRecordsRow) {
  const { code, preview, appraisal } = record;
  if (preview.kind !== 'hold') return unavailable();
  const { artId, bankSuncoins, shatterPercent, weather } = preview;
  const plantName = artId.split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  return { code, kind: preview.kind, artId, plantName, appraisal, bankSuncoins, shatterPercent, weather,
    ...(preview.gene ? { gene: preview.gene } : {}), ...(preview.genePattern !== undefined ? { genePattern: preview.genePattern } : {}) };
}

export function chooseDare(deps: AppDeps, code: string, choice: 'harvest' | 'hold', anonymous: string, viewerId?: string) {
  return deps.store.transaction(async tx => {
    const row = await publicChallenge(tx, code, viewerId);
    const preview = darePreview(row);
    if (viewerId === row.account_id) throw new HttpError(409, 'OWN_DARE', 'Send this challenge to a friend.');
    if (!('outcome' in row.committed_result)) return unavailable();
    const { outcome, netSuncoins } = row.committed_result;
    const recipient_hash = createHmac('sha256', deps.config.serverSecret)
      .update(JSON.stringify(['dare', code, viewerId ? 'account' : 'web', viewerId ?? anonymous])).digest('hex');
    const key = { code, recipient_hash };
    const tally = await tx.get('dare_tallies', code, { forUpdate: true });
    if (!tally) return unavailable();
    const inserted = await tx.insertIfAbsent('dare_choices', { ...key, choice, created_at: deps.clock.now() });
    if (inserted) {
      await tx.update('dare_tallies', code, {
        held_count: tally.held_count + Number(choice === 'hold'),
        cashed_count: tally.cashed_count + Number(choice === 'harvest'),
        survived_count: tally.survived_count + Number(choice === 'hold' && outcome === 'accepted'),
      });
    } else if ((await tx.get('dare_choices', key))?.choice !== choice) {
      throw new HttpError(409, 'DARE_ALREADY_PLAYED', 'Your first choice is final.');
    }
    return { code, choice, outcome, netSuncoins, choiceSuncoins: choice === 'hold' ? netSuncoins : preview.bankSuncoins };
  });
}

export async function senderDares(tx: Reader, account_id: string) {
  const records = await tx.find('challenge_records', { account_id }, { orderBy: [['created_at', 'desc'], ['code', 'asc']], limit: 100 });
  const byCode = new Map((await tx.find('dare_tallies', {}, { in: { code: records.map(row => row.code) } }))
    .map(tally => [tally.code, tally]));
  return { dares: records.flatMap(row => {
    const tally = byCode.get(row.code);
    return tally ? [{ ...darePreview(row), createdAtMs: row.created_at,
      heldCount: tally.held_count, cashedCount: tally.cashed_count, survivedCount: tally.survived_count }] : [];
  }) };
}
