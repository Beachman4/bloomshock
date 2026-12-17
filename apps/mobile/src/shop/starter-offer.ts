import type { StringStorage } from '../platform/storage';
import { canShowOffer, type OfferActivity } from './catalog';

const activityKey = (accountId: string) => `starter.offer.v1:${accountId}`;

export function starterOffer(storage: StringStorage, accountId: string, firstHarvestAtMs: number | undefined,
  nowMs: number, unsolicited = false) {
  let activity: OfferActivity & { purchased?: boolean } = { shownAt: [] };
  try { activity = JSON.parse(storage.getString(activityKey(accountId)) ?? '{"shownAt":[]}'); }
  catch { /* An invalid cache carries no activity. */ }
  const eligible = firstHarvestAtMs !== undefined && firstHarvestAtMs <= nowMs && !activity.purchased;
  return {
    purchased: activity.purchased === true,
    visible: canShowOffer(eligible, nowMs, activity, unsolicited),
    shown: () => storage.set(activityKey(accountId), JSON.stringify({ ...activity, shownAt: [...activity.shownAt, nowMs].slice(-2) })),
    decline: () => storage.set(activityKey(accountId), JSON.stringify({ ...activity, declinedAt: nowMs })),
    purchase: () => storage.set(activityKey(accountId), JSON.stringify({ ...activity, purchased: true })),
  };
}
