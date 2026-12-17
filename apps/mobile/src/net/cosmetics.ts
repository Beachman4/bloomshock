import { hatchRoster } from '@bloomshock/engine';
import { createStore } from 'zustand/vanilla';
import type { StringStorage } from '../platform/storage';
import { wingIds, type WingId } from '../renderer/wing-ironwork';
import { ApiError, ApiProtocolError, record, type ApiClient } from './api';

export const practiceCosmetics = 'practice';
export interface ProfileCosmetics {
  readonly activeWing?: WingId | null;
  readonly perchedPetId?: string | null;
}

type Equipped = { readonly saved: ProfileCosmetics; readonly pending: ProfileCosmetics };
const empty: Equipped = { saved: {}, pending: {} };
const key = (account: string) => `profile.cosmetics.v1:${account}`;
const pets: ReadonlySet<string> = new Set(hatchRoster('year1'));

export function decodeCosmetics(value: unknown): ProfileCosmetics {
  const { activeWing, perchedPetId } = record(value) ?? {};
  return {
    ...(activeWing === null || wingIds.some(wing => wing === activeWing) ? { activeWing: activeWing as WingId | null } : {}),
    ...(perchedPetId === null || typeof perchedPetId === 'string' && pets.has(perchedPetId) ? { perchedPetId } : {}),
  };
}

function read(storage: StringStorage, account: string): Equipped {
  try {
    const value = record(JSON.parse(storage.getString(key(account)) ?? 'null'));
    if (value) return { saved: decodeCosmetics(value.saved), pending: decodeCosmetics(value.pending) };
    const legacy = decodeCosmetics({ perchedPetId: storage.getString(`companion.perch.v1:${account}`) });
    if (legacy.perchedPetId) return account === practiceCosmetics ? { saved: legacy, pending: {} } : { saved: {}, pending: legacy };
  } catch { /* Ignore a damaged cosmetic save. */ }
  return empty;
}

export function createCosmeticsSync(storage: StringStorage, api: ApiClient) {
  const store = createStore<Readonly<Record<string, Equipped>>>(() => ({}));
  const inFlight = new Map<string, Promise<void>>();
  const get = (account: string) => store.getState()[account] ?? read(storage, account);
  function put(account: string, next: Equipped) {
    try { storage.set(key(account), JSON.stringify(next)); } catch { /* Keep the device's current look in memory. */ }
    store.setState({ [account]: next });
  }

  function sync(account: string, profile?: ProfileCosmetics): Promise<void> {
    if (account === practiceCosmetics || api.authenticatedAccountId !== account) return Promise.resolve();
    const active = inFlight.get(account);
    if (active) return active;
    const current = get(account);
    const remote = decodeCosmetics(profile);
    if (Object.keys(remote).length) put(account, { ...current, saved: { ...current.saved, ...remote } });
    if (!Object.keys(current.pending).length) return Promise.resolve();
    const flight = (async () => {
      while (api.authenticatedAccountId === account) {
        const { pending } = get(account);
        if (!Object.keys(pending).length) return;
        let saved: ProfileCosmetics;
        try {
          saved = await api.request('/v1/profile/cosmetics', value => {
            const next = decodeCosmetics(value);
            if (next.activeWing === undefined || next.perchedPetId === undefined) throw new ApiProtocolError();
            return next;
          }, { method: 'POST', body: pending });
        } catch (error) {
          if (!(error instanceof ApiError) || ![400, 403, 422].includes(error.status)) return;
          saved = get(account).saved;
        }
        const latest = get(account).pending;
        const activeWing = latest.activeWing === pending.activeWing ? undefined : latest.activeWing;
        const perchedPetId = latest.perchedPetId === pending.perchedPetId ? undefined : latest.perchedPetId;
        put(account, { saved, pending: {
          ...(activeWing === undefined ? {} : { activeWing }), ...(perchedPetId === undefined ? {} : { perchedPetId }),
        } });
      }
    })().finally(() => { inFlight.delete(account); });
    inFlight.set(account, flight);
    return flight;
  }

  function change(account: string, patch: ProfileCosmetics) {
    const current = get(account);
    put(account, account === practiceCosmetics ? { saved: { ...current.saved, ...patch }, pending: {} }
      : { ...current, pending: { ...current.pending, ...patch } });
    return sync(account);
  }
  return { store, read: get, change, sync };
}
