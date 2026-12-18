import { AUCTION, isGenePattern, isGeneVariant, listAuction, type AuctionState, type GenePattern, type GeneVariant } from '@bloomshock/engine';
import { array, boolean, integer, member, object, text } from '../net/decode-fields';
import { decodeCosmetics } from '../net/cosmetics';

export const hourMs = 3_600_000;
const dayMs = 24 * hourMs;

export function decodeSocialProfile(value: unknown) {
  const data = object(value);
  const activity = object(data.activity);
  const nullableText = (value: unknown) => value === null ? null : text(value);
  return {
    id: text(data.id), handle: nullableText(data.handle), inviteCode: text(data.inviteCode),
    ...decodeCosmetics(data),
    rowId: nullableText(data.rowId), guildId: nullableText(data.guildId), createdAtMs: integer(data.createdAtMs),
    privacyEnabled: boolean(data.privacyEnabled), guestAccess: boolean(data.referralUnlocksDailyStorm),
    greenhousePassUntilMs: data.greenhousePassUntilMs === null ? null : integer(data.greenhousePassUntilMs),
    activity: { activeDays: integer(activity.activeDays), harvests: integer(activity.harvests), contracts: integer(activity.contracts) },
  };
}

export function eligibility(profile: ReturnType<typeof decodeSocialProfile>, now: number) {
  return [
    { label: 'Days since you joined', current: Math.max(0, Math.floor((now - profile.createdAtMs) / dayMs)), target: AUCTION.minAgeDays },
    { label: 'Days played', current: profile.activity.activeDays, target: AUCTION.minActiveDays },
    { label: 'Harvests', current: profile.activity.harvests, target: AUCTION.minHarvests },
    { label: 'Contracts finished', current: profile.activity.contracts, target: AUCTION.minContracts },
  ];
}

export function listingFee(reserve: number): number {
  // Isolate the engine's pricing transition from the live account and listing gates.
  const seller = 'seller';
  const trophyId = 'trophy';
  const now = AUCTION.minAgeDays * dayMs;
  const durationMs = AUCTION.minHours * hourMs;
  const state: AuctionState = {
    season: 'preview', resetAt: now + durationMs + (AUCTION.closeMinutesBeforeReset + 1) * 60_000,
    seasonalSupply: Number.MAX_SAFE_INTEGER, treasury: 0,
    accounts: { [seller]: { balance: Number.MAX_SAFE_INTEGER, legacy: 0, createdAt: 0,
      activeDays: AUCTION.minActiveDays, harvests: AUCTION.minHarvests, contracts: AUCTION.minContracts } },
    trophies: { [trophyId]: { owner: seller, species: 'preview', appraisal: 1, provenance: 'earned' } },
    listings: {}, disputes: {},
  };
  const result = listAuction(state, { id: 'preview', seller, trophyId, now, durationMs, reserve });
  return state.accounts[seller]!.balance - result.state.accounts[seller]!.balance;
}

export function parseSuncoins(raw: string): number | undefined {
  if (!/^\d+$/.test(raw.trim())) return;
  const amount = Number(raw);
  return Number.isSafeInteger(amount) ? amount : undefined;
}

export function decodeAuction(value: unknown) {
  const data = object(value);
  return { id: text(data.id), trophyId: text(data.trophyId), reserve: integer(data.reserve), price: integer(data.price),
    endAt: integer(data.endAt), status: member(data.status, ['open', 'unsold', 'sold', 'disputed'] as const) };
}

export type AuctionGeneFilter = 'all' | GeneVariant;
export const auctionGeneFilters = [
  { key: 'all', label: 'All' }, { key: 'half_moon', label: 'Half-Moon' }, { key: 'ghost', label: 'Ghost' },
] as const satisfies readonly { key: AuctionGeneFilter; label: string }[];

export function auctionBrowsePath(filter: AuctionGeneFilter) {
  return filter === 'all' ? '/v1/auction' as const : `/v1/auction?gene=${filter}` as const;
}

/** Optional gene; unknown values are ignored so an older app keeps browsing. */
function geneOf(data: Record<string, unknown>): { gene: GeneVariant | null; genePattern: GenePattern | null } {
  const gene = isGeneVariant(data.gene) ? data.gene : null;
  return { gene, genePattern: gene === 'half_moon' && isGenePattern(data.genePattern) ? data.genePattern : null };
}

const optionalCount = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

export function decodeProvenance(value: unknown) {
  const data = object(value);
  return {
    ...geneOf(data),
    weightGrams: optionalCount(data.weightGrams), stormsSurvived: optionalCount(data.stormsSurvived),
    peakShatterPercent: optionalCount(data.peakShatterPercent),
    cultivatedBy: typeof data.cultivatedBy === 'string' && data.cultivatedBy ? data.cultivatedBy : null,
    recordedAtMs: optionalCount(data.recordedAtMs), serial: optionalCount(data.serial),
  };
}

export function decodePublicAuction(value: unknown) {
  const data = object(value);
  const trophy = object(data.trophy);
  return { ...decodeAuction(data), sellerHandle: data.sellerHandle === null ? null : text(data.sellerHandle),
    trophy: { speciesId: text(trophy.speciesId), appraisal: integer(trophy.appraisal), frame: trophy.frame === null ? null : text(trophy.frame),
      ...geneOf(trophy) },
    provenance: data.provenance == null ? null : decodeProvenance(data.provenance) };
}

export type RoofBreakerBucket = 'kg50' | 'kg250';
const roofBreaker = (value: unknown): RoofBreakerBucket | null => value === 'kg50' || value === 'kg250' ? value : null;
export const roofBreakerLabel = (bucket: RoofBreakerBucket) => bucket === 'kg250' ? 'ROOF-BREAKER · 250 kg' : 'ROOF-BREAKER · 50 kg';

export function decodeNeighbors(value: unknown) {
  const data = object(value);
  return {
    roofBreakerBucket: roofBreaker(data.roofBreakerBucket),
    neighbors: array(data.neighbors, item => {
      const row = object(item);
      return { handle: text(row.handle), group: member(row.group, ['row', 'guild'] as const), self: boolean(row.self),
        roofBreakerBucket: roofBreaker(row.roofBreakerBucket) };
    }),
  };
}

export function decodeAuctionBrowse(value: unknown) {
  return array(object(value).listings, decodePublicAuction);
}

export function decodeReferral(value: unknown) {
  const data = object(value);
  return { seasonId: data.seasonId === null ? null : text(data.seasonId), qualified: integer(data.qualified),
    milestones: array(data.milestones, entry => {
      const milestone = object(entry);
      return { count: integer(milestone.count, 1), earned: boolean(milestone.earned) };
    }),
    day0Earned: boolean(data.day0Earned), day3Qualified: boolean(data.day3Qualified) };
}

export type SocialProfile = ReturnType<typeof decodeSocialProfile>;
export type AuctionView = ReturnType<typeof decodePublicAuction>;
export const moderationHours = 24; // GDD §8.3 and the server's moderation service.
