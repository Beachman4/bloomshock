import { BELL_JAR, ECONOMY } from '@bloomshock/engine';
import type { ShopEpoch, ShopSlot } from '../game/model';
import { slotKey } from '../game/shop';

export const suncoin = '☀\uFE0E';

export function exchangePhase(stock: ShopEpoch, nowMs: number) {
  if (nowMs < stock.startsAtMs) return 'upcoming';
  if (nowMs < stock.expiresAtMs) return 'current';
  return nowMs <= stock.expiresAtMs + BELL_JAR.graceSeconds * 1_000 ? 'grace' : 'expired';
}

export function exchangeKey(accountId: string, epoch: number, slot: number) {
  return `seed:${accountId}:${slotKey(epoch, slot)}`;
}

export function growthMinutes({ kind, rarity }: ShopSlot) {
  const type = kind === 'titan' ? 'epic' : kind !== 'flora' ? 'support' : rarity === 'prismatic' ? 'mythic' : rarity;
  return ECONOMY.seedClasses[type].growthMinutes;
}

export function matchesLiveQuote(stock: ShopEpoch | null, epoch: number, slot: ShopSlot, now: number): boolean {
  if (!stock || stock.shopEpochId !== epoch || !['current', 'grace'].includes(exchangePhase(stock, now))) return false;
  return stock.slots.some(item => item.slot === slot.slot && item.speciesId === slot.speciesId &&
    item.rarity === slot.rarity && item.kind === slot.kind && item.price === slot.price);
}
