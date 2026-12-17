import { ECONOMY, OFFER_GOVERNANCE, RAID } from '@bloomshock/engine';

const adRules = OFFER_GOVERNANCE.rewardedAds;

// Provisional interpretations in SERVER_CONTRACT.md.
export const provisional = {
  shop: {
    slots: ['common', 'common', 'rare', 'epic_or_titan', 'support', 'bonus'],
    bonusMythicProbability: 0.02,
    bonusPrismaticProbability: 0.005,
    titanProbability: 0.5,
    speciesPerRarity: 12,
  },
  preserveFee: 600,
  graftFee: 600,
  garden: {
    dayZeroBeds: 6,
    expansion: [{ day: 2, beds: 9 }, { day: 4, beds: 12 }, { day: 8, beds: 16 }],
    unlockDay: { titan: 1, fertilizer: 2, bottle: 2, graft: 4, lantern: 8 },
  },
  championship: { unlockDay: 4, dailyScores: 5 },
  guildCup: { attemptsPerUtcDay: 3, milestones: [25, 50, 100] },
  dailyRaidCharges: RAID.rewardedRaidsPerDay,
  dailyContracts: { windowsPerDay: 3, windowMs: 8 * 3_600_000, harvests: 4, dailySuncoins: 1_750 },
  replayExport: {
    sweepIntervalMs: 5_000, leaseMs: 120_000, renderTimeoutMs: 90_000,
    maxAttempts: 3, probeTimeoutMs: 2_000, probeCacheMs: 30_000,
  },
  rewardedAds: {
    harvestStartWindowMs: 24 * 60 * 60 * 1_000,
    harvestSuncoins: Math.floor(ECONOMY.faucets.rewardedAds / adRules.harvest),
    incubatorMs: adRules.incubatorMinutes * 60_000,
    incubatorFallback: 'speed_grow_fertilizer',
    contractFragment: 'contract_cosmetic_fragment',
    shieldWindowMs: RAID.postRaidShieldHours * 3_600_000,
    shieldExtensionMs: adRules.shieldHours * 3_600_000,
    startedExpiryMs: 15 * 60_000,
    completedExpiryMs: 24 * 3_600_000,
    reconcileAfterMs: 60_000,
    sweepIntervalMs: 15_000,
  },
  sosVerification: { startsPerMinute: 10, holdExpiryMs: 60_000 },
  guildStormReservationMs: 10 * 60_000,
  npcBidBands: [
    { appraisalThrough: 5_000, min: 25, max: 200 },
    { appraisalThrough: 50_000, min: 100, max: 600 },
    { appraisalThrough: Number.MAX_SAFE_INTEGER, min: 300, max: 1_500 },
  ],
} as const;

// Fixed tutorial entitlements from GDD §2.
export const ftue = {
  appraisal: 1_627_972,
  harvestSuncoins: 500,
  raidSuncoins: 100,
  acceleratedGrowthMs: 180_000,
} as const;
