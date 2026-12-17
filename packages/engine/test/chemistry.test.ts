import { expect, it } from 'vitest';
import { applyStrike, harvestPlant, matchReaction, planStrike, plantAppraisal, plantBeaconCloaked, resolveSingleStrike } from '../src/index.js';
import type { Board, Plant, ReactionId, StrikeWeather } from '../src/index.js';

const sprout = (strikes: readonly StrikeWeather[] = []): Plant => ({
  id: 'sprout', rarity: 'rare', baseValue: 60, weightGrams: 1000, strikes, checksUsed: strikes.length,
  goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0,
});

const pairs: readonly [StrikeWeather, StrikeWeather, ReactionId, 'good' | 'bad'][] = [
  ['rain', 'lightning', 'conducted', 'good'], ['rain', 'frost', 'glasswort', 'good'],
  ['lightning', 'blood_moon', 'overload', 'good'], ['blood_moon', 'aurora', 'eclipse', 'good'],
  ['frost', 'blood_moon', 'black_ice', 'good'], ['frost', 'lightning', 'fracture', 'bad'],
  ['lightning', 'rain', 'short_circuit', 'bad'],
];

it.each(pairs)('matches %s then %s and inverts its strike-local class', (first, second, id, classification) => {
  const plant = sprout([first]);
  expect(planStrike(plant, second, 0)).toMatchObject({ reaction: { id, class: classification },
    shatterProbability: classification === 'bad' ? .15 : 0 });
  const inverted = planStrike(plant, second, 0, id)!;
  expect(inverted.shatterProbability).toBe(classification === 'good' ? .15 : 0);
  const applied = applyStrike(plant, inverted, { failed: false, nowMs: 100, random: () => .99 }).plant;
  if (id === 'glasswort') expect(applied.glassShell).toBe(true);
  if (id === 'eclipse') expect(applied.eclipseFrame).toBe(true);
  if (id === 'black_ice') expect(applied.beaconCloakedUntilMs).toBe(3_600_100);
  if (id === 'overload') expect(applied.weightGrams).toBe(246_008);
  if (id === 'fracture') expect(applied.fracturePending).toBe(true);
  expect(applied.goodReactions).toBe(Number(classification === 'bad'));
  expect(matchReaction(first, second, 3, classification === 'bad' ? id : undefined)).toEqual({ id: null, class: 'neutral' });
});

it('applies the FTUE chain, including one arc and the exact scripted trophy value', () => {
  let board: Board = { rows: 2, columns: 2, pieces: [
    { kind: 'flora', cells: [0], plant: { ...sprout(), baseValue: 400, weightGrams: 5000 } },
    { kind: 'flora', cells: [1], plant: { ...sprout(['rain']), id: 'wet' } },
  ] };
  const weatherOrder = ['frost', 'rain', 'lightning', 'blood_moon', 'aurora'] as const;
  for (const weather of weatherOrder) {
    board = resolveSingleStrike(board, { weather, cell: 0, source: 'weather' },
      { nowMs: 0, decideShatter: () => false, weightRandom: () => () => 0 }).board;
  }
  const [starfruit, wet] = board.pieces;
  if (!starfruit || !('plant' in starfruit) || !wet || !('plant' in wet)) throw new Error('Missing tutorial plants');
  expect(starfruit.plant).toMatchObject({ checksUsed: 5, goodReactions: 3, overloadUsed: true, eclipseFrame: true });
  expect(starfruit.plant.strikes).toEqual(weatherOrder);
  expect(wet.plant.strikes).toEqual(['rain', 'lightning']);
  expect(plantAppraisal(starfruit.plant)).toBe(1_627_972);
});

it('consumes the shell check, rolls back an Eclipse, and accepts the same weather again', () => {
  const plant = { ...sprout(['rain', 'frost', 'blood_moon']), glassShell: true, goodReactions: 2, escrowClaim: 40 };
  const plan = planStrike(plant, 'aurora', 0)!;
  const failure = applyStrike(plant, plan, { failed: true, nowMs: 0 });
  expect(failure.outcome).toBe('intercepted');
  expect(failure.plant).toEqual({ ...plant, glassShell: false, checksUsed: 4 });
  expect(failure.escrowVoided).toBe(0);
  const again = applyStrike(failure.plant, planStrike(failure.plant, 'aurora', 0)!, { failed: false, nowMs: 0 });
  expect(again.plant).toMatchObject({ checksUsed: 5, eclipseFrame: true, goodReactions: 3 });
});

it('cannot intercept a failed strike with the Glass Shell that strike would grant', () => {
  const plant = sprout(['rain']);
  const result = applyStrike(plant, planStrike(plant, 'frost', 0, 'glasswort')!, { failed: true, nowMs: 0 });
  expect(result.outcome).toBe('shattered');
  expect(result.plant.glassShell).toBe(false);
});

it('caps the fourth otherwise-good reaction during Super-Eclipse and expires Black Ice at one hour', () => {
  let plant = sprout();
  for (const weather of ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'] as const) {
    const plan = planStrike(plant, weather, 100, 'fracture')!;
    plant = applyStrike(plant, plan, { failed: false, nowMs: 100, random: () => 0 }).plant;
  }
  expect(plant).toMatchObject({ checksUsed: 5, goodReactions: 3, fracturePending: true, overloadUsed: true });
  expect(plant.eclipseFrame).toBeUndefined();
  const frosted = sprout(['frost']);
  const blackIce = applyStrike(frosted, planStrike(frosted, 'blood_moon', 100)!, { failed: false, nowMs: 100 });
  expect(plantBeaconCloaked(blackIce.plant, 3_600_099)).toBe(true);
  expect(plantBeaconCloaked(blackIce.plant, 3_600_100)).toBe(false);
});

it('voids Lantern escrow on shatter and settles the original pre-strike quarter', () => {
  const plant = { ...sprout(['rain', 'frost']), releasedTransfers: 30, escrowClaim: 12 };
  const broken = applyStrike(plant, planStrike(plant, 'lightning', 0)!, { failed: true, nowMs: 0, account: 'defender' });
  expect(broken).toMatchObject({ outcome: 'shattered', grossSuncoins: 90, defenderSuncoins: 60, escrowVoided: 12 });
  expect(broken.postings.map(post => post.delta)).toEqual([-60, 60]);
  expect(() => harvestPlant(broken.plant, { nowMs: 0, account: 'defender' })).toThrow();
});

it('drops two bound Rare Seeds only on living Fracture harvests, capped at four per UTC day', () => {
  const plant = sprout(['frost']);
  const alive = applyStrike(plant, planStrike(plant, 'lightning', 0)!, { failed: false, nowMs: 0 }).plant;
  expect(() => harvestPlant(alive, { nowMs: 0, account: 'player' })).toThrow();
  const harvest = (candidate: Plant, seedsDropped: number, nowMs = 0) =>
    harvestPlant(candidate, { nowMs, account: 'player', fracture: { day: 0, seedsDropped } });
  expect(harvest(alive, 2)).toMatchObject({
    fracture: { day: 0, seedsDropped: 4 },
    seeds: [
      { rarity: 'rare', bound: true, no_fracture_drop: true },
      { rarity: 'rare', bound: true, no_fracture_drop: true },
    ],
  });
  expect(harvest(alive, 4).seeds).toEqual([]);
  expect(harvest(alive, 4, 86_400_000).seeds).toHaveLength(2);
  expect(harvest({ ...alive, noFractureDrop: true }, 0).seeds).toEqual([]);
});

it('makes an independent Overload draw only once', () => {
  const plant = sprout(['lightning']);
  const plan = planStrike(plant, 'blood_moon', 0)!;
  const draws = [.95, 0];
  const applied = applyStrike(plant, plan, { nowMs: 0, failed: false, random: () => draws.shift()! });
  expect(applied.plant).toMatchObject({ weightGrams: 10000, overloadUsed: true });
  expect(draws).toEqual([]);
  const used = { ...plant, overloadUsed: true };
  expect(applyStrike(used, plan, { nowMs: 0, failed: false }).plant.weightGrams).toBe(1000);
});
