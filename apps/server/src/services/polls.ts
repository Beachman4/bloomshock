import { createHmac } from 'node:crypto';
import { isGenePattern, isGeneVariant, WEATHER } from '@bloomshock/engine';
import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';
import type { Reader, Transaction } from '../store/index.js';
import { darePreview, publicChallenge } from './challenges.js';
import { isBlocked } from './moderation.js';
import { deferPostHog } from './posthog.js';

/**
 * Zero-stake "SURVIVE or SHATTER?" community predictions on shared Hold links.
 * Nothing is staked or won: each visitor gets one free guess, then sees the replay and the crowd split.
 */
export type Prediction = 'survive' | 'shatter';

function unavailable(): never {
  throw new HttpError(404, 'POLL_NOT_FOUND', 'This poll is unavailable.');
}

async function pollSource(tx: Reader, code: string, viewerId?: string) {
  const record = await tx.get('challenge_records', code);
  if (record) {
    const checked = await publicChallenge(tx, code, viewerId);
    if (checked.preview.kind !== 'hold' || !('outcome' in checked.committed_result)) return unavailable();
    const preview = darePreview(checked);
    return {
      ownerId: checked.account_id, source: 'dare' as const, artId: preview.artId, plantName: preview.plantName,
      shatterPercent: preview.shatterPercent, weather: preview.weather,
      ...(preview.gene ? { gene: preview.gene } : {}), ...(preview.genePattern !== undefined ? { genePattern: preview.genePattern } : {}),
      outcome: checked.committed_result.outcome === 'shattered' ? 'shatter' as const : 'survive' as const,
    };
  }
  const share = await tx.get('share_replays', code);
  if (!share || (share.kind !== 'harvest' && share.kind !== 'shatter')) return unavailable();
  const owner = await tx.get('accounts', share.account_id);
  if (!owner || owner.deleted_at !== null || owner.ejected_at !== null || owner.privacy_enabled ||
    (viewerId && await isBlocked(tx, viewerId, owner.id))) return unavailable();
  const log = share.event_log && typeof share.event_log === 'object' && !Array.isArray(share.event_log)
    ? Object.fromEntries(Object.entries(share.event_log)) : {};
  const speciesId = typeof log.speciesId === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(log.speciesId) ? log.speciesId : 'specimen';
  const strikes = Array.isArray(log.strikes) ? log.strikes.filter((value): value is string =>
    typeof value === 'string' && Object.hasOwn(WEATHER.odds, value) && value !== 'clear') : [];
  const percent = typeof log.shatterPercent === 'number' && Number.isInteger(log.shatterPercent) &&
    log.shatterPercent >= 0 && log.shatterPercent <= 100 ? log.shatterPercent : null;
  const gene = isGeneVariant(log.gene) ? log.gene : undefined;
  return {
    ownerId: share.account_id, source: 'replay' as const, artId: speciesId,
    plantName: speciesId.split('_').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' '),
    shatterPercent: percent, weather: strikes.at(-1) ?? null,
    ...(gene ? { gene, ...(gene === 'half_moon' ? { genePattern: isGenePattern(log.genePattern) ? log.genePattern : 0 } : {}) } : {}),
    outcome: share.kind === 'shatter' ? 'shatter' as const : 'survive' as const,
  };
}

function aggregate(survive: number, shatter: number) {
  const total = survive + shatter;
  const survivePct = total ? Math.round(100 * survive / total) : 0;
  return { surviveCount: survive, shatterCount: shatter, totalVotes: total, survivePct, shatterPct: total ? 100 - survivePct : 0 };
}

async function tally(tx: Reader, code: string) {
  const row = await tx.get('hold_poll_tallies', code);
  return aggregate(row?.survive_count ?? 0, row?.shatter_count ?? 0);
}

function publicView(code: string, source: Awaited<ReturnType<typeof pollSource>>) {
  const { ownerId: _owner, outcome: _outcome, ...visible } = source;
  return { code, kind: 'survive_or_shatter' as const, ...visible };
}

export function getPoll(deps: AppDeps, code: string, viewerId?: string) {
  return deps.store.read(async tx => {
    const source = await pollSource(tx, code, viewerId);
    // The result stays hidden until a guess is locked in.
    return { ...publicView(code, source), ...await tally(tx, code) };
  });
}

function voterHash(deps: AppDeps, code: string, anonymous: string, viewerId?: string) {
  return createHmac('sha256', deps.config.serverSecret)
    .update(JSON.stringify(['poll', code, viewerId ? 'account' : 'web', viewerId ?? anonymous])).digest('hex');
}

export function votePoll(deps: AppDeps, code: string, prediction: Prediction, anonymous: string, viewerId?: string) {
  return deps.store.transaction(async (tx: Transaction) => {
    const source = await pollSource(tx, code, viewerId);
    if (viewerId && viewerId === source.ownerId) throw new HttpError(409, 'OWN_POLL', 'Send this to a friend so they can guess.');
    const now = deps.clock.now();
    const key = { code, voter_hash: voterHash(deps, code, anonymous, viewerId) };
    const inserted = await tx.insertIfAbsent('hold_poll_votes', { ...key, prediction, voted_at: now });
    let locked: Prediction = prediction;
    if (inserted) {
      await tx.insertIfAbsent('hold_poll_tallies', { code });
      const current = (await tx.get('hold_poll_tallies', code, { forUpdate: true }))!;
      await tx.update('hold_poll_tallies', code, {
        survive_count: current.survive_count + Number(prediction === 'survive'),
        shatter_count: current.shatter_count + Number(prediction === 'shatter'),
      });
      const distinctId = viewerId ?? (/^[A-Za-z0-9_-]{1,128}$/.test(anonymous) ? anonymous : 'poll:' + key.voter_hash);
      deferPostHog(tx, {
        distinct_id: distinctId,
        event: 'poll_voted',
        timestamp: new Date(now).toISOString(),
        properties: {
          code,
          source: source.source,
          prediction,
          outcome: source.outcome,
          correct: prediction === source.outcome,
        },
      });
    } else {
      const prior = await tx.get('hold_poll_votes', key);
      if (prior && prior.prediction !== prediction) throw new HttpError(409, 'POLL_ALREADY_VOTED', 'Your first guess is locked in.');
      locked = prior?.prediction ?? prediction;
    }
    const crowd = await tally(tx, code);
    return {
      ...publicView(code, source), ...crowd, prediction: locked, outcome: source.outcome, correct: locked === source.outcome,
      sameGuessPct: locked === 'survive' ? crowd.survivePct : crowd.shatterPct,
    };
  });
}
