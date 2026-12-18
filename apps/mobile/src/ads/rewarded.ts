import { AD_REWARD_STATUSES, type AdPlacement } from '@bloomshock/telemetry';
import { ApiError, ApiUnavailableError, type ApiClient } from '../net/api';
import { array, integer, member, object, text } from '../net/decode-fields';
import type { StringStorage } from '../platform/storage';

export interface RewardedAdAdapter {
  testUnits(placement: AdPlacement): boolean;
  unavailableReason(placement: AdPlacement): string | undefined;
  prepare?(signal: AbortSignal): Promise<void>;
  present(placement: AdPlacement, options: { userId: string; customData: string }, callbacks: {
    shown(): void;
    earned(): void;
  }, signal: AbortSignal): Promise<void>;
}

export type RewardedAdStatus = 'idle' | 'loading' | 'showing' | 'dismissed' | 'pending' | 'submitted' | 'error';
export type RewardedAdState = { status: RewardedAdStatus; error: string | null; request: string | null; presenting: boolean };

/** These rewards belong to one plant, so the request has to name it. */
const plantPlacements: ReadonlySet<AdPlacement> = new Set<AdPlacement>(['incubator_boost', 'shatter_seed']);
export const needsPlant = (placement: AdPlacement) => plantPlacements.has(placement);

export const rewardedAdRequest = (placement: AdPlacement, plantId?: string) =>
  JSON.stringify([placement, needsPlant(placement) ? plantId : undefined]);

export const compensationMessage = "Your ad reward got stuck. It’s in your account now!";
export const AD_REQUEST_TIMEOUT_MS = 120_000;

export function createRewardedAds(api: ApiClient, storage: StringStorage, nextId: () => string,
  adapter: RewardedAdAdapter, activeAccount: () => string | undefined, refresh: () => void,
  onRewardedAdClosed?: () => void, isAdsEnabled: () => boolean = () => true) {
  let state: RewardedAdState = { status: 'idle', error: null, request: null, presenting: false };
  const listeners = new Set<() => void>();
  const publish = (status: RewardedAdStatus, error: string | null = null) => {
    state = { ...state, status, error };
    listeners.forEach(listener => listener());
  };
  let playing = false;
  let retryStart: { intent: string; key: string } | undefined;
  let completing: Promise<void> | undefined;
  let acknowledging: Promise<void> | undefined;
  let latestEarned: { account: string; id: string } | undefined;
  const keyFor = (queue: string, account: string) => 'ads.' + queue + '.v1:' + account;
  const read = (queue: string, account: string) =>
    array(JSON.parse(storage.getString(keyFor(queue, account)) ?? '[]'), text);
  const save = (queue: string, account: string, ids: string[]) => {
    storage.assertDurable?.();
    storage.set(keyFor(queue, account), JSON.stringify(ids));
    storage.assertDurable?.();
  };
  const add = (queue: string, account: string, ids: readonly string[]) =>
    save(queue, account, [...new Set([...read(queue, account), ...ids])]);
  const remove = (queue: string, account: string, ids: readonly string[]) =>
    save(queue, account, read(queue, account).filter(id => !ids.includes(id)));

  function flushCompletions() {
    if (completing) return completing;
    const account = activeAccount();
    if (!account) return Promise.resolve();
    completing = Promise.resolve().then(async () => {
      for (const id of read('earned', account)) {
        if (activeAccount() !== account) return;
        try {
          await api.request('/v1/ads/client-complete', value => {
            const result = object(value);
            if (text(result.attempt_id) !== id) throw new Error('Ad completion did not match the attempt.');
            return member(result.status, AD_REWARD_STATUSES);
          }, { method: 'POST', body: { attempt_id: id } });
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'AD_REWARD_ATTEMPT_NOT_FOUND') throw error;
        }
        remove('earned', account, [id]);
        if (latestEarned?.account === account && latestEarned.id === id && state.status === 'pending') publish('submitted');
        refresh();
      }
    }).finally(() => { completing = undefined; });
    return completing;
  }

  function flushAcknowledgements() {
    if (acknowledging) return acknowledging;
    const account = activeAccount();
    if (!account) return Promise.resolve();
    acknowledging = Promise.resolve().then(async () => {
      const pending = read('seen', account);
      for (let offset = 0; offset < pending.length; offset += 100) {
        if (activeAccount() !== account) return;
        const attemptIds = pending.slice(offset, offset + 100);
        add('displayed', account, attemptIds);
        await api.request('/v1/ads/compensations/ack', value => {
          const acknowledged = array(object(value).acknowledged, text);
          if (!acknowledged.every(id => attemptIds.includes(id))) throw new Error('Invalid ad acknowledgement.');
        }, { method: 'POST', body: { attemptIds } });
        remove('seen', account, attemptIds);
        refresh();
      }
    }).finally(() => { acknowledging = undefined; });
    return acknowledging;
  }

  return {
    testUnits: adapter.testUnits,
    unavailableReason: adapter.unavailableReason,
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    flushCompletions,
    flushAcknowledgements,
    unseen(account: string, ids: readonly string[]) {
      const seen = new Set([...read('displayed', account), ...read('seen', account)]);
      return ids.filter(id => !seen.has(id));
    },
    async markShown(account: string, ids: readonly string[]) {
      add('seen', account, ids);
      return flushAcknowledgements();
    },
    async show(placement: AdPlacement, plantId?: string) {
      if (playing || !isAdsEnabled()) return;
      state = { ...state, request: rewardedAdRequest(placement, plantId) };
      latestEarned = undefined;
      const account = activeAccount();
      if (!account) { publish('error', 'Connect to watch an ad.'); return; }
      const unavailable = adapter.unavailableReason(placement);
      if (unavailable) { publish('error', unavailable); return; }
      if (needsPlant(placement) && !plantId) { publish('error', placement === 'shatter_seed' ? 'That plant isn’t available.' : 'Choose a growing plant.'); return; }
      playing = true;
      let earnedId: string | undefined;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let completion: Promise<void> | undefined;
      try {
        storage.assertDurable?.();
        publish('loading');
        const { signal } = controller;
        const stillActive = () => !signal.aborted && account === activeAccount();
        const present = async () => {
          if (adapter.prepare) await adapter.prepare(signal);
          if (!stillActive()) throw new Error('Reconnect to watch an ad.');
          const body = { placement, ...(needsPlant(placement) ? { plantId } : {}) };
          const intent = JSON.stringify([account, body]);
          const key = retryStart?.intent === intent ? retryStart.key : nextId();
          retryStart = { intent, key };
          const attempt = await api.request('/v1/ads/start', value => {
            const data = object(value);
            return { id: text(data.attempt_id), customData: text(data.ssv_custom_data), expiresAt: integer(data.expires_at) };
          }, { method: 'POST', body, idempotencyKey: key, signal });
          if (!stillActive()) throw new Error('Reconnect to watch an ad.');
          retryStart = undefined;
          if (attempt.expiresAt <= api.clock.now()) throw new Error('That ad expired. Try again.');
          await adapter.present(placement, { userId: account, customData: attempt.customData }, {
            shown: () => {
              if (!stillActive()) return;
              state = { ...state, presenting: true };
              publish('showing');
            },
            earned: () => {
              if (earnedId || !stillActive()) return;
              add('earned', account, [attempt.id]);
              earnedId = attempt.id;
              latestEarned = { account, id: earnedId };
              publish('pending');
              completion = flushCompletions().catch(() => undefined);
            },
          }, signal);
        };
        const watchdog = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('The ad did not finish. Try again.')), AD_REQUEST_TIMEOUT_MS);
        });
        await Promise.race([present(), watchdog]).finally(() => {
          clearTimeout(timer);
          controller.abort();
          if (!state.presenting) return;
          state = { ...state, presenting: false };
          listeners.forEach(listener => listener());
        });
        if (!earnedId) publish('dismissed');
        else {
          try { onRewardedAdClosed?.(); } catch { /* Audio is optional. */ }
          await completion;
          if (read('earned', account).includes(earnedId)) await flushCompletions().catch(() => undefined);
          publish(read('earned', account).includes(earnedId) ? 'pending' : 'submitted');
        }
      } catch (error) {
        if (error instanceof ApiError && error.status < 500 && error.status !== 408) retryStart = undefined;
        publish(earnedId ? state.status === 'submitted' ? 'submitted' : 'pending' : 'error', error instanceof ApiUnavailableError
          ? 'Connect to get your ad reward.'
          : error instanceof Error ? error.message : 'Couldn’t play the ad.');
      } finally {
        playing = false;
      }
    },
  };
}
