import { growthReadyAt, isFlora, pieceCell, utcDay, WEATHER, type BottleState, type ReactionId, type StrikeWeather } from '@bloomshock/engine';
import { createStore } from 'zustand/vanilla';
import { bindTutorialTelemetry, noteTutorialClaim, recordTutorialStep, transferTutorialTelemetry } from '../ftue/telemetry';
import { ApiClient, ApiError, ApiUnavailableError, record } from '../net/api';
import { definitiveStatus, IntentJournal } from '../net/intents';
import type { ServerEvent } from '../net/sse';
import { createTracker } from '../net/tracker';
import type { OAuthProvider } from '../platform/oauth-helpers';
import type { StringStorage } from '../platform/storage';
import { unlockedCells } from './beds';
import { publicInviter } from '../links/routes';
import {
  applyLocalAction, createLocalGarden, enterLocalSession, localPrompt, localPromptId, tickLocalGarden, type GardenAction,
} from './local-garden';
import { rememberFinds } from '../almanac/almanac';
import type { BellJarReservation, GardenDeps, LocalGarden, Seed, ShopEpoch } from './model';
import { loadDemo, saveDemo } from './persistence';
import {
  decodeBellJar, decodeForecast, decodeFtueReceipt, decodeMe, decodePlant, decodeSeeds, decodeShop, decodeSync, sendGardenAction,
  type ServerProfile, type ServerSnapshot,
} from './server-sync';
import { localFirstFront, localStormRacks, type FirstFrontView, type StormRackView } from './racks';
import { localShop } from './shop';
import { localForecast } from './weather';

export type GardenMode = 'demo' | 'server';
export type ConnectionState = 'connecting' | 'online' | 'offline' | 'error';

export interface ServerGarden {
  readonly snapshot: ServerSnapshot;
  readonly profile: ServerProfile;
  readonly accountId: string;
  readonly forecast: ReturnType<typeof localForecast> | null;
  readonly shop: ShopEpoch | null;
  readonly bellJar: readonly BellJarReservation[] | null;
  readonly knownSeeds: readonly Seed[];
  readonly bottle?: BottleState;
  /** Stock the player paid to see early by watching an ad. */
  readonly restockPeek?: ShopEpoch;
  readonly ftueReceipt?: ReturnType<typeof decodeFtueReceipt>;
  readonly firstHarvestAtMs?: number;
}

export interface GardenStore {
  readonly mode: GardenMode;
  readonly connection: ConnectionState;
  readonly error: string | null;
  readonly foreground: boolean;
  readonly nowMs: number;
  readonly demo: LocalGarden;
  readonly server: ServerGarden | null;
  readonly pending: boolean;
  readonly notificationRefresh: number;
  refreshAfterNotification(): void;
  dispatch(action: GardenAction, idempotencyKey?: string): Promise<Record<string, unknown> | undefined>;
  tick(): void;
  setForeground(foreground: boolean): void;
  setInviter(code: string): void;
  sync(): Promise<void>;
  signInWithOAuth(provider: OAuthProvider, idToken: string, nonce?: string): Promise<void>;
  deleteAccount(): Promise<void>;
  clearError(): void;
}

export interface StoreOptions {
  readonly deps: GardenDeps;
  readonly storage: StringStorage;
  readonly api: ApiClient;
  readonly testerBuild?: { readonly marker?: string };
  readonly syncInstallAttribution?: (accountId: string) => Promise<void>;
  readonly syncCosmetics?: (accountId: string, profile: ServerProfile) => void;
  readonly guestKey?: () => Promise<string>;
  readonly clearGuestKey?: () => Promise<void>;
  readonly openEvents?: (onEvent: (event: ServerEvent) => void, lastEventId: string) => () => void;
  readonly enqueueTelemetry?: Parameters<typeof createTracker>[0]['enqueue'];
}

const deletedSessionKey = 'auth.deleted-session.v1';
const legacyDeviceKey = 'auth.device.v1';

function deviceKey(storage: StringStorage, id: GardenDeps['id']): string {
  const key = storage.getString(legacyDeviceKey);
  if (key) return key;
  const value = id();
  storage.set(legacyDeviceKey, value);
  return value;
}

const inventoryKey = (accountId: string) => `inventory.receipts.v1:${accountId}`;

function knownSeeds(storage: StringStorage, accountId: string): readonly Seed[] {
  try {
    const value: unknown = JSON.parse(storage.getString(inventoryKey(accountId)) ?? '[]');
    return decodeSeeds(value);
  } catch {
    return [];
  }
}

function recordSeedReceipt(storage: StringStorage, server: ServerGarden, action: GardenAction, receipt: Record<string, unknown>) {
  const inventory = knownSeeds(storage, server.accountId);
  const save = (seeds: readonly Seed[]) => storage.set(inventoryKey(server.accountId), JSON.stringify(seeds));
  if (action.type === 'plant') {
    save(inventory.filter(seed => seed.id !== action.seedId));
    return;
  }
  const offer = action.type === 'buySeed' && server.shop?.shopEpochId === action.epochId
    ? server.shop.slots.find(slot => slot.slot === action.slot)
    : action.type === 'buyBellJar' ? server.bellJar?.find(slot => slot.reservationId === action.reservationId) : undefined;
  const id = serverPurchaseSeedId(receipt);
  if (!offer || !id || inventory.some(seed => seed.id === id)) return;
  save([...inventory, { id, speciesId: offer.speciesId, kind: offer.kind, rarity: offer.rarity }]);
}

function syncBottle(events: ServerSnapshot['events'], previous: BottleState | undefined): BottleState | undefined {
  let state = previous;
  for (const event of events) {
    if (event.topic !== 'garden.bottled-storm') continue;
    const details = record(event.payload);
    const bottle = record(details?.bottle);
    const weather = bottle?.weather;
    const expiresAtMs = bottle?.expiresAtMs;
    if (details?.action === 'capture' && typeof weather === 'string' && weather !== 'clear' &&
        Object.hasOwn(WEATHER.odds, weather) && typeof expiresAtMs === 'number' && Number.isSafeInteger(expiresAtMs)) {
      const lastBottledDay = utcDay(expiresAtMs - WEATHER.bottle.expiryHours * 3_600_000);
      state = { lastBottledDay, jar: { weather: weather as StrikeWeather, expiresAtMs } };
    }
    if (details?.action === 'unleash' && details.bottle === null) {
      state = state?.lastBottledDay === undefined ? {} : { lastBottledDay: state.lastBottledDay };
    }
  }
  return state;
}

function syncRestockPeek(events: ServerSnapshot['events'], previous: ShopEpoch | undefined, nowMs: number) {
  let peek = previous;
  for (const event of events) {
    if (event.topic !== 'shop.restock-peek') continue;
    try { peek = decodeShop(event.payload); } catch { /* A newer payload shape only costs the preview. */ }
  }
  return peek && peek.expiresAtMs > nowMs ? peek : undefined;
}

const livingStates = new Set(['GROWING', 'LOCKED', 'COMMITTED']);
type ServerPlant = ServerSnapshot['garden']['plants'][number];
type LocalPatch =
  | { readonly id: string; readonly accountId: string; readonly kind: 'plant'; readonly seedId: string; plant: ServerPlant; inFlight: boolean; seq: number }
  | { readonly id: string; readonly accountId: string; readonly kind: 'move'; readonly plantId: string; plant: ServerPlant; inFlight: boolean; seq: number };

function plantFootprint(garden: ServerSnapshot['garden'], cell: number, kind: Seed['kind']): number[] | null {
  const footprint = kind === 'titan' ? [cell, cell + 1, cell + garden.columns, cell + garden.columns + 1] : [cell];
  if (kind === 'titan' && cell % garden.columns === garden.columns - 1) return null;
  const unlocked = new Set(garden.beds.map(bed => bed.cell));
  return footprint.every(part => unlocked.has(part)) ? footprint : null;
}

function occupiedLivingCells(garden: ServerSnapshot['garden'], excludePlantId?: string): Set<number> {
  const bedCells = new Map(garden.beds.map(bed => [bed.bedId, bed.cell]));
  const used = new Set<number>();
  for (const item of garden.plants) {
    if (item.plantId === excludePlantId || !livingStates.has(item.state)) continue;
    if (item.cells.length) for (const cell of item.cells) used.add(cell);
    else {
      const cell = bedCells.get(item.bedId);
      if (cell !== undefined) used.add(cell);
    }
  }
  return used;
}

function buildOptimisticPlant(snapshot: ServerSnapshot, fallbackSeeds: readonly Seed[],
  action: Extract<GardenAction, { type: 'plant' }>, key: string, nowMs: number) {
  const bed = snapshot.garden.beds.find(item => item.number === action.bed);
  const seed = (snapshot.seeds ?? fallbackSeeds).find(item => item.id === action.seedId);
  if (!bed || !seed) return undefined;
  if ((seed.kind === 'copper_reed') !== (action.redirect !== undefined)) return undefined;
  const footprint = plantFootprint(snapshot.garden, bed.cell, seed.kind);
  if (!footprint) return undefined;
  const occupied = occupiedLivingCells(snapshot.garden);
  if (footprint.some(part => occupied.has(part))) return undefined;
  const flora = seed.kind === 'flora' || seed.kind === 'titan';
  const readyAtMs = !flora ? nowMs
    : seed.growthOverrideMs !== undefined ? nowMs + seed.growthOverrideMs
    : growthReadyAt(nowMs, seed.rarity, false);
  const plant: ServerPlant = {
    plantId: `optimistic:${key}`, bedId: bed.bedId, speciesId: seed.speciesId, rarity: seed.rarity,
    kind: seed.kind, state: 'GROWING', plantedAtMs: nowMs, readyAtMs, redirect: action.redirect ?? null,
    strikes: [], checksUsed: 0, goodReactions: 0, glassShell: false, weightRange: null,
    overnightRiskHold: bed.overnightRiskHold, cells: footprint,
    ...(seed.provenance ? { provenance: seed.provenance } : {}),
  };
  return { plant, footprint };
}

function buildOptimisticMove(snapshot: ServerSnapshot, action: Extract<GardenAction, { type: 'move' }>) {
  const source = snapshot.garden.beds.find(item => item.number === action.fromBed);
  const target = snapshot.garden.beds.find(item => item.number === action.toBed);
  if (!source || !target) return undefined;
  const current = snapshot.garden.plants.find(item => livingStates.has(item.state) &&
    (item.cells.includes(source.cell) || (!item.cells.length && item.bedId === source.bedId)));
  if (!current || current.state === 'COMMITTED') return undefined;
  const footprint = plantFootprint(snapshot.garden, target.cell, current.kind);
  if (!footprint) return undefined;
  const occupied = occupiedLivingCells(snapshot.garden, current.plantId);
  if (footprint.some(part => occupied.has(part))) return undefined;
  return {
    plant: { ...current, bedId: target.bedId, cells: footprint, overnightRiskHold: target.overnightRiskHold },
    footprint,
  };
}

function decodePlantSafe(receipt: Record<string, unknown>, fallbackCells: readonly number[]): ServerPlant | undefined {
  try {
    return decodePlant(Array.isArray(receipt.cells) ? receipt : { ...receipt, cells: fallbackCells });
  } catch {
    return undefined;
  }
}

function applyLocalPatches(base: ServerSnapshot, patches: readonly LocalPatch[], accountId: string): ServerSnapshot {
  const active = patches.filter(patch => patch.accountId === accountId);
  if (!active.length) return base;
  let plants = [...base.garden.plants];
  let seeds = base.seeds ? [...base.seeds] : null;
  for (const patch of active) {
    if (patch.kind === 'plant') {
      if (seeds) seeds = seeds.filter(seed => seed.id !== patch.seedId);
      const byId = plants.findIndex(item => item.plantId === patch.plant.plantId);
      if (byId >= 0) {
        plants[byId] = patch.plant;
        continue;
      }
      if (patch.inFlight) {
        const occupied = occupiedLivingCells({ ...base.garden, plants });
        if (patch.plant.cells.some(cell => occupied.has(cell))) continue;
      }
      plants.push(patch.plant);
    } else {
      const byId = plants.findIndex(item => item.plantId === patch.plantId);
      if (byId >= 0 && livingStates.has(plants[byId]!.state)) plants[byId] = patch.plant;
    }
  }
  return { ...base, seeds, garden: { ...base.garden, plants } };
}

export function createGardenStore({
  deps, storage, api, openEvents, enqueueTelemetry, testerBuild, syncInstallAttribution, syncCosmetics,
  guestKey = async () => deviceKey(storage, deps.id),
  clearGuestKey = async () => storage.delete(legacyDeviceKey),
}: StoreOptions) {
  const initial = loadDemo(storage) ?? createLocalGarden(deps);
  saveDemo(storage, initial);
  let activeSince: number | null = null;
  let syncFlight: Promise<void> | undefined;
  let deletingAccount = false;
  let deletedSession = storage.getString(deletedSessionKey) === '1';
  let session: Awaited<ReturnType<ApiClient['guest']>> | undefined;
  let reportedOffset: number | undefined;
  let referralNotice: string | null = null;
  let ftueReceipt: ReturnType<typeof decodeFtueReceipt> | undefined;
  let stopEvents: (() => void) | undefined;
  let baseServerSnapshot: { readonly accountId: string; readonly snapshot: ServerSnapshot } | undefined;
  let localPatches: LocalPatch[] = [];
  let mutationSeq = 0;
  let syncSeq = 0;
  let inFlightPlants = 0;
  let nonPlantPending = false;
  let plantChain: Promise<unknown> = Promise.resolve();
  api.trackIntents(new IntentJournal(storage, deps.id));

  return createStore<GardenStore>((set, get) => {
    function updatePending() {
      set({ pending: nonPlantPending || inFlightPlants > 0 });
    }

    function filteredKnownSeeds(accountId: string): readonly Seed[] {
      const planted = new Set(localPatches.flatMap(patch =>
        patch.accountId === accountId && patch.kind === 'plant' ? [patch.seedId] : []));
      const all = knownSeeds(storage, accountId);
      return planted.size ? all.filter(seed => !planted.has(seed.id)) : all;
    }

    function reapplyPatches(accountId: string) {
      const current = get().server;
      if (!current || current.accountId !== accountId) return;
      const base = baseServerSnapshot?.accountId === accountId ? baseServerSnapshot.snapshot : current.snapshot;
      set({
        server: {
          ...current,
          snapshot: applyLocalPatches(base, localPatches, accountId),
          knownSeeds: filteredKnownSeeds(accountId),
        },
      });
    }

    function removePatch(target: LocalPatch) {
      localPatches = localPatches.filter(patch => patch !== target);
    }

    function report(error: unknown) {
      const message = error instanceof Error ? error.message : 'Something went wrong. Try again.';
      if (error instanceof ApiUnavailableError) {
        if (get().mode === 'server') saveDemo(storage, get().demo);
        stopEvents?.();
        stopEvents = undefined;
        localPatches = [];
        baseServerSnapshot = undefined;
        set({ mode: 'demo', connection: 'offline', error: message, nowMs: deps.now() });
      } else {
        set({ connection: 'error', error: message });
      }
    }

    function updateDemo(demo: LocalGarden, persist: boolean) {
      if (persist) saveDemo(storage, demo);
      set({ demo, nowMs: demo.updatedAtMs });
    }

    async function syncOnce() {
      const now = deps.now();
      const utcOffset = deps.utcOffsetMinutes?.(now) ?? -new Date(now).getTimezoneOffset();
      if (!session || reportedOffset !== utcOffset) {
        session = await api.guest(await guestKey(), undefined, utcOffset, testerBuild);
        reportedOffset = utcOffset;
        referralNotice = storage.getString(`ftue.referral-notice:${session.accountId}`) ?? null;
      }
      if (!testerBuild) await syncInstallAttribution?.(session.accountId).catch(() => undefined);
      if (enqueueTelemetry && api.authenticatedAccountId === session.accountId) {
        bindTutorialTelemetry(storage, get().demo.userId, session.accountId);
      }
      const prior = get().server;
      const demo = get().demo;
      const tutorial = demo.ftue;
      const account = session.accountId;
      const warm = prior?.accountId === account && prior.profile.ftueClaimed && !tutorial.welcomeBeds;
      let cursor = prior?.accountId === account ? prior.snapshot.cursor : 0;
      let profile: ServerProfile;
      let snapshot: ServerSnapshot;
      let deltaStartedAtSeq = mutationSeq;
      const track = enqueueTelemetry && createTracker({
        account: () => api.authenticatedAccountId === account && profile?.id === account ? {
          account_id: account, cohort_id: profile.cohortId, config_version: profile.configVersion,
        } : undefined,
        now: () => api.clock.now(),
        nextId: deps.id,
        enqueue: enqueueTelemetry,
      });
      if (warm) {
        await api.reconcileIntents();
        deltaStartedAtSeq = mutationSeq;
        [profile, snapshot] = await Promise.all([
          api.request('/v1/me', decodeMe),
          api.request(`/v1/sync/delta?cursor=${cursor}`, decodeSync),
        ]);
        syncCosmetics?.(account, profile);
        if (track && tutorial.step === 'complete' && profile.ftueClaimed && api.authenticatedAccountId === account) {
          recordTutorialStep(storage, demo.userId, 'complete', demo.updatedAtMs, demo.createdAtMs);
          transferTutorialTelemetry(storage, demo.userId, account, track, api.clock.clock_offset_ms);
        }
      } else {
        profile = await api.request('/v1/me', decodeMe);
        syncCosmetics?.(account, profile);
        if (!profile.ftueClaimed && tutorial.step !== 'complete') {
          set({ connection: 'online', error: null });
          return;
        }
        const welcomeBeds = tutorial.welcomeBeds;
        if (!profile.ftueClaimed || (welcomeBeds && !ftueReceipt)) {
          if (track && !profile.ftueClaimed && api.authenticatedAccountId === account) {
            noteTutorialClaim(storage, demo.userId, account);
          }
          const claim = (inviterCode?: string) => api.request('/v1/ftue/claim', decodeFtueReceipt, {
            method: 'POST', body: { choice: tutorial.choice ?? 'hold', ...(inviterCode ? { inviterCode } : {}) },
            idempotencyKey: inviterCode ? 'ftue-with-invite-v1' : 'ftue-v1',
          });
          try {
            ftueReceipt = await claim(profile.ftueClaimed ? undefined : tutorial.inviterCode);
          } catch (error) {
            if (!tutorial.inviterCode || !(error instanceof ApiError) || !definitiveStatus(error.status) ||
                !['INVALID_REFERRAL', 'INELIGIBLE_REFERRAL', 'REFERRAL_ALREADY_CLOSED'].includes(error.code)) throw error;
            const demo = get().demo;
            const { inviterCode: _rejected, ...ftue } = demo.ftue;
            updateDemo({ ...demo, ftue }, true);
            referralNotice = 'That invite didn’t work. You still got your tutorial rewards.';
            storage.set(`ftue.referral-notice:${session.accountId}`, referralNotice);
            ftueReceipt = await claim();
          }
          profile = await api.request('/v1/me', decodeMe);
        }
        if (track && tutorial.step === 'complete' && profile.ftueClaimed && api.authenticatedAccountId === account) {
          recordTutorialStep(storage, demo.userId, 'complete', demo.updatedAtMs, demo.createdAtMs);
          transferTutorialTelemetry(storage, demo.userId, account, track, api.clock.clock_offset_ms);
        }
        await api.reconcileIntents();
        deltaStartedAtSeq = mutationSeq;
        snapshot = await api.request(`/v1/sync/delta?cursor=${cursor}`, decodeSync);
        if (welcomeBeds && ftueReceipt) {
          const welcome = [
            { seedId: ftueReceipt.welcomeMythicSeedId, bed: welcomeBeds.mythic },
            { seedId: ftueReceipt.acceleratedSproutSeedId, bed: welcomeBeds.sprout },
          ];
          for (const { seedId, bed } of welcome) {
            if (!seedId || bed === undefined || !snapshot.seeds?.some(seed => seed.id === seedId)) continue;
            await sendGardenAction(api, snapshot, { type: 'plant', seedId, bed }, `ftue-welcome:${seedId}`);
          }
          const demo = get().demo;
          const { welcomeBeds: _planted, ...ftue } = demo.ftue;
          updateDemo({ ...demo, ftue }, true);
          deltaStartedAtSeq = mutationSeq;
          snapshot = await api.request(`/v1/sync/delta?cursor=${cursor}`, decodeSync);
        }
      }
      const events = [...snapshot.events];
      // The full garden arrives with each page. Drain forward-only event pages without looping on an unchanged cursor.
      for (let page = 1; page < 8 && snapshot.hasMore && snapshot.cursor > cursor; page++) {
        cursor = snapshot.cursor;
        snapshot = await api.request(`/v1/sync/delta?cursor=${cursor}`, decodeSync);
        events.push(...snapshot.events);
      }
      snapshot = { ...snapshot, events };
      if (track) {
        // Intent reconciliation can complete a first harvest after the profile was read.
        const firstHarvestPossible = profile.harvests === 0 || profile.harvests === 1;
        for (const event of events) {
          const payload = record(event.payload);
          const plant = payload?.plantId;
          if (typeof plant !== 'string') continue;
          const at = typeof event.createdAtMs === 'number' ? event.createdAtMs : undefined;
          if (event.topic === 'garden.strike' && payload?.outcome === 'accepted' && typeof payload.reaction === 'string') {
            track('first_mutation', { plant_id: plant, reaction: payload.reaction },
              { once: 'first_mutation' }, at);
          }
          if (event.topic === 'garden.terminal' && firstHarvestPossible && payload?.terminal === 'harvest' && record(payload.trophy)) {
            track('first_harvest', { plant_id: plant }, { once: 'first_harvest' }, at);
          }
        }
      }
      rememberFinds(storage, account, events, [...(prior?.accountId === account ? prior.snapshot.garden.plants : []), ...snapshot.garden.plants]);
      let bottle = syncBottle(events, prior?.accountId === session.accountId ? prior.bottle : undefined);
      if (snapshot.hasBottledStorm) {
        const jar = snapshot.bottledStorm;
        const lastBottledDay = jar ? utcDay(jar.expiresAtMs - WEATHER.bottle.expiryHours * 3_600_000) : bottle?.lastBottledDay;
        bottle = { ...(lastBottledDay === undefined ? {} : { lastBottledDay }), ...(jar ? { jar } : {}) };
      }
      const restockPeek = syncRestockPeek(events, prior?.accountId === session.accountId ? prior.restockPeek : undefined, api.clock.now());
      const firstHarvestKey = `starter.first-harvest:${session.accountId}`;
      let firstHarvestAtMs = Number(storage.getString(firstHarvestKey));
      if (!Number.isSafeInteger(firstHarvestAtMs) && profile.harvests === 1) {
        const harvest = events.find(event => event.topic === 'garden.terminal' && record(event.payload)?.terminal === 'harvest' &&
          record(record(event.payload)?.trophy) && typeof event.createdAtMs === 'number' && Number.isSafeInteger(event.createdAtMs));
        if (typeof harvest?.createdAtMs === 'number') {
          firstHarvestAtMs = harvest.createdAtMs;
          storage.set(firstHarvestKey, String(firstHarvestAtMs));
        }
      }
      localPatches = localPatches.filter(patch => patch.accountId !== session!.accountId || patch.inFlight || patch.seq > deltaStartedAtSeq);
      baseServerSnapshot = { accountId: session.accountId, snapshot };
      const patchedSnapshot = applyLocalPatches(snapshot, localPatches, session.accountId);
      const syncToken = ++syncSeq;
      const profileAndGarden: ServerGarden = {
        accountId: session.accountId, profile, snapshot: patchedSnapshot,
        forecast: prior?.accountId === session.accountId ? prior.forecast : null,
        shop: get().mode === 'server' && prior?.accountId === session.accountId ? prior.shop : null,
        bellJar: get().mode === 'server' && prior?.accountId === session.accountId ? prior.bellJar : null,
        knownSeeds: filteredKnownSeeds(session.accountId),
        ...(bottle ? { bottle } : {}),
        ...(restockPeek ? { restockPeek } : {}),
        ...(ftueReceipt ? { ftueReceipt } : {}),
        ...(Number.isSafeInteger(firstHarvestAtMs) ? { firstHarvestAtMs } : {}),
      };
      set({ mode: 'server', connection: 'online', server: profileAndGarden, nowMs: api.clock.now(), error: referralNotice });
      if (get().foreground) stopEvents ??= openEvents?.(() => {
        void Promise.resolve(syncFlight).then(() => {
          if (get().foreground) return get().sync();
        });
      }, String(snapshot.cursor));

      const [forecast, shop, bellJar] = await Promise.allSettled([
        api.request('/v1/weather/forecast', decodeForecast),
        api.request('/v1/shop/current', decodeShop),
        api.request('/v1/belljar', decodeBellJar),
      ]);
      const latest = get().server;
      if (latest?.accountId === profileAndGarden.accountId && syncSeq === syncToken) set({ server: {
        ...latest,
        forecast: forecast.status === 'fulfilled' ? forecast.value : latest.forecast,
        shop: shop.status === 'fulfilled' ? shop.value : latest.shop,
        bellJar: bellJar.status === 'fulfilled' ? bellJar.value.reservations : latest.bellJar,
      } });
    }

    return {
      mode: 'demo', connection: 'connecting', error: null, foreground: false, nowMs: initial.updatedAtMs,
      demo: initial, server: null, pending: false, notificationRefresh: 0,
      refreshAfterNotification() {
        set({ notificationRefresh: get().notificationRefresh + 1 });
        void get().sync();
      },
      tick() {
        const state = get();
        if (state.mode === 'server') {
          set({ nowMs: api.clock.now() });
          return;
        }
        const before = state.demo;
        const after = tickLocalGarden(before, deps.now(), activeSince);
        const persist = before.ftue !== after.ftue || before.offline !== after.offline ||
          before.bottle !== after.bottle || before.bellJar.length !== after.bellJar.length ||
          before.unlockedBeds !== after.unlockedBeds || before.bellJar.some((item, index) => item !== after.bellJar[index]);
        updateDemo(after, persist);
      },
      setForeground(foreground) {
        if (get().foreground === foreground) return;
        const now = deps.now();
        // Resolve missed epochs before starting a new foreground interval.
        if (get().mode === 'demo') {
          const demo = tickLocalGarden(get().demo, now, activeSince);
          updateDemo(foreground ? enterLocalSession(demo) : demo, true);
        }
        set({ foreground });
        activeSince = foreground ? now : null;
        if (foreground) void get().sync();
        else {
          stopEvents?.();
          stopEvents = undefined;
        }
      },
      setInviter(code) {
        const garden = get().demo;
        const inviterCode = publicInviter(code);
        if (garden.ftue.step === 'complete' || !inviterCode || inviterCode === get().server?.profile.inviteCode) return;
        updateDemo({ ...garden, ftue: { ...garden.ftue, inviterCode } }, true);
      },
      clearError() {
        referralNotice = null;
        if (session) storage.delete(`ftue.referral-notice:${session.accountId}`);
        set({ error: null });
      },
      sync() {
        if (deletingAccount || (deletedSession && get().demo.ftue.step !== 'complete')) return Promise.resolve();
        if (syncFlight) return syncFlight;
        const sync = async () => {
          try {
            if (deletedSession) {
              await clearGuestKey();
              storage.delete(deletedSessionKey);
              deletedSession = false;
            }
            await syncOnce();
          } catch (error) {
            if (error instanceof ApiError && error.status === 401 && session) {
              stopEvents?.();
              stopEvents = undefined;
              session = undefined;
              localPatches = [];
              baseServerSnapshot = undefined;
              api.setToken(undefined);
              try { await syncOnce(); } catch (retryError) { report(retryError); }
            } else report(error);
          }
        };
        syncFlight = sync().finally(() => { syncFlight = undefined; });
        return syncFlight;
      },
      async signInWithOAuth(provider, idToken, nonce) {
        if (deletingAccount || get().pending) throw new ApiError(409, 'ACTION_PENDING', 'One sec. Still finishing your last move.');
        await syncFlight;
        const now = deps.now();
        const utcOffset = deps.utcOffsetMinutes?.(now) ?? -new Date(now).getTimezoneOffset();
        const key = await guestKey();
        const oauthSession = await api.signInOAuth(provider, idToken, nonce, key, utcOffset, testerBuild);
        session = oauthSession;
        reportedOffset = utcOffset;
        ftueReceipt = undefined;
        referralNotice = storage.getString(`ftue.referral-notice:${oauthSession.accountId}`) ?? null;
        stopEvents?.();
        stopEvents = undefined;
        localPatches = [];
        baseServerSnapshot = undefined;
        if (deletedSession) {
          storage.delete(deletedSessionKey);
          deletedSession = false;
        }
        const currentDemo = get().demo;
        if (currentDemo.ftue.welcomeBeds) {
          const { welcomeBeds: _discarded, ...ftue } = currentDemo.ftue;
          updateDemo({ ...currentDemo, ftue }, true);
        }
        set({ server: null, error: null });
        await get().sync();
        const synced = get().server;
        if (synced?.accountId === oauthSession.accountId && synced.profile.ftueClaimed && get().demo.ftue.step !== 'complete') {
          const demo = get().demo;
          updateDemo({ ...demo, ftue: { ...demo.ftue, step: 'complete' } }, true);
        }
      },
      async deleteAccount() {
        if (deletingAccount || get().pending) throw new Error('One sec. Still finishing your last move.');
        const account = api.authenticatedAccountId;
        const previousDemoUserId = get().demo.userId;
        deletingAccount = true;
        try {
          await syncFlight;
          if (account !== api.authenticatedAccountId) throw new Error('You’ve switched accounts. Check which one you’re on, then try again.');
          await api.deleteAccount();
          session = undefined;
          reportedOffset = undefined;
          ftueReceipt = undefined;
          referralNotice = null;
          stopEvents?.();
          stopEvents = undefined;
          localPatches = [];
          baseServerSnapshot = undefined;
          deletedSession = true;
          storage.delete('tutorial.pending-destination');
          storage.delete('tutorial.web-handoff-source');
          storage.delete('daily.practice');
          storage.delete('daily.archives.v1');
          storage.delete('daily.entry-after-ftue');
          storage.delete('hatchery.practice.v1');
          storage.delete('onboarding.garden-tour.v1');
          storage.delete(`meta.local-claims.v1:${previousDemoUserId}`);
          if (account) {
            storage.delete(`meta.local-claims.v1:${account}`);
            storage.delete(`daily.ranked:${account}`);
            storage.delete(inventoryKey(account));
            storage.delete(`starter.first-harvest:${account}`);
            storage.delete(`ftue.referral-notice:${account}`);
          }
          const demo = createLocalGarden(deps);
          saveDemo(storage, demo);
          storage.set(deletedSessionKey, '1');
          set({ mode: 'demo', connection: 'offline', server: null, error: null, demo, nowMs: demo.updatedAtMs });
          // Keep the marker until a new tutorial completes. If secure storage is locked, retry before provisioning.
          await clearGuestKey().catch(() => undefined);
        } finally {
          deletingAccount = false;
        }
      },
      async dispatch(action, key = deps.id()) {
        const state = get();
        if (deletingAccount || nonPlantPending || (action.type !== 'plant' && inFlightPlants > 0)) {
          throw new ApiError(409, 'ACTION_PENDING', 'One sec. Still finishing your last move.');
        }
        set({ error: null });
        if (state.mode === 'demo') {
          get().tick();
          const garden = applyLocalAction(get().demo, action, deps);
          updateDemo(garden, true);
          if (action.type === 'ftue' && action.action.kind === 'complete') {
            if (enqueueTelemetry) recordTutorialStep(storage, garden.userId, 'complete', garden.updatedAtMs, garden.createdAtMs);
            void get().sync();
          }
          return undefined;
        }
        if (!state.server) throw new ApiError(409, 'SYNC_PENDING', 'Your garden is still loading. Try again.');
        const accountId = state.server.accountId;

        if (action.type === 'plant') {
          const optimistic = buildOptimisticPlant(state.server.snapshot, state.server.knownSeeds, action, key, api.clock.now());
          let patch: Extract<LocalPatch, { kind: 'plant' }> | undefined;
          if (optimistic) {
            patch = { id: key, accountId, kind: 'plant', seedId: action.seedId, plant: optimistic.plant, inFlight: true, seq: 0 };
            localPatches = [...localPatches, patch];
            reapplyPatches(accountId);
          }
          inFlightPlants++;
          updatePending();
          const priorChain = plantChain;
          const run = (async () => {
            await priorChain.catch(() => undefined);
            try {
              const live = get().server;
              if (!live || live.accountId !== accountId) {
                throw new ApiError(409, 'SYNC_PENDING', 'Your garden is still loading. Try again.');
              }
              const result = await sendGardenAction(api, live.snapshot, action, key);
              recordSeedReceipt(storage, live, action, result);
              const confirmed = decodePlantSafe(result, optimistic?.footprint ?? []);
              if (patch) {
                if (confirmed) {
                  patch.plant = confirmed;
                  patch.inFlight = false;
                  patch.seq = ++mutationSeq;
                } else {
                  removePatch(patch);
                }
              } else if (confirmed) {
                localPatches = [...localPatches, { id: key, accountId, kind: 'plant', seedId: action.seedId, plant: confirmed, inFlight: false, seq: ++mutationSeq }];
              }
              reapplyPatches(accountId);
              if (!confirmed) {
                await syncFlight;
                await get().sync();
              }
              return result;
            } catch (error) {
              if (patch) {
                removePatch(patch);
                reapplyPatches(accountId);
              }
              if (error instanceof ApiUnavailableError) report(error);
              else set({ error: error instanceof Error ? error.message : 'That didn’t work. Try again.' });
              throw error;
            } finally {
              inFlightPlants--;
              updatePending();
            }
          })();
          plantChain = run.catch(() => undefined);
          return run;
        }

        if (action.type === 'move') {
          const optimistic = buildOptimisticMove(state.server.snapshot, action);
          let patch: Extract<LocalPatch, { kind: 'move' }> | undefined;
          if (optimistic) {
            patch = { id: key, accountId, kind: 'move', plantId: optimistic.plant.plantId, plant: optimistic.plant, inFlight: true, seq: 0 };
            localPatches = [...localPatches, patch];
            reapplyPatches(accountId);
          }
          nonPlantPending = true;
          updatePending();
          try {
            const result = await sendGardenAction(api, state.server.snapshot, action, key);
            const confirmed = decodePlantSafe(result, optimistic?.footprint ?? []);
            if (patch) {
              if (confirmed) {
                patch.plant = confirmed;
                patch.inFlight = false;
                patch.seq = ++mutationSeq;
              } else {
                removePatch(patch);
              }
            } else if (confirmed) {
              localPatches = [...localPatches, { id: key, accountId, kind: 'move', plantId: confirmed.plantId, plant: confirmed, inFlight: false, seq: ++mutationSeq }];
            }
            reapplyPatches(accountId);
            if (!confirmed) {
              await syncFlight;
              await get().sync();
            }
            return result;
          } catch (error) {
            if (patch) {
              removePatch(patch);
              reapplyPatches(accountId);
            }
            if (error instanceof ApiUnavailableError) report(error);
            else set({ error: error instanceof Error ? error.message : 'That didn’t work. Try again.' });
            throw error;
          } finally {
            nonPlantPending = false;
            updatePending();
          }
        }

        nonPlantPending = true;
        updatePending();
        try {
          const result = await sendGardenAction(api, state.server.snapshot, action, key);
          recordSeedReceipt(storage, state.server, action, result);
          const current = get().server;
          if (current?.accountId === accountId) {
            set({ server: { ...current, knownSeeds: filteredKnownSeeds(current.accountId) } });
          }
          // A refresh triggered before this response can still hold a pre-mutation snapshot.
          await syncFlight;
          await state.sync();
          return result;
        } catch (error) {
          if (error instanceof ApiUnavailableError) report(error);
          else set({ error: error instanceof Error ? error.message : 'That didn’t work. Try again.' });
          throw error;
        } finally {
          nonPlantPending = false;
          updatePending();
        }
      },
    };
  });
}

export const selectOffline = (state: GardenStore) => state.mode === 'demo';
export const selectSuncoins = (state: GardenStore) => state.mode === 'server' ? state.server?.snapshot.suncoins ?? 0 : state.demo.suncoins;
export function selectSeeds(state: GardenStore): readonly Seed[] | null {
  if (state.mode === 'demo') return state.demo.seeds;
  if (state.server?.snapshot.seeds) return state.server.snapshot.seeds;
  return state.server?.knownSeeds.length ? state.server.knownSeeds : null;
}
export const selectFtue = (state: GardenStore) => state.demo.ftue;
export const selectFtueComplete = (state: GardenStore) => state.mode === 'server' || state.demo.ftue.step === 'complete';
export const selectForecast = (state: GardenStore) => state.mode === 'server' ? state.server?.forecast ?? null
  : localForecast(state.demo.userId, state.nowMs, state.demo.utcOffsetMinutes);
export const selectShop = (state: GardenStore) => state.mode === 'server' ? state.server?.shop ?? null
  : localShop(state.demo.userId, state.nowMs);
export const selectBellJar = (state: GardenStore) => state.mode === 'server' ? state.server?.bellJar ?? null : state.demo.bellJar;

export function selectFirstFront(state: GardenStore): FirstFrontView | null {
  const front = state.mode === 'server' ? state.server?.snapshot.garden.firstFront ?? null : localFirstFront(state.demo, state.nowMs);
  return front && front.active && state.nowMs < front.expiresAtMs ? front : null;
}

const noRacks: readonly StormRackView[] = [];
export function selectStormRacks(state: GardenStore): readonly StormRackView[] {
  if (state.mode === 'demo') return localStormRacks(state.demo, state.nowMs);
  return state.server?.snapshot.garden.stormRacks.filter(rack => rack.day === utcDay(state.nowMs) && rack.jars.length > 0) ?? noRacks;
}

/** The purchase token that buys one Epic seed of the player's choice. */
export function selectEpicSelector(state: GardenStore): string | undefined {
  return state.mode === 'server'
    ? state.server?.snapshot.items.find(item => item.itemId === 'epic_selector' && item.quantity > 0)?.inventoryId : undefined;
}

export function selectBottledStorm(state: GardenStore): NonNullable<BottleState['jar']> | null {
  const server = state.server;
  const jar = state.mode === 'demo' ? state.demo.bottle.jar
    : server?.snapshot.hasBottledStorm ? server.snapshot.bottledStorm : server?.bottle?.jar;
  return jar && jar.expiresAtMs > state.nowMs ? jar : null;
}

export interface GardenPrompt {
  readonly promptId: string;
  readonly plantId: string;
  readonly weather: StrikeWeather;
  readonly reaction: ReactionId | null;
  readonly reactionClass: 'good' | 'neutral' | 'bad';
  readonly shatterPercent: number;
  readonly interceptPercent: number;
}

export function selectPrompt(state: GardenStore): GardenPrompt | null {
  if (state.mode === 'server') return state.server?.snapshot.nextPrompt ?? null;
  const prompt = localPrompt(state.demo, state.nowMs);
  return prompt ? {
    promptId: localPromptId(prompt.strike), plantId: prompt.strike.plantId, weather: prompt.strike.weather,
    reaction: prompt.plan.reaction.id ?? null, reactionClass: prompt.plan.reaction.class,
    shatterPercent: prompt.shatterPercent, interceptPercent: prompt.interceptPercent,
  } : null;
}

/** Coordinates for both modes. Read local risk values only from the demo board. */
export function selectGarden(state: GardenStore) {
  if (state.mode === 'server') return state.server?.snapshot.garden ?? null;
  const board = state.demo.offline.board;
  const cells = unlockedCells(state.demo.unlockedBeds, board.columns);
  return {
    rows: board.rows, columns: board.columns,
    beds: cells.map((cell, index) => ({ bedId: `demo:${index + 1}`, number: index + 1, cell,
      overnightRiskHold: state.demo.overnightBeds.includes(index + 1) })),
    lanternBedId: state.demo.lanternBed === null ? null : `demo:${state.demo.lanternBed}`,
    firstFront: null, stormRacks: noRacks,
    plants: board.pieces.map(piece => {
      const cell = pieceCell(piece);
      const bed = cells.indexOf(cell) + 1;
      const plant = isFlora(piece) ? piece.plant : null;
      return {
        kind: piece.kind, bedId: `demo:${bed}`, cells: isFlora(piece) ? piece.cells : [cell],
        plantId: plant?.id ?? `demo:support:${cell}`,
        speciesId: plant ? state.demo.species[plant.id] ?? 'flora' : piece.kind,
        rarity: plant?.rarity ?? 'common' as const, state: 'GROWING' as const, plantedAtMs: null,
        readyAtMs: plant?.readyAtMs ?? 0, redirect: piece.kind === 'copper_reed' ? piece.redirect : null,
        strikes: plant?.strikes ?? [], checksUsed: plant?.checksUsed ?? 0, goodReactions: plant?.goodReactions ?? 0,
        glassShell: plant?.glassShell ?? false, weightRange: null,
        // The server also reveals weight on the second strike.
        ...(plant && plant.strikes.length >= 2 ? { weightGrams: plant.weightGrams } : {}),
        ...(plant ? { releasedTransfers: plant.releasedTransfers } : {}),
        ...(plant?.provenance ? { provenance: plant.provenance } : {}),
        overnightRiskHold: state.demo.overnightBeds.includes(bed),
      };
    }),
  };
}

export function serverPurchaseSeedId(receipt: unknown): string | undefined {
  const value = record(receipt)?.seedId;
  return typeof value === 'string' ? value : undefined;
}
