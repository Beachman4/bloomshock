import { AUCTION, listAuction, type AuctionState } from '@bloomshock/engine';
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

export function decodePublicAuction(value: unknown) {
  const data = object(value);
  const trophy = object(data.trophy);
  return { ...decodeAuction(data), sellerHandle: data.sellerHandle === null ? null : text(data.sellerHandle),
    trophy: { speciesId: text(trophy.speciesId), appraisal: integer(trophy.appraisal), frame: trophy.frame === null ? null : text(trophy.frame) } };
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
