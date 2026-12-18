import { isGenePattern, isGeneVariant, REACTIONS, WEATHER, type GenePattern, type GeneVariant, type ReactionId, type StrikeWeather,
  type Weather, type Wind } from '@bloomshock/engine';
import { ApiClient, ApiError, ApiProtocolError, record, type ApiPath } from '../net/api';
import { decodeCosmetics } from '../net/cosmetics';
import type { GardenAction } from './local-garden';
import type { BellJarReservation, Seed, SeedKind, ShopEpoch, ShopSlot } from './model';
import type { localForecast } from './weather';
import type { FirstFrontView, StormRackView } from './racks';
import { AD_PLACEMENTS } from '@bloomshock/telemetry';
import { OAUTH_PROVIDERS, type OAuthProvider } from '../platform/oauth-helpers';

function object(value: unknown) {
  const data = record(value);
  if (!data) throw new ApiProtocolError();
  return data;
}

function string(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new ApiProtocolError();
  return value;
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new ApiProtocolError();
  return value;
}

function nonnegative(value: unknown): number {
  const result = integer(value);
  if (result < 0) throw new ApiProtocolError();
  return result;
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new ApiProtocolError();
  return value;
}

function array<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new ApiProtocolError();
  return value.map(parse);
}

function member<const T extends string>(value: unknown, options: readonly T[]): T {
  const match = options.find(option => option === value);
  if (match === undefined) throw new ApiProtocolError();
  return match;
}

function weather(value: unknown): Weather {
  return member(value, Object.keys(WEATHER.odds) as Weather[]);
}

function strike(value: unknown): StrikeWeather {
  const type = weather(value);
  if (type === 'clear') throw new ApiProtocolError();
  return type;
}

function wind(value: unknown): Wind {
  return member(value, WEATHER.winds);
}

const rarities = ['common', 'rare', 'epic', 'mythic', 'prismatic'] as const;

/** Optional gene fields. Unknown values are ignored so an older client never rejects a sync. */
export function geneFields(data: Record<string, unknown>): { gene?: GeneVariant; genePattern?: GenePattern } {
  if (!isGeneVariant(data.gene)) return {};
  return { gene: data.gene, ...(data.gene === 'half_moon' ? { genePattern: isGenePattern(data.genePattern) ? data.genePattern : 0 } : {}) };
}
const provenances = ['ordinary', 'first_front', 'experiment'] as const;
const kinds = ['flora', 'titan', 'mist_fern', 'copper_reed', 'canopy'] as const satisfies readonly SeedKind[];

export function decodePlant(value: unknown) {
  const data = object(value);
  const weight = data.weightRange == null ? null : object(data.weightRange);
  const weightRange = weight ? { minKg: nonnegative(weight.minKg), maxKg: nonnegative(weight.maxKg) } : null;
  return {
    plantId: string(data.plantId), bedId: string(data.bedId), speciesId: string(data.speciesId), rarity: member(data.rarity, rarities),
    kind: member(data.kind, kinds),
    state: member(data.state, ['GROWING', 'LOCKED', 'COMMITTED', 'HARVEST', 'SHATTER', 'PRESERVE', 'GRAFT']),
    plantedAtMs: nonnegative(data.plantedAtMs), readyAtMs: nonnegative(data.readyAtMs),
    redirect: data.redirect == null ? null : wind(data.redirect),
    strikes: array(data.strikes, strike), checksUsed: nonnegative(data.checksUsed),
    goodReactions: nonnegative(data.goodReactions), glassShell: boolean(data.glassShell), weightRange,
    overnightRiskHold: boolean(data.overnightRiskHold),
    cells: array(data.cells, nonnegative),
    ...(data.provenance == null ? {} : { provenance: member(data.provenance, provenances) }),
    ...(data.weightGrams == null ? {} : { weightGrams: nonnegative(data.weightGrams) }),
    ...(data.releasedTransfers == null ? {} : { releasedTransfers: nonnegative(data.releasedTransfers) }),
    ...(data.escrowClaim == null ? {} : { escrowClaim: nonnegative(data.escrowClaim) }),
    ...(data.harvestSuncoins == null ? {} : { harvestSuncoins: nonnegative(data.harvestSuncoins) }),
    ...(data.harvestAppraisal == null ? {} : { harvestAppraisal: nonnegative(data.harvestAppraisal) }),
    ...(typeof data.peakShatterPercent === 'number' ? { peakShatterPercent: nonnegative(data.peakShatterPercent) } : {}),
    ...(data.geneIntro === true ? { geneIntro: true } : {}),
    ...geneFields(data),
  };
}
const plant = decodePlant;

function prompt(value: unknown) {
  if (value == null) return null;
  const data = object(value);
  return {
    promptId: string(data.promptId), plantId: string(data.plantId), epochId: nonnegative(data.epochId), weather: strike(data.weather),
    reaction: data.reaction == null ? null : member(data.reaction, Object.keys(REACTIONS) as ReactionId[]),
    reactionClass: member(data.reactionClass, ['good', 'neutral', 'bad']),
    shatterPercent: nonnegative(data.shatterPercent), interceptPercent: nonnegative(data.interceptPercent),
  };
}

function seed(value: unknown): Seed {
  const data = object(value);
  return {
    id: string(data.id ?? data.seedId), speciesId: string(data.speciesId),
    kind: member(data.kind, kinds), rarity: member(data.rarity, rarities),
    ...(data.growthOverrideMs == null ? {} : { growthOverrideMs: nonnegative(data.growthOverrideMs) }),
    ...(data.noFractureDrop == null ? {} : { noFractureDrop: boolean(data.noFractureDrop) }),
    ...(data.provenance == null ? {} : { provenance: member(data.provenance, provenances) }),
    ...(data.mysteryBulb === true ? { mysteryBulb: true } : {}),
  };
}

function firstFront(value: unknown): FirstFrontView | null {
  if (value == null) return null;
  const data = object(value);
  return { active: boolean(data.active), startedAtMs: nonnegative(data.startedAtMs), expiresAtMs: nonnegative(data.expiresAtMs),
    completedAtMs: data.completedAtMs == null ? null : nonnegative(data.completedAtMs),
    nextJarAtMs: data.nextJarAtMs == null ? null : nonnegative(data.nextJarAtMs), hand: array(data.hand, strike),
    handRevision: nonnegative(data.handRevision), remaining: nonnegative(data.remaining) };
}

function stormRack(value: unknown): StormRackView {
  const data = object(value);
  return { day: nonnegative(data.day), rackNumber: nonnegative(data.rackNumber), handRevision: nonnegative(data.handRevision),
    jars: array(data.jars, strike) };
}

export function decodeSeeds(value: unknown): readonly Seed[] {
  return array(value, seed);
}

export function decodeSync(value: unknown) {
  const data = object(value);
  const garden = object(data.garden);
  const rows = nonnegative(garden.rows);
  const columns = nonnegative(garden.columns);
  if (!((rows === 2 && columns === 2) || ((rows === 3 || rows === 4) && columns === 4))) {
    throw new ApiProtocolError('Your garden didn’t load. Try again.');
  }
  const beds = array(garden.beds, value => {
    const bed = object(value);
    return { bedId: string(bed.bedId), number: nonnegative(bed.number), cell: nonnegative(bed.cell),
      overnightRiskHold: boolean(bed.overnightRiskHold) };
  });
  const plants = array(garden.plants, plant);
  const seeds = record(data.inventory)?.seeds ?? data.seeds ?? garden.seeds;
  const bottle = data.bottledStorm == null ? null : object(data.bottledStorm);
  return {
    cursor: nonnegative(data.cursor), hasMore: boolean(data.hasMore), catchingUp: data.catchingUp === true,
    nextPrompt: prompt(data.nextPrompt), suncoins: nonnegative(data.suncoins),
    weatherEpochId: data.weatherEpochId == null ? null : nonnegative(data.weatherEpochId),
    garden: { rows, columns, beds, plants, lanternBedId: garden.lanternBedId == null ? null : string(garden.lanternBedId),
      firstFront: firstFront(garden.firstFront), stormRacks: garden.stormRacks == null ? [] : array(garden.stormRacks, stormRack) },
    items: array(record(data.inventory)?.items ?? [], value => {
      const item = object(value);
      return { inventoryId: string(item.inventoryId), itemId: string(item.itemId), quantity: nonnegative(item.quantity) };
    }),
    seeds: seeds === undefined ? null : decodeSeeds(seeds),
    bottledStorm: bottle ? { weather: strike(bottle.weather), expiresAtMs: nonnegative(bottle.expiresAtMs) } : null,
    hasBottledStorm: Object.hasOwn(data, 'bottledStorm'),
    ownedTrophies: data.ownedTrophies === undefined ? [] : array(data.ownedTrophies, value => {
      const item = object(value);
      return { trophyId: string(item.trophyId), speciesId: string(item.speciesId),
        rarity: item.rarity == null ? null : member(item.rarity, rarities), kind: item.kind == null ? null : member(item.kind, kinds),
        appraisal: nonnegative(item.appraisal), weightGrams: item.weightGrams == null ? null : nonnegative(item.weightGrams),
        strikes: array(item.strikes, strike), reactions: array(item.reactions, value => member(value, Object.keys(REACTIONS) as ReactionId[])),
        goodReactions: item.goodReactions == null ? null : nonnegative(item.goodReactions),
        provenance: member(item.provenance, ['earned', 'purchased', 'auction_purchase', 'exhibition', 'heirloom', 'ineligible']),
        frame: item.frame == null ? null : string(item.frame), tradeable: boolean(item.tradeable), createdAtMs: nonnegative(item.createdAtMs),
        ...geneFields(item),
        peakShatterPercent: typeof item.peakShatterPercent === 'number' ? nonnegative(item.peakShatterPercent) : null,
        stormsSurvived: typeof item.stormsSurvived === 'number' ? nonnegative(item.stormsSurvived) : null,
        cultivatedBy: typeof item.cultivatedBy === 'string' && item.cultivatedBy ? item.cultivatedBy : null,
        serial: typeof item.serial === 'number' ? nonnegative(item.serial) : null };
    }),
    hasOwnedTrophies: Object.hasOwn(data, 'ownedTrophies'),
    pendingAdCompensations: data.pendingAdCompensations === undefined ? [] : array(data.pendingAdCompensations, value => {
      const item = object(value);
      return { type: member(item.type, ['ad_reward_compensated']), attemptId: string(item.attemptId),
        placement: member(item.placement, AD_PLACEMENTS), message: string(item.message) };
    }),
    events: array(data.events, object),
  };
}

export function decodeMe(value: unknown) {
  const data = object(value);
  const balances = object(data.balances);
  const quiet = object(data.quietHours);
  const activity = record(data.activity);
  const dailyContractsRaw = record(data.dailyContracts);
  const raidRaw = record(data.raid);
  const dailyContracts = dailyContractsRaw ? {
    windowStartsAtMs: nonnegative(dailyContractsRaw.windowStartsAtMs),
    windowEndsAtMs: nonnegative(dailyContractsRaw.windowEndsAtMs),
    harvests: nonnegative(dailyContractsRaw.harvests),
    target: nonnegative(dailyContractsRaw.target),
    reward: nonnegative(dailyContractsRaw.reward),
    completed: boolean(dailyContractsRaw.completed),
    completedToday: nonnegative(dailyContractsRaw.completedToday),
    totalToday: nonnegative(dailyContractsRaw.totalToday),
  } : null;
  const raid = raidRaw ? {
    charges: raidRaw.charges == null ? 0 : nonnegative(raidRaw.charges),
    shields: raidRaw.shields == null ? 0 : nonnegative(raidRaw.shields),
  } : null;
  return {
    id: string(data.id), createdAtMs: nonnegative(data.createdAtMs), ftueClaimed: boolean(data.ftueClaimed),
    ...decodeCosmetics(data),
    cohortId: typeof data.cohortId === 'string' && data.cohortId.trim() ? data.cohortId : 'organic',
    configVersion: typeof data.configVersion === 'string' && data.configVersion.trim() ? data.configVersion
      : process.env.EXPO_PUBLIC_TELEMETRY_CONFIG_VERSION?.trim() || 'm3-v1',
    harvests: activity?.harvests == null ? null : nonnegative(activity.harvests),
    activeDays: activity?.activeDays == null ? 1 : nonnegative(activity.activeDays),
    contracts: activity?.contracts == null ? 0 : nonnegative(activity.contracts),
    dailyContracts,
    raid,
    rowId: data.rowId == null ? null : string(data.rowId),
    guildId: data.guildId == null ? null : string(data.guildId),
    greenhousePassUntilMs: data.greenhousePassUntilMs == null ? null : nonnegative(data.greenhousePassUntilMs),
    seasonPassId: data.seasonPassId == null ? null : string(data.seasonPassId),
    unlockedBeds: Array.isArray(data.unlockedBeds) ? array(data.unlockedBeds, nonnegative) : null,
    utcOffsetMinutes: integer(data.utcOffsetMinutes ?? quiet.utcOffsetMinutes),
    ...decodeSeasonOffer(data),
    handle: data.handle == null ? null : string(data.handle), inviteCode: string(data.inviteCode), privacyEnabled: data.privacyEnabled === true,
    linkedProviders: (data.linkedProviders == null ? [] : array(data.linkedProviders, item => member(item, OAUTH_PROVIDERS))) as readonly OAuthProvider[],
    quietHours: { startMinute: nonnegative(quiet.startMinute), durationMinutes: nonnegative(quiet.durationMinutes),
      utcOffsetMinutes: integer(quiet.utcOffsetMinutes), editedAtMs: quiet.editedAtMs == null ? null : nonnegative(quiet.editedAtMs) },
    balances: {
      suncoins: nonnegative(balances.suncoins), purchasedDewdrops: nonnegative(balances.purchasedDewdrops),
      promoDewdrops: nonnegative(balances.promoDewdrops), legacy: nonnegative(balances.legacy),
      essence: nonnegative(balances.essence), dust: nonnegative(balances.dust), hatchTickets: nonnegative(balances.hatchTickets),
    },
  };
}

export function decodeSeasonOffer(data: Record<string, unknown>) {
  const offers = data.offerEligibility === undefined ? null : object(data.offerEligibility);
  return {
    seasonEndMs: data.seasonEndMs == null ? null : nonnegative(data.seasonEndMs),
    freeTrackTier: data.freeTrackTier == null ? null : nonnegative(data.freeTrackTier),
    offerEligibility: offers ? { seasonPass: offers.seasonPass === undefined ? null : boolean(offers.seasonPass) } : null,
  };
}

export function decodeFtueReceipt(value: unknown) {
  const data = object(value);
  return {
    trophyId: string(data.trophyId), appraisal: nonnegative(data.appraisal),
    unlockedBeds: array(data.unlockedBeds, nonnegative),
    harvestSuncoins: nonnegative(data.harvestSuncoins), raidSuncoins: nonnegative(data.raidSuncoins),
    welcomeMythicSeeds: nonnegative(data.welcomeMythicSeeds), acceleratedSproutSeeds: nonnegative(data.acceleratedSproutSeeds),
    acceleratedGrowthMs: nonnegative(data.acceleratedGrowthMs),
    welcomeMythicSeedId: data.welcomeMythicSeedId == null ? null : string(data.welcomeMythicSeedId),
    acceleratedSproutSeedId: data.acceleratedSproutSeedId == null ? null : string(data.acceleratedSproutSeedId),
  };
}

export function decodeForecast(value: unknown): ReturnType<typeof localForecast> {
  const data = object(value);
  const exact = (value: unknown) => {
    const item = object(value);
    return { epochId: nonnegative(item.epochId), startsAtMs: nonnegative(item.startsAtMs),
      weather: weather(item.weather), wind: wind(item.wind), season: member(item.season, ['S1', 'S2', 'S3']),
      inversion: item.inversion == null ? null : member(item.inversion, Object.keys(REACTIONS) as ReactionId[]) };
  };
  return {
    current: exact(data.current), exact: array(data.exact, exact),
    bands: array(data.bands, value => {
      const item = object(value);
      const odds = object(item.odds);
      return { epochId: nonnegative(item.epochId), startsAtMs: nonnegative(item.startsAtMs),
        odds: Object.fromEntries(Object.keys(WEATHER.odds).map(type => {
          const band = object(odds[type]);
          return [type, { minPercent: nonnegative(band.minPercent), maxPercent: nonnegative(band.maxPercent) }];
        })) };
    }),
    primeWindows: array(data.primeWindows, value => {
      const item = object(value);
      if (item.guaranteedNonClear !== true) throw new ApiProtocolError();
      return { startsAtMs: nonnegative(item.startsAtMs), endsAtMs: nonnegative(item.endsAtMs),
        localTime: string(item.localTime), utcOffsetMinutes: integer(item.utcOffsetMinutes), guaranteedNonClear: true };
    }),
  };
}

function decodeSlot(data: Record<string, unknown>): ShopSlot {
  return { slot: nonnegative(data.slot), speciesId: string(data.speciesId), kind: member(data.kind, kinds),
    rarity: member(data.rarity, rarities), price: nonnegative(data.price) };
}

export function decodeShop(value: unknown): ShopEpoch {
  const data = object(value);
  return {
    shopEpochId: nonnegative(data.shopEpochId), startsAtMs: nonnegative(data.startsAtMs),
    expiresAtMs: nonnegative(data.expiresAtMs), slots: array(data.slots, value => decodeSlot(object(value))),
  };
}

export function decodeBellJar(value: unknown): { slots: number; reservations: readonly BellJarReservation[] } {
  const data = object(value);
  return { slots: nonnegative(data.slots), reservations: array(data.reservations, value => {
    const slot = object(value);
    return { ...decodeSlot(slot), reservationId: string(slot.reservationId), shopEpochId: nonnegative(slot.shopEpochId),
      expiresAtMs: nonnegative(slot.expiresAtMs), lockedBasePrice: nonnegative(slot.lockedBasePrice),
      voucherPrice: nonnegative(slot.voucherPrice) };
  }) };
}

export type ServerSnapshot = ReturnType<typeof decodeSync>;
export type ServerProfile = ReturnType<typeof decodeMe>;

export function sendGardenAction(api: ApiClient, snapshot: ServerSnapshot, action: GardenAction, key: string) {
  const bed = (number: number) => {
    const found = snapshot.garden.beds.find(bed => bed.number === number);
    if (!found) throw new ApiError(409, 'BED_LOCKED', 'That bed is locked. Pick another.');
    return found;
  };
  const bedId = (number: number) => bed(number).bedId;
  const post = (path: ApiPath, body: unknown) => api.request(path, object, { method: 'POST', body, idempotencyKey: key });
  switch (action.type) {
    case 'plant': return post('/v1/garden/plant', { seedId: action.seedId, bedId: bedId(action.bed),
      ...(action.redirect ? { redirect: action.redirect } : {}) });
    case 'harvest': return post('/v1/garden/harvest', { plantId: action.plantId });
    case 'preserve': return post('/v1/garden/preserve', { plantId: action.plantId });
    case 'graft': return post('/v1/garden/graft', { plantId: action.plantId, partnerPlantId: action.partnerPlantId });
    case 'hold': return Promise.resolve({});
    case 'resolvePrompt': {
      const promptId = action.promptId ?? snapshot.nextPrompt?.promptId;
      if (!promptId) throw new ApiError(409, 'NO_QUEUED_STRIKE', 'No strike is waiting.');
      return post('/v1/garden/queued-strike/resolve', { promptId, choice: action.choice });
    }
    case 'buySeed': return post('/v1/shop/buy', { shopEpochId: action.epochId, slot: action.slot });
    case 'buyBellJar': return post('/v1/belljar/buy', { reservationId: action.reservationId, useVoucher: action.useVoucher ?? false });
    case 'captureBottle': return post('/v1/garden/bottle-storm', { action: 'capture' });
    case 'unleashBottle': return post('/v1/garden/bottle-storm', { action: 'unleash', wind: action.wind });
    case 'fireFirstFront': return post('/v1/garden/first-front/fire',
      { jarIndex: action.jarIndex, handRevision: action.handRevision, wind: action.wind, ...(action.discard ? { discard: true } : {}) });
    case 'fireStormRack': return post('/v1/garden/storm-rack/fire', { day: action.day, rackNumber: action.rackNumber,
      jarIndex: action.jarIndex, handRevision: action.handRevision, wind: action.wind });
    case 'speedUp': return post('/v1/garden/speed-up', { plantId: action.plantId });
    case 'unlockBeds': return post('/v1/garden/beds/unlock', {});
    case 'setLantern': return post('/v1/garden/black-lantern', { bedId: bedId(action.bed), enabled: action.enabled });
    case 'setOvernight': return post('/v1/garden/overnight-risk-hold', { bedId: bedId(action.bed), enabled: action.enabled });
    case 'setQuietHours': return post('/v1/push/quiet-hours', { startMinute: action.startMinute, durationMinutes: action.durationMinutes });
    case 'move': {
      const source = bed(action.fromBed);
      const plant = snapshot.garden.plants.find(plant => plant.cells.includes(source.cell));
      if (!plant) throw new ApiError(409, 'BED_EMPTY', 'There’s nothing in that bed.');
      return post('/v1/garden/move', { plantId: plant.plantId, targetBedId: bedId(action.toBed) });
    }
    case 'ftue': throw new ApiError(409, 'FTUE_ALREADY_CLAIMED', 'You already finished the tutorial.');
  }
}
