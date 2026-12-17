import { SKU_REGISTRY } from '@bloomshock/engine';
import { ApiProtocolError } from '../net/api';
import { boolean, integer, member, object, text } from '../net/decode-fields';
import { decodeSeasonOffer } from '../game/server-sync';

export const totemIds = ['bs_totem_1999', 'bs_totem_4999', 'bs_totem_9999'] as const;

export function decodeCommerceProfile(value: unknown) {
  const data = object(value);
  const contracts = data.dailyContracts === undefined ? undefined : object(data.dailyContracts);
  const balances = object(data.balances);
  const activity = data.activity === undefined ? undefined : object(data.activity);
  const contractsToday = contracts === undefined ? 0 : integer(contracts.completedToday);
  const season = decodeSeasonOffer(data);
  const lastSeasonPassId = data.seasonPassId == null ? null : text(data.seasonPassId);
  const serverOffer = season.offerEligibility?.seasonPass;
  const ownsCurrentPass = serverOffer === false && season.seasonEndMs !== null &&
    (season.freeTrackTier ?? 0) >= SKU_REGISTRY.bs_season_1499.trigger.freeTier;
  return {
    id: text(data.id), guildId: data.guildId === null ? null : text(data.guildId),
    greenhousePassUntilMs: data.greenhousePassUntilMs === null ? null : integer(data.greenhousePassUntilMs),
    seasonPassId: serverOffer == null || ownsCurrentPass ? lastSeasonPassId : null,
    ...season,
    seasonEndAtMs: season.seasonEndMs,
    seasonFreeTier: season.offerEligibility?.seasonPass === true ? season.freeTrackTier : null,
    contractSetComplete: contracts !== undefined && contractsToday >= integer(contracts.totalToday, 1),
    /** Opens the Greenhouse Pass. The lifetime count keeps it open after the daily reset. */
    contractComplete: contractsToday > 0 || (activity?.contracts !== undefined && integer(activity.contracts) > 0),
    promo: integer(balances.promoDewdrops), purchased: integer(balances.purchasedDewdrops),
  };
}

export function seasonPassOfferEligible(profile: ReturnType<typeof decodeCommerceProfile> | undefined, nowMs: number): boolean {
  return profile?.seasonEndMs != null && profile.seasonEndMs > nowMs &&
    profile.freeTrackTier != null && profile.freeTrackTier >= SKU_REGISTRY.bs_season_1499.trigger.freeTier &&
    profile.offerEligibility?.seasonPass === true;
}

export function decodeTotemReservation(value: unknown) {
  const data = object(value);
  const sku = member(data.sku, totemIds);
  return {
    sku, guildId: text(data.guildId), reservationId: text(data.reservationId), expiresAtMs: integer(data.expiresAtMs),
    sponsorshipOnly: boolean(data.sponsorshipOnly), status: member(data.status, ['reserved', 'active', 'fulfilled', 'expired', 'fallback'] as const),
    weather: member(data.weather, [SKU_REGISTRY[sku].entitlements.weather]),
  };
}

export function decodeTotemActivation(value: unknown) {
  const data = object(value);
  if (data.status === 'activated') return { status: 'activated' as const, reservation: decodeTotemReservation(data.reservation) };
  if (data.status === 'fallback') return { status: 'fallback' as const, purchased: integer(data.purchasedDewdrops) };
  throw new ApiProtocolError();
}
