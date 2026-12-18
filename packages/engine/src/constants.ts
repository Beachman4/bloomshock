import type { Rarity, ReactionId, StrikeWeather } from './types.js';

function freeze<const T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export const CURRENCIES = freeze({
  appraisal: { glyph: '✦', name: 'Trophy value' },
  suncoins: { glyph: '☀', name: 'Suncoins' },
  dewdrops: { glyph: '💧', name: 'Dewdrops', spendOrder: ['promo', 'purchased'] },
  legacy: { glyph: '🏛', name: 'Legacy Tokens' },
  essence: { glyph: '✧', name: 'Mythic Essence' },
  dust: { glyph: '❀', name: 'Botanical Dust' },
} as const);

export const WEATHER = freeze({
  epochMinutes: 12, epochsPerDay: 120, odds: { clear: .25, rain: .22, frost: .18, lightning: .16, blood_moon: .12, aurora: .07 },
  winds: ['N', 'S', 'E', 'W'], exactEpochs: 3, bandEpochs: 3, primeWindows: 3,
  primeHorizonHours: 24, primeSpacingHours: 8, primeDailyRotationHours: 2,
  growthMinutes: { common: 15, rare: 30, epic: 45, mythic: 60, prismatic: 60 },
  fertilizerMinutes: 15, maxChecks: 6, maxStrikes: 5, offlineStackCap: 2,
  bottle: { dailyLimit: 1, capacity: 1, expiryHours: 24 },
} as const);

function sprintSeed(growthMs: number, floorGrams: number | null = null) {
  return {
    rarity: 'common', kind: 'flora', bound: true, no_fracture_drop: true, provenance: 'first_front',
    growth_override_ms: growthMs, weight_floor_grams: floorGrams,
  } as const;
}

export const FIRST_FRONT = freeze({
  deck: ['rain', 'lightning', 'frost', 'blood_moon', 'aurora', 'rain', 'lightning', 'frost',
    'blood_moon', 'rain', 'lightning', 'frost'] as const satisfies readonly StrikeWeather[],
  handSize: 3, fastJars: 6, fastIntervalMs: 25_000, slowIntervalMs: 60_000, expiryMs: 86_400_000,
  // Separate from shop Commons so a favourable deck can stay inside the issuance budget.
  baseValue: 14,
  seeds: [
    sprintSeed(20_000), sprintSeed(20_000, 10_000), sprintSeed(20_000), sprintSeed(20_000),
    sprintSeed(60_000), sprintSeed(60_000, 50_000), sprintSeed(60_000), sprintSeed(60_000),
  ],
});

export const STORM_RACK = freeze({
  source: 'missed_offline_storms', minJars: 3, dayZeroMaxJars: 3, maxJars: 5, racksPerUtcDay: 3,
});

// Launch art order. New artwork must not change an existing seed's recipe or passive.
export const SPECIES_ART_V1 = freeze({
  common: ['brinewick', 'gutter_umbel', 'rainspoon', 'sootlace_crozier'],
  rare: ['blackglass_thistle', 'stormvein_orchid', 'undertow_bell'],
  epic: ['ferric_lantern', 'red_maw'], mythic: ['fulmen_coil', 'night_sail'], prismatic: ['pearlstorm'],
} as const satisfies Record<Rarity, readonly string[]>);
export type SpeciesArtId = typeof SPECIES_ART_V1[Rarity][number] | 'starfruit_titan';
const floraIds = Object.values(SPECIES_ART_V1).flat();

export function canonicalArtIdV1(speciesId: string, rarity: Rarity): SpeciesArtId {
  if (speciesId === 'ftue_starfruit' || speciesId === 'titan' || speciesId === 'starfruit_titan') return 'starfruit_titan';
  const existing = floraIds.find(id => id === speciesId);
  if (existing) return existing;
  const roster = SPECIES_ART_V1[rarity];
  const numbered = /^sp_[a-z]+_(\d+)$/.exec(speciesId);
  let index = 0;
  if (numbered) index = Math.max(0, Number(numbered[1]) - 1);
  else for (let i = 0; i < speciesId.length; i++) index = (Math.imul(index, 31) + speciesId.charCodeAt(i)) >>> 0;
  return roster[index % roster.length] ?? roster[0];
}

export const SPECIES_RULES = freeze({
  fulmen_coil: 'double_arc', night_sail: 'clockwise_wind', stormvein_orchid: 'diagonal_arc',
  gutter_umbel: 'shelter_downwind', blackglass_thistle: 'stop_frost', rainspoon: 'draw_arc',
} as const satisfies Partial<Record<SpeciesArtId, string>>);

export const REACTION_CLASSES = freeze({
  good: { appraisalMultiplier: 1.5, suncoinMultiplier: 1.15, shatterDeltaPoints: -15 },
  neutral: { appraisalMultiplier: 1, suncoinMultiplier: 1, shatterDeltaPoints: 0 },
  bad: { appraisalMultiplier: 1, suncoinMultiplier: 1, shatterDeltaPoints: 15 },
} as const);

export const REACTIONS = freeze({
  conducted: { pair: ['rain', 'lightning'], class: 'good', arcTargets: 1 },
  glasswort: { pair: ['rain', 'frost'], class: 'good', shellUses: 1 },
  overload: { pair: ['lightning', 'blood_moon'], class: 'good', extraDraws: 1 },
  eclipse: { pair: ['blood_moon', 'aurora'], class: 'good', frame: 'eclipse' },
  black_ice: { pair: ['frost', 'blood_moon'], class: 'good', cloakMinutes: 60 },
  fracture: { pair: ['frost', 'lightning'], class: 'bad', boundRareSeeds: 2, seedsPerAccountDay: 4, noFractureDrop: true },
  short_circuit: { pair: ['lightning', 'rain'], class: 'bad' },
} as const satisfies Record<ReactionId, { pair: readonly [StrikeWeather, StrikeWeather]; class: 'good' | 'bad'; [key: string]: unknown }>);

export const STRIKE_MATH = freeze({
  g: [1, 4, 3.5, 3, 2.5, 2.5], D: [1, 3, 6, 8.5, 15.5, 37],
  baseShatterPoints: [0, 0, 0, 25, 45, 60], maxShatterPoints: 95,
  maxGoodReactions: 3, hyperbolicScale: 9999, suncoinCap: 100, shatterPayoutPercent: 25,
} as const);

export const GENES = freeze({
  dailyPlantCap: 8,
  odds: { half_moon: 0.04, ghost: 0.01 },
  patterns: 4,
  variants: {
    half_moon: {
      label: 'Half-Moon',
      latin: 'var. dimidiata',
      appraisalMultiplier: 1.5,
      suncoinMultiplier: 1,
      npcAuctionMultiplier: 1,
      shatterDeltaPoints: 0,
      sterile: false,
    },
    ghost: {
      label: 'Ghost',
      latin: 'var. albina',
      appraisalMultiplier: 3,
      suncoinMultiplier: 1,
      npcAuctionMultiplier: 1,
      shatterDeltaPoints: 10,
      sterile: true,
    },
  },
  mysteryBulb: {
    dailyCap: 1,
    silver: { half_moon: 1, ghost: 0 },
    gold: { half_moon: 1, ghost: 0 },
    storm: { half_moon: 0.8, ghost: 0.2 },
  },
} as const);

export const WEIGHT_TIERS = freeze([
  { lowerKg: 1, upperKg: 3, probability: .75 },
  { lowerKg: 3, upperKg: 10, probability: .2 },
  { lowerKg: 10, upperKg: 50, probability: .04 },
  { lowerKg: 50, upperKg: 250, probability: .009 },
  { lowerKg: 250, upperKg: 1000, probability: .00099 },
  { lowerKg: 1000, upperKg: 4500, probability: .00001 },
] as const);

export const RAID = freeze({
  beaconStacks: 3, immuneUntilFirstVoluntaryHold: true, quietHours: { maxHours: 8.5, editCooldownDays: 7, start: '23:00', end: '07:30' },
  autoTrap: { real: 3, decoy: 1, trap: 2, hitsPerWindow: 1 },
  shield: { hoursPerCharge: 8, maxCharges: 2, activationCooldownHours: 4 },
  lockedMinutes: 10, playWindowMinutes: 10, miniGameSeconds: 20, maxFreezeSeconds: 620,
  vines: { real: 4, decoy: 1, trap: 1, tellProbability: .7 }, maxCuts: 3, cutPercents: [30, 60, 100],
  reservePercent: 25, replaySeconds: 6, sos: { minutes: 15, perRaid: 1, perDay: 2, guardHours: 24, maxGuards: 3, holdMs: 2_000 },
  lantern: { maxBeds: 1, beaconStacks: 2, totalReservePercent: 35 },
  exGuildHours: 72, pairCooldownHours: 24,
  revenge: { receiptsPerRaid: 1, validHours: 24, nextBeaconMaxDays: 7, recursive: false },
  allowancePerDay: 1000, pact: { maxActive: 1, days: 7, bonusPercent: 5, bonusPerDay: 100, cooldownDays: 7, oathbreakerDays: 7 },
  successfulRaidsPerFruit: 1, defenderHits: 2, defenderWindowHours: 8, postRaidShieldHours: 6, rewardedRaidsPerDay: 5, hazardBonusPercent: 15,
  npcPoolPerDay: 500, trophyStaking: { medianMatchUnderSeconds: 30, regionalSignOffRequired: true },
} as const);

export const AUCTION = freeze({
  minHours: 24, maxHours: 48, sellerPercent: 90, listingFeePercent: 2, minListingFee: 1, treasuryFeePercent: 50,
  treasurySupplyCapPercent: 5, closeMinutesBeforeReset: 4330, settleHoursBeforeReset: 24,
  minAgeDays: 7, minActiveDays: 5, minHarvests: 50, minContracts: 10,
  listingsPerWeek: 3, winsPerWeek: 5, minIncrementPercent: 5, antiSnipeMinutes: 2, maxExtensionMinutes: 10,
  row: { minPlayers: 5, maxPlayers: 8, guestSeats: 2, starterMaxSeats: 6 },
  guild: { minPlayers: 20, maxPlayers: 30 },
} as const);

export const DAILY_STORM = freeze({
  rows: 3, columns: 4, tray: { flora: 8, titan: 1, copper_reed: 2, mist_fern: 2, canopy: 2 },
  rankedAttemptsPerUtcDay: 1, archivedDayOffset: -1, weightGrams: 1000, floraBaseValue: 120, titanMultiplier: 5,
  totalSeconds: 90, placementSeconds: 30, stormCount: 5, stormSeconds: 12, decisionSeconds: 8, resolveSeconds: 4,
  medals: { bronze: 40, silver: 65, gold: 85, storm: 100 }, percentileMinEntrants: 200,
  emojiPrecedence: ['💥', '🟪', '🟨', '🟩'],
} as const);

export const BELL_JAR = freeze({
  free: { slots: 1, expiryHours: 10 }, pass: { slots: 2, expiryHours: 14 },
  pricePercent: 125, voucherPricePercent: 100, eligibleRarities: ['mythic', 'prismatic'],
  shopMinutes: 5, graceSeconds: 5, overflow: 'replace_oldest', preserveOnLapse: true, expiresOnRollover: true,
  idempotencyFields: ['account_id', 'shop_epoch_id', 'slot_id'],
} as const);

const purchased = <const T extends number>(amount: T) => ({ amount, ledger: 'purchased', expires: false } as const);
const dewPack = <const P extends number, const T extends number>(priceCents: P, amount: T) => ({
  priceCents, cap: 'repeatable', entitlements: { dewdrops: purchased(amount) }, rollover: 'permanent',
} as const);
const prestige = <const P extends number, const C extends number, const K extends string>(priceCents: P, itemCount: C, kind: K) => ({
  priceCents, cap: 'once_per_item', entitlements: { kind, itemCount }, rollover: 'permanent', restore: true, contextualOverlap: false,
} as const);
const totem = <const P extends number, const T extends number, const W extends string, const C extends string>(
  priceCents: P, amount: T, weather: W, cosmetic: C,
) => ({
  priceCents, cap: 'repeatable', preChargeSlotReservation: true,
  entitlements: { weather, cosmetic, durationMinutes: 10, craftingReward: 'shared_bounded_cosmetic' },
  fulfillmentFailure: { dewdrops: purchased(amount) }, rollover: 'active_storm_finishes',
} as const);
const epicSelector = { count: 1, launchChoices: 12, duplicateDust: 100, purchasedEntitlement: true } as const;

export const SKU_REGISTRY = freeze({
  bs_dew_099: dewPack(99, 100), bs_dew_499: dewPack(499, 520), bs_dew_999: dewPack(999, 1100),
  bs_dew_1999: dewPack(1999, 2300), bs_dew_4999: dewPack(4999, 6000),
  bs_dew_9999: dewPack(9999, 12500), bs_dew_19999: dewPack(19999, 26000),
  bs_totem_1999: totem(1999, 2300, 'blood_moon', 'plaque'),
  bs_totem_4999: totem(4999, 6000, 'aurora', 'animated_emblem'),
  bs_totem_9999: {
    ...totem(9999, 12500, 'prismatic', 'permanent_monument'),
    monument: { initialTier: 1, maxTier: 10, engraveSponsor: true, permanent: true, discloseAtCapBeforePurchase: true, atCap: 'dated_honor_roll_sponsorship_only' },
  },
  bs_arch_9999: prestige(9999, 12, 'conservatory'), bs_gal_4999: prestige(4999, 24, 'gallery'),
  bs_petevo_4999: prestige(4999, 32, 'pet_evolution'), bs_wx_9999: prestige(9999, 12, 'weather_presentation'),
  bs_set_4999: prestige(4999, 12, 'collector_set'),
  bs_starter_099: {
    priceCents: 99, cap: 'once_per_account', excludes: 'bs_starter_299',
    trigger: { event: 'first_voluntary_post_ftue_harvest', minutes: [5, 6] },
    entitlements: { epicSelector, dewdrops: purchased(100), rareSeeds: { count: 2, purchasedEntitlement: true } },
    rollover: 'unredeemed_seeds_and_tokens_preserved',
  },
  bs_starter_299: {
    priceCents: 299, cap: 'once_per_account', excludes: 'bs_starter_099', trigger: 'exclusive_ab_offer',
    entitlements: { epicSelector, dewdrops: purchased(300), hatchTickets: 2, cosmetic: 'starter_plaque' },
    rollover: 'unredeemed_tokens_preserved',
  },
  bs_hatch_499: {
    priceCents: 499, cap: 'once_per_account', trigger: { event: 'hatchery_visit', days: [0, 1] },
    entitlements: { dewdrops: purchased(500), hatchTickets: { count: 5, expires: false, pityEligible: true }, cosmetic: 'permanent_incubator_skin' },
    rollover: 'permanent', restore: true,
  },
  bs_gh_pass_999: {
    priceCents: 999, cap: 'auto_renew', renewalDays: 30, trigger: 'day_1_contract_set', restore: 'store_subscription',
    entitlements: {
      exhibitionRows: { count: 2, displayOnly: true, returnToVaultOnLapse: true }, bellJar: { extraSlots: 1, expiryHours: 14 },
      dewdrops: { amountPerDay: 60, ledger: 'promo', claimHours: 24, bankable: false },
      appraisalAnimationSpeed: 2, cosmeticFilters: true,
    },
  },
  bs_season_1499: {
    priceCents: 1499, cap: 'once_per_season', trigger: { freeTier: 5 }, showEndDateBeforePurchase: true,
    entitlements: { trackTiers: 50, dewdrops: { amount: 600, ledger: 'promo' }, hatchTickets: 10, cosmetics: ['exclusive_architecture_set', 'seasonal_skins'] },
    rollover: { unclaimedEarned: 'mailbox', mailboxDays: 90 },
  },
  bs_petset_1999: {
    priceCents: 1999, cap: 'once_per_account', trigger: { ownedPerArchetype: 1, archetypes: 4 },
    entitlements: { dewdrops: purchased(2300), hatchTickets: 10, cosmetic: 'permanent_animated_display_plinth' },
    rollover: 'permanent', restore: true,
  },
  bs_gallery_4999: {
    priceCents: 4999, cap: 'once_per_theme', trigger: { firstDomeShelfTrophies: 6 },
    entitlements: { dewdrops: purchased(6000), exclusiveThemedGalleries: 1, animatedTrophyTreatment: true },
    rollover: 'permanent', restore: true,
  },
} as const);
export type SkuId = keyof typeof SKU_REGISTRY;

export const OFFER_GOVERNANCE = freeze({
  unsolicitedPerDay: 2, cooldownMinutes: 15, declinedSuppressionHours: 48, interruptHarvest: false, fakeTimers: false,
  rewardedAds: { perDay: 6, interstitials: false, harvest: 2, incubator: 2, incubatorMinutes: 15,
    contractFragment: 1, postRaidShield: 1, shieldHours: 2, restockPeek: 1, shatterSeed: 1 },
} as const);

export const ECONOMY = freeze({
  version: 'econ_v4.0', titanCost: 500, freeSeedDisplacementCap: .1, duplicateProcCap: .05, duplicateProcBaseMultiplier: 1,
  zeroStackBaseMultiplier: 1,
  seedClasses: {
    common: { cost: 50, baseValue: 25, growthMinutes: 15, dailyHarvests: 24, dailySpend: 1200, averagePayout: 125 },
    rare: { cost: 150, baseValue: 60, growthMinutes: 30, dailyHarvests: 8, dailySpend: 1200, averagePayout: 325 },
    epic: { cost: 400, baseValue: 120, growthMinutes: 45, dailyHarvests: 2, dailySpend: 800, averagePayout: 650 },
    mythic: { cost: 1000, baseValue: 250, growthMinutes: 60, dailyHarvests: .1, dailySpend: 100, averagePayout: 1000 },
    support: { cost: 100, baseValue: 0, growthMinutes: 0, dailyHarvests: 2, dailySpend: 200, averagePayout: 0 },
  },
  faucets: { harvests: 7000, contracts: 1750, objectives: 500, npcRaidPool: 500, rewardedAds: 250 },
  sinks: { seeds: 3500, careAndFertilizer: 1500, seasonalUpgrades: 2500, preservationAndGrafting: 1200, cosmetics: 800 },
  sinkRatioRange: [.85, .98], topOnePercentWealthAlert: .4,
} as const);

function petIds<const R extends 'c' | 'r' | 'e' | 'm'>(rarity: R, count: number) {
  return Array.from({ length: count }, (_, index) => `pet_${rarity}_${String(index + 1).padStart(2, '0')}` as const);
}

export const PET_ROSTER = freeze({ common: petIds('c', 12), rare: petIds('r', 12), epic: petIds('e', 12), mythic: petIds('m', 32) } as const);
const ordinaryPets = [...PET_ROSTER.common, ...PET_ROSTER.rare, ...PET_ROSTER.epic];
export const ACTIVE_ROSTERS = freeze({
  launch: [...ordinaryPets, ...PET_ROSTER.mythic.slice(0, 16)],
  year1: [...ordinaryPets, ...PET_ROSTER.mythic],
} as const);
export const GACHA = freeze({
  dewdropsPerPull: 100, odds: { common: .55, rare: .32, epic: .12, mythic: .01 },
  pity: { baseThrough: 60, increasePerPull: .02, guaranteeAt: 80, expectedPulls: 49.711 },
  mythicsAddedPerSeason: 4, targetDelivery: 1, fusionCopies: [1, 2, 4, 8, 16],
  dust: { common: 5, rare: 15, epic: 40 }, essence: { overflow: 100, targetCraft: 400 },
  retarget: 'lowest_incomplete_pet_id', lockWhenComplete: true,
  fundingOrder: ['ticket', 'promo', 'purchased'], refund: 'original_funding',
} as const);

export const UA = freeze({
  seedBudgetCents: 20000, variableCostCentsPerInstall: 4, netReceiptRate: .85, refundRate: .02,
  settlement: { appleDaysAfterFiscalMonthApprox: 45, googleFollowingMonthDayApprox: 15 },
  days: [1, 3, 7],
  // Tuples are conversion, gross ARPPU dollars, net ad ARPU dollars, and published net ROAS.
  scenarios: {
    downside: { cpiCents: 250, installs: 80, projections: [[.015, 4.5, .010, .010], [.025, 10, .030, .079], [.035, 18, .050, .214]] },
    base: { cpiCents: 150, installs: 133, projections: [[.025, 6, .015, .067], [.04, 14.5, .040, .322], [.055, 24, .070, .753]] },
    scaleGate: { cpiCents: 100, installs: 200, projections: [[.03, 7.5, .020, .167], [.045, 16, .050, .610], [.06, 24.5, .080, 1.265]] },
  },
  gate: { ordinaryRoas: 1.2, topPayerExcludedRoas: 1, minCohorts: 2, minInstalls: 300, day1Retention: .45, day7Retention: .2, day7Conversion: .06 },
} as const);

export const LEGACY = freeze({ balanceCap: 100, seasonCap: 1000, coefficient: 50, balanceDivisor: 2000 } as const);
