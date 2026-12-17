import { expect, it } from 'vitest';
import {
  ECONOMY, FIRST_FRONT, OFFER_GOVERNANCE, RAID, STORM_RACK, SplitMix64, WEATHER,
  applyStrike, harvestPlant, isFlora, planStrike, rollWeightAtLeast, selectStormRack, spendableSuncoins, unleashJar,
} from '@bloomshock/engine';
import type { Board, Plant, RandomSource, Rarity, StrikeWeather, Weather } from '@bloomshock/engine';
import { ftue, provisional } from '../src/game-config.js';

const { dailyContracts, shop, rewardedAds } = provisional;
const ads = OFFER_GOVERNANCE.rewardedAds;
const trials = 10_000;
const dayMs = 86_400_000;

function plant(id: number, rarity: Rarity, random: RandomSource, sprint?: typeof FIRST_FRONT.seeds[number]): Plant {
  return {
    id: String(id), rarity, strikes: [], checksUsed: 0, goodReactions: 0, glassShell: false, overloadUsed: false,
    provenance: sprint?.provenance ?? 'ordinary', noFractureDrop: sprint?.no_fracture_drop ?? false,
    baseValue: sprint ? FIRST_FRONT.baseValue : ECONOMY.seedClasses[rarity === 'prismatic' ? 'mythic' : rarity].baseValue,
    weightGrams: rollWeightAtLeast(random, sprint?.weight_floor_grams ?? 0), releasedTransfers: 0,
  };
}

// Rank orders at a common reference weight. Branch on real shell interceptions and shatters.
// Actual trials below roll every plant, including Overload, through the unmodified jar reducer.
function expected(remaining: readonly StrikeWeather[], current: Plant): number {
  const [weather, ...rest] = remaining;
  if (!weather) return spendableSuncoins(current.baseValue, current.strikes.length, current.goodReactions, current.weightGrams);
  const plan = planStrike(current, weather, 0);
  if (!plan) return expected(rest, current);
  const p = plan.shatterProbability;
  const success = applyStrike(current, plan, { failed: false, nowMs: 0, fixedWeight: true });
  const value = expected(rest, success.plant);
  if (!p) return value;
  const fail = applyStrike(current, plan, { failed: true, nowMs: 0 });
  return (1 - p) * value + p * (fail.outcome === 'intercepted' ? expected(rest, fail.plant) : fail.defenderSuncoins);
}

const scores = new Map<string, number>();
function score(order: readonly StrikeWeather[]) {
  const key = order.join(',');
  if (!scores.has(key)) scores.set(key, expected(order, plant(0, 'common', () => 0)));
  return scores.get(key)!;
}

// Exhaust every distinct legal hand order, replacing the selected jar from the hidden deck.
// Two four-seed crops, replanted at the pace change. Four windward cells on the expanded board
// allow every bolt and Frost to hit, even without Conducted. Never look ahead at shatter RNG.
function bestOrder(deck: readonly StrikeWeather[], handSize: number, split = deck.length) {
  let best = -1;
  let result: StrikeWeather[] = [];
  function visit(order: StrikeWeather[], remaining: readonly StrikeWeather[]) {
    if (!remaining.length) {
      const value = score(order.slice(0, split)) + score(order.slice(split));
      if (value > best) { best = value; result = order; }
      return;
    }
    for (const weather of new Set(remaining.slice(0, handSize))) {
      const next = remaining.slice();
      next.splice(next.indexOf(weather), 1);
      visit([...order, weather], next);
    }
  }
  visit([], deck);
  return result;
}

const rackOrders = new Map<string, StrikeWeather[]>();
function missedStorms(random: RandomSource, day: number, window: number) {
  const missed = [];
  // Stress a full rack on every return. Clear epochs never become playable jars.
  while (missed.length < STORM_RACK.maxJars) {
    let draw = random();
    for (const [weather, odds] of Object.entries(WEATHER.odds)) {
      draw -= odds;
      if (draw >= 0) continue;
      if (weather !== 'clear') missed.push({ id: missed.length, storm: { weather: weather as Weather, wind: 'N' as const } });
      break;
    }
  }
  const { jars } = selectStormRack(missed, day * dayMs, window)!;
  const key = jars.sort().join(',');
  if (!rackOrders.has(key)) rackOrders.set(key, bestOrder(jars, jars.length));
  return rackOrders.get(key)!;
}

function play(plants: Plant[], jars: StrikeWeather[], random: RandomSource, day: number, dropped = 0) {
  let board: Board = { rows: 3, columns: 4, pieces: plants.map((plant, cell) => ({ kind: 'flora', cells: [cell], plant })) };
  let coins = 0, harvested = 0, adEligible = 0;
  let replacement: Rarity | undefined;
  const nowMs = day * dayMs;
  for (const weather of jars) {
    const result = unleashJar(board, { weather, wind: 'N' }, {
      provenance: plants[0]!.provenance!, nowMs, weightRandom: () => random,
      decideShatter: candidate => random() < candidate.plan.shatterProbability,
    });
    board = result.board;
    for (const event of result.events) if (event.kind === 'resolution' && event.result.outcome === 'shattered') {
      coins += event.result.defenderSuncoins;
      const { rarity } = event.candidate.plant;
      if (rarity !== 'mythic' && rarity !== 'prismatic') replacement ??= rarity;
    }
  }
  for (const piece of board.pieces) if (isFlora(piece) && !piece.plant.terminal) {
    const harvest = harvestPlant(piece.plant, { account: 'owner', nowMs, fracture: { day, seedsDropped: dropped } });
    coins += harvest.defenderSuncoins;
    dropped += harvest.seeds.length;
    harvested++;
    if (piece.plant.strikes.length < WEATHER.maxStrikes) adEligible++;
  }
  return { coins, harvested, adEligible, replacement, dropped };
}

function summary(values: number[]) {
  values.sort((a, b) => a - b);
  return { mean: values.reduce((sum, amount) => sum + amount, 0) / values.length, p99: values[Math.ceil(values.length * .99) - 1]! };
}

it('keeps optimized First Front and a week of full offline racks inside launch budgets', () => {
  const order = bestOrder(FIRST_FRONT.deck, FIRST_FRONT.handSize, FIRST_FRONT.fastJars);
  const front: number[] = [], gross0: number[] = [], net0: number[] = [], gross7: number[] = [], net7: number[] = [];
  const random = new SplitMix64(9904501n).nextDouble;
  for (let i = 0; i < trials; i++) {
    const seeds = FIRST_FRONT.seeds.map((seed, id) => plant(id, seed.rarity, random, seed));
    const first = play(seeds.slice(0, 4), order.slice(0, FIRST_FRONT.fastJars), random, 0);
    const second = play(seeds.slice(4), order.slice(FIRST_FRONT.fastJars), random, 0);
    if (first.dropped + second.dropped) throw new Error('Sprint Seed minted a fracture drop');
    front.push(first.coins + second.coins);
    // Bank the initial rain-struck Common to free the fourth bed. Welcome Mythic and sprout cost zero.
    let gross = ftue.harvestSuncoins + ftue.raidSuncoins + first.coins + second.coins +
      spendableSuncoins(ECONOMY.seedClasses.common.baseValue, 1, 0, rollWeightAtLeast(random, 0));
    let spend = 0;
    const free: Rarity[] = ['mythic', 'common'];
    for (let day = 0; day <= 7; day++) {
      let drops = 0, ordinaryHarvests = Number(day === 0), replacement = false;
      gross += RAID.npcPoolPerDay;
      for (let window = 0; window < STORM_RACK.racksPerUtcDay; window++) {
        // One Spotlight per return plus the 1/day peek. Buy a premium slot when affordable.
        const plants: Plant[] = [];
        for (let slot = 0; slot < 4; slot++) {
          let rarity = free.shift();
          if (!rarity) {
            const draw = slot === 2 || (slot === 3 && window < ads.restockPeek) ? random() : 1;
            rarity = draw < shop.bonusPrismaticProbability ? 'prismatic' :
              draw < shop.bonusPrismaticProbability + shop.bonusMythicProbability ? 'mythic' : 'common';
            if (gross - spend < ECONOMY.seedClasses.mythic.cost) rarity = 'common';
            spend += ECONOMY.seedClasses[rarity === 'prismatic' ? 'mythic' : rarity].cost;
          }
          // The only Rare supply in this workload is bound, non-recursive fracture drops.
          plants.push({ ...plant(slot, rarity, random), noFractureDrop: rarity === 'rare' });
        }
        const rack = play(plants, missedStorms(random, day, window), random, day, drops);
        gross += rack.coins;
        ordinaryHarvests += rack.adEligible;
        for (; drops < rack.dropped; drops++) free.push('rare');
        if (!replacement && rack.replacement && ads.shatterSeed) {
          free.push(rack.replacement);
          replacement = true;
        }
        const prior = day === 0 && window === 0 ? 1 + first.harvested + second.harvested : 0;
        if (window < dailyContracts.windowsPerDay && prior + rack.harvested >= dailyContracts.harvests) {
          gross += Math.floor(dailyContracts.dailySuncoins / dailyContracts.windowsPerDay);
        }
      }
      const slots = ads.perDay - ads.restockPeek - Number(replacement);
      gross += Math.min(ordinaryHarvests, ads.harvest, slots) * rewardedAds.harvestSuncoins;
      if (day === 0) { gross0.push(gross); net0.push(gross - spend); }
    }
    gross7.push(gross);
    net7.push(gross - spend);
  }
  const stats = { front: summary(front), gross0: summary(gross0), net0: summary(net0), gross7: summary(gross7), net7: summary(net7) };
  console.info({ trials, order, ...stats });
  expect(stats.front.mean).toBeLessThanOrEqual(3_200);
  expect(stats.front.p99).toBeLessThanOrEqual(7_000);
  // Freeze the existing faucet and seed budgets. Do not raise ceilings automatically when tuning rewards.
  const daily = Object.values(ECONOMY.faucets).reduce((sum, amount) => sum + amount, 0);
  const opening = 3_200 + ftue.harvestSuncoins + ftue.raidSuncoins;
  expect([opening, daily, ECONOMY.sinks.seeds]).toEqual([3_800, 10_000, 3_500]);
  expect(stats.gross0.mean).toBeLessThanOrEqual(13_800);
  expect(stats.net0.mean).toBeLessThanOrEqual(10_300);
  // D0 through D7 inclusive, with actual seed purchases as the only sink.
  expect(stats.gross7.mean).toBeLessThanOrEqual(83_800);
  expect(stats.net7.mean).toBeLessThanOrEqual(55_800);
  // Allow the 7,000 First Front tail at D0 and one additional day's variance across the week.
  expect(stats.gross0.p99).toBeLessThanOrEqual(17_600);
  expect(stats.net0.p99).toBeLessThanOrEqual(14_100);
  expect(stats.gross7.p99).toBeLessThanOrEqual(97_600);
  expect(stats.net7.p99).toBeLessThanOrEqual(66_100);
}, 120_000);
