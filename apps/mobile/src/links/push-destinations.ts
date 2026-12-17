import type { BellJarReservation, ShopEpoch } from '../game/model';
import type { PushDestination } from './push';

type ShopDestination = Extract<PushDestination, { kind: 'shop' | 'bell_jar' }>;
const destinations = new Map<string, ShopDestination>();
export function rememberPushShop(token: string, destination: ShopDestination) {
  if (destinations.size >= 4) destinations.delete(destinations.keys().next().value!);
  destinations.set(token, destination);
  return token;
}

export const verifiedPushShop = (token: unknown) => typeof token === 'string' ? destinations.get(token) : undefined;
export const forgetPushShop = (token: string) => destinations.delete(token);

export function pushShopQuote(destination: ShopDestination, stock: ShopEpoch | null,
  reservations: readonly BellJarReservation[] | null, now: number) {
  const reservation = reservations?.find(item => item.shopEpochId === destination.epochId && item.speciesId === destination.seedId &&
    item.expiresAtMs > now && (destination.kind !== 'bell_jar' || !destination.reservationId || destination.reservationId === item.reservationId));
  if (reservation) return { kind: 'reservation' as const, reservation };
  if (destination.kind !== 'shop' || stock?.shopEpochId !== destination.epochId || now >= stock.expiresAtMs) return;
  const slots = stock.slots.filter(item => item.speciesId === destination.seedId);
  if (slots.length === 1) return { kind: 'live' as const, stock, slot: slots[0]! };
}
