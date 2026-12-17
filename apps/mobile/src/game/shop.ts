import { BELL_JAR, bellJarPrice, ECONOMY, EngineError, offlineStream, raidBeacon } from '@bloomshock/engine';
import type { BellJarReservation, GardenDeps, LocalGarden, ShopEpoch, ShopSlot } from './model';
import { HOUR_MS, MINUTE_MS } from './weather';

const epochMs = BELL_JAR.shopMinutes * MINUTE_MS;
const support = ['copper_reed', 'mist_fern', 'canopy'] as const;
// Provisional server stock composition (S-01) for the separate demo economy.
const commonSlots = ['common', 'common', 'rare', 'epic', 'support', 'bonus'] as const;

export function localShop(userId: string, nowMs: number): ShopEpoch {
  const shopEpochId = Math.floor(nowMs / epochMs);
  const random = offlineStream(shopEpochId, userId, 0, 'demo-shop').nextDouble;
  const draw = random();
  const bonus = draw < 0.005 ? 'prismatic' : draw < 0.025 ? 'mythic' : 'common';
  const slots = commonSlots.map((entry, slot): ShopSlot => {
    const rarity = entry === 'bonus' ? bonus : entry === 'support' ? 'common' : entry;
    const kind = entry === 'support' ? support[Math.floor(random() * support.length)] ?? 'canopy'
      : entry === 'epic' && random() < 0.5 ? 'titan' : 'flora';
    const price = kind === 'titan' ? ECONOMY.titanCost : kind === 'flora'
      ? ECONOMY.seedClasses[rarity === 'prismatic' ? 'mythic' : rarity].cost : ECONOMY.seedClasses.support.cost;
    const speciesId = kind === 'flora' ? `sp_${rarity}_01` : kind;
    return { slot, speciesId, rarity, kind, price };
  });
  return { shopEpochId, startsAtMs: shopEpochId * epochMs, expiresAtMs: (shopEpochId + 1) * epochMs, slots };
}

export const slotKey = (epochId: number, slot: number) => `${epochId}:${slot}`;

function isQuiet(garden: LocalGarden, nowMs: number): boolean {
  return raidBeacon(
    { balance: 0, charges: 0, shields: 0, voluntaryHold: false },
    { owner: garden.userId, bedId: '', stacks: 0, suncoins: 0, releasedTransfers: 0 },
    { quiet: garden.quietHours, offsetMinutes: garden.utcOffsetMinutes },
    nowMs,
  ).overnightWindow !== null;
}

export function advanceShop(garden: LocalGarden, nowMs: number, foregroundSinceMs: number | null): LocalGarden {
  if (garden.gardenStartedAtMs === undefined) return garden;
  let bellJar = garden.bellJar.filter(item => item.expiresAtMs > nowMs);
  const expiry = BELL_JAR.free.expiryHours * HOUR_MS;
  const first = Math.max(Math.floor(garden.updatedAtMs / epochMs) + 1, Math.ceil((nowMs - expiry) / epochMs));
  for (let id = first; id <= Math.floor(nowMs / epochMs); id++) {
    const openedAt = id * epochMs;
    if (foregroundSinceMs !== null && foregroundSinceMs <= openedAt && !isQuiet(garden, openedAt)) continue;
    const stock = localShop(garden.userId, openedAt);
    const bonus = stock.slots.find(slot => BELL_JAR.eligibleRarities.some(rarity => rarity === slot.rarity));
    if (!bonus || garden.purchasedSlots.includes(slotKey(id, bonus.slot)) || openedAt + expiry <= nowMs) continue;
    bellJar = [...bellJar, {
      ...bonus, shopEpochId: id, reservationId: slotKey(id, bonus.slot), expiresAtMs: openedAt + expiry,
      lockedBasePrice: bonus.price, price: bellJarPrice(bonus.price),
    }].slice(-BELL_JAR.free.slots);
  }
  const oldestRelevantEpoch = Math.floor((nowMs - expiry) / epochMs);
  return { ...garden, bellJar, purchasedSlots: garden.purchasedSlots.filter(key => Number(key.split(':')[0]) >= oldestRelevantEpoch) };
}

function purchase(garden: LocalGarden, deps: GardenDeps, epoch: number, slot: ShopSlot): LocalGarden {
  const key = slotKey(epoch, slot.slot);
  if (garden.purchasedSlots.includes(key)) return garden;
  if (garden.suncoins < slot.price) throw new EngineError('INSUFFICIENT_SUNCOINS', 'You need more Suncoins.');
  return {
    ...garden, suncoins: garden.suncoins - slot.price,
    seeds: [...garden.seeds, { id: deps.id(), kind: slot.kind, speciesId: slot.speciesId, rarity: slot.rarity }],
    purchasedSlots: [...garden.purchasedSlots, key],
    bellJar: garden.bellJar.filter(item => slotKey(item.shopEpochId, item.slot) !== key),
  };
}

export function buyLocalSeed(garden: LocalGarden, deps: GardenDeps, epochId: number, slotId: number): LocalGarden {
  if (!Number.isSafeInteger(epochId) || epochId < 0) throw new EngineError('INVALID_SHOP_EPOCH', 'That offer is gone. Check the new stock.');
  if (garden.purchasedSlots.includes(slotKey(epochId, slotId))) return garden;
  const now = Math.max(garden.updatedAtMs, deps.now());
  const stock = localShop(garden.userId, epochId * epochMs);
  const slot = stock.slots.find(entry => entry.slot === slotId);
  if (!slot || now < stock.startsAtMs || now > stock.expiresAtMs + BELL_JAR.graceSeconds * 1_000) {
    throw new EngineError('OFFER_EXPIRED', 'Too late. The shop has new stock.');
  }
  return purchase(garden, deps, epochId, slot);
}

export function buyLocalBellJar(garden: LocalGarden, deps: GardenDeps, id: string): LocalGarden {
  if (garden.purchasedSlots.includes(id)) return garden;
  const slot: BellJarReservation | undefined = garden.bellJar.find(entry => entry.reservationId === id);
  if (!slot || slot.expiresAtMs <= Math.max(garden.updatedAtMs, deps.now())) {
    throw new EngineError('RESERVATION_EXPIRED', 'That saved seed is gone.');
  }
  return purchase(garden, deps, slot.shopEpochId, slot);
}
