import type { ShopSlot } from '../game/model';

export function stackSeeds(slots: readonly ShopSlot[], unavailable: (slot: ShopSlot) => boolean) {
  const groups = new Map<string, ShopSlot[]>();
  for (const slot of slots) {
    if (unavailable(slot)) continue;
    const key = JSON.stringify([slot.speciesId, slot.kind, slot.rarity, slot.price, slot.growthOverrideMs, slot.noFractureDrop]);
    const group = groups.get(key);
    if (group) group.push(slot);
    else groups.set(key, [slot]);
  }
  return Array.from(groups, ([key, members]) => ({ key, slot: members[0]!, count: members.length }));
}
