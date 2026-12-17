import { expect, it } from 'vitest';
import { applyStrike, harvestPlant, planStrike, rollWeight, SplitMix64 } from '../src/index.js';
import { auctionProfile, raidProfile } from '../sim/reducer-audit.js';

it.each(['harvest', 'shatter', 'preserve', 'graft'] as const)(
  '§4.2 reconciles randomized %s with normal and Lantern raids', terminal => {
    const random = new SplitMix64(74693n).nextDouble;
    for (let i = 0; i < 180; i++) {
      for (const profile of ['pair', 'ring', 'revenge', 'lantern'] as const) {
        const result = raidProfile(random, profile, terminal);
        expect(result.minted).toBe(result.allowed);
      }
    }
  }, 20_000);

it.each(['wash', 'listing', 'npc', 'dispute', 'seeds'] as const)(
  '§4.3/§5.3 reconciles randomized %s transitions', profile => {
    const random = new SplitMix64(16507n).nextDouble;
    for (let i = 0; i < 200; i++) {
      const result = auctionProfile(random, profile);
      expect(result.minted).toBe(result.allowed);
    }
  }, 20_000);

it('§4.3 accounts for the NPC raid pool without exceeding 500 per account per day', () => {
  const random = new SplitMix64(609n).nextDouble;
  for (let i = 0; i < 80; i++) {
    const result = raidProfile(random, 'npc', 'harvest');
    expect(result.minted).toBeLessThanOrEqual(500);
  }
});


it('§3.4 chemistry harvest and shatter postings match independent terminal gross', () => {
  const random = new SplitMix64(8034n).nextDouble;
  for (let i = 0; i < 500; i++) {
    const baseValue = 1 + Math.floor(random() * 400);
    const weightGrams = rollWeight(random);
    const plant = {
      id: 'flora', rarity: 'common', baseValue, weightGrams, strikes: ['frost', 'rain'],
      checksUsed: 2, goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0,
    } as const;
    const weightFactor = 1 + .1 * Math.log2(weightGrams / 1000);
    const factor = baseValue * Math.min(100, 6 * weightFactor);
    const harvestGross = Math.floor(factor + factor * 1e-12);
    const plan = planStrike(plant, 'aurora', 0)!;
    const harvest = harvestPlant(plant, { nowMs: 0, account: 'defender' });
    const shatter = applyStrike(plant, plan, { failed: true, nowMs: 0, account: 'defender' });
    for (const [result, gross] of [[harvest, harvestGross], [shatter, Math.floor(harvestGross / 4)]] as const) {
      expect(result.grossSuncoins).toBe(gross);
      expect(result.defenderSuncoins).toBe(gross);
      expect(result.postings).toEqual(gross ? [
        { currency: 'suncoins', account: 'system', delta: -gross },
        { currency: 'suncoins', account: 'defender', delta: gross },
      ] : []);
    }
  }
});