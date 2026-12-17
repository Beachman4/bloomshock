import { strict as assert } from 'node:assert';
import { parseArgs } from 'node:util';
import {
  ECONOMY, SplitMix64, applyStrike, harvestPlant, legacyFromBalance, planStrike, rollWeight,
} from '../src/index.js';
import type { Plant, StrikeWeather } from '../src/index.js';
import { auctionProfile, raidProfile } from './reducer-audit.js';

const { values } = parseArgs({ options: {
  accounts: { type: 'string', default: '100000' },
  days: { type: 'string', default: '90' },
  seed: { type: 'string', default: '431270' },
} });
const accounts = Number(values.accounts);
const days = Number(values.days);
const seed = BigInt(values.seed!);
assert(Number.isSafeInteger(accounts) && accounts > 0, 'Accounts must be a positive integer');
assert(Number.isSafeInteger(days) && days > 0, 'Days must be a positive integer');

const started = performance.now();
let randomState = Math.floor(new SplitMix64(seed).nextDouble() * 2 ** 32) || 1;
function random() {
  randomState ^= randomState << 13;
  randomState ^= randomState >>> 17;
  randomState ^= randomState << 5;
  return (randomState >>> 0) / 2 ** 32;
}
const classes = Object.entries(ECONOMY.seedClasses);
const balances = new Float64Array(accounts);
const legacy = new Float64Array(accounts);
const engagement = new Float64Array(accounts);
const taste = new Float64Array(accounts);
const attendance = new Float64Array(accounts);
const ledger = { harvest: 0, contracts: 0, objectives: 0, npc: 0, ads: 0,
  seeds: 0, care: 0, upgrades: 0, preservation: 0, cosmetics: 0, wipe: 0, legacy: 0 };
for (let i = 0; i < accounts; i++) {
  const group = random();
  engagement[i] = group < .30 ? .45 : group < .85 ? 1 : 1.35;
  attendance[i] = group < .30 ? .65 : group < .85 ? .90 : .98;
  taste[i] = .65 + .7 * random();
}

console.log(`Bloomshock economy | ${accounts.toLocaleString('en-US')} accounts × ${days} days | seed ${seed}`);
console.log('Model: zero initial wallets. 30% casual (0.45× activity, 65% attendance), 55% mature (1×, 90%), 15% avid (1.35×, 98%).');
console.log('Active-day workload is uniform 0.6–1.4×. Per class, counts use stochastic rounding and payouts vary uniformly 0.6–1.4× around §7.3.');
console.log('Contracts and objectives scale with workload. NPC and ads scale up to their mature budgets. Harvest income arrives before spending.');
console.log('Seed demand follows class counts. Care and upgrades scale with workload. Preservation and cosmetics also use a permanent 0.65–1.35× account preference.');
console.log('Spending is clipped to wallet in seed, care, upgrade, preservation, cosmetic order. Bulk seed spend represents replacement purchases after harvest.');
console.log('Bulk model excludes marketplace redistribution, free seeds, duplicate procs and unfinished inventory. Real reducer profiles run separately.');
console.log('Every 30 days, report wealth before resetting wallets and carry Legacy through the engine conversion formula.');

const roundCount = (mean: number) => Math.floor(mean + random());
let totalMint = 0;
let totalBurn = 0;
function spend(index: number, demand: number, category: 'seeds' | 'care' | 'upgrades' | 'preservation' | 'cosmetics') {
  const paid = Math.min(balances[index]!, Math.floor(demand));
  balances[index] = balances[index]! - paid;
  ledger[category] += paid;
  totalBurn += paid;
}
function wealth() {
  const sorted = balances.slice().sort();
  const total = sorted.reduce((sum, coins) => sum + coins, 0);
  const top = sorted.subarray(accounts - Math.ceil(accounts / 100)).reduce((sum, coins) => sum + coins, 0);
  assert.equal(total, totalMint - totalBurn - ledger.wipe, 'wallets vs. global ledger');
  return { total, share: total ? top / total : 0 };
}
const percent = (ratio: number) => (ratio * 100).toFixed(2) + '%';
for (let day = 1; day <= days; day++) {
  for (let i = 0; i < accounts; i++) {
    if (random() >= attendance[i]!) continue;
    const workload = engagement[i]! * (.6 + .8 * random());
    let harvest = 0;
    let seedDemand = 0;
    for (const [, cls] of classes) {
      const count = roundCount(cls.dailyHarvests * workload);
      seedDemand += count * cls.cost;
      harvest += Math.floor(count * cls.averagePayout * (.6 + .8 * random()));
    }
    const contracts = Math.floor(1750 * workload);
    const objectives = Math.floor(500 * workload);
    const npc = Math.min(500, objectives);
    const ads = Math.min(250, Math.floor(250 * workload));
    const income = harvest + contracts + objectives + npc + ads;
    ledger.harvest += harvest;
    ledger.contracts += contracts;
    ledger.objectives += objectives;
    ledger.npc += npc;
    ledger.ads += ads;
    totalMint += income;
    balances[i] = balances[i]! + income;
    spend(i, seedDemand, 'seeds');
    spend(i, 1500 * workload, 'care');
    spend(i, 2500 * workload, 'upgrades');
    spend(i, 1200 * workload * taste[i]!, 'preservation');
    spend(i, 800 * workload * taste[i]!, 'cosmetics');
    assert(Number.isSafeInteger(balances[i]) && balances[i]! >= 0, 'wallet balance');
  }
  if (day % 30 === 0 || day === days) {
    const { total, share } = wealth();
    console.log(`Day ${day} | wallets ${total} | top 1% ${percent(share)} | cumulative operating sink ${percent(totalBurn / totalMint)}`);
    if (day % 30 === 0) {
      for (let i = 0; i < accounts; i++) {
        const credit = legacyFromBalance(balances[i]!);
        legacy[i] = legacy[i]! + credit;
        ledger.legacy += credit;
      }
      ledger.wipe += total;
      balances.fill(0);
      assert.equal(legacy.reduce((sum, tokens) => sum + tokens, 0), ledger.legacy);
    }
  }
}
wealth();
console.log(`Operating mint ${totalMint} | operating burn ${totalBurn} | SinkRatio ${percent(totalBurn / totalMint)} | seasonal wipe ${ledger.wipe} | Legacy ${ledger.legacy}`);
console.log('Ledger by category', JSON.stringify(ledger));

console.log('Real chemistry | mean Suncoins per planting, including shatters | 5,000 plants per class and policy');
console.log('Policies use unique weather in uniformly shuffled order, roll real weights, then harvest after 1, 2, or 3 accepted strikes. All targeted plants are exposed. Titan uses 5× Epic base and the shared §7.3 Epic/Titan comparator.');
const chemistryRandom = new SplitMix64(seed + 1n).nextDouble;
for (const [name, cls] of [...classes, ['titan', { baseValue: 600, averagePayout: 650 }]] as const) {
  const averages = [];
  for (const target of [1, 2, 3]) {
    let payouts = 0;
    for (let i = 0; i < 5000 && name !== 'support'; i++) {
      const weather: StrikeWeather[] = ['rain', 'frost', 'lightning', 'blood_moon', 'aurora'];
      let plant: Plant = { id: 'sample', rarity: 'common', baseValue: cls.baseValue,
        weightGrams: rollWeight(chemistryRandom), strikes: [], checksUsed: 0, goodReactions: 0,
        glassShell: false, overloadUsed: false, releasedTransfers: 0 };
      while (plant.strikes.length < target && weather.length) {
        const [next] = weather.splice(Math.floor(chemistryRandom() * weather.length), 1);
        const plan = planStrike(plant, next!, 0)!;
        const result = applyStrike(plant, plan, {
          failed: chemistryRandom() < plan.shatterProbability, nowMs: 0, random: chemistryRandom,
        });
        plant = result.plant;
        if (plant.terminal) {
          payouts += result.grossSuncoins;
          break;
        }
      }
      if (!plant.terminal) payouts += harvestPlant(plant, { nowMs: 0, account: 'sample', fracture: { day: 0, seedsDropped: 0 } }).grossSuncoins;
    }
    averages.push((payouts / 5000).toFixed(1));
  }
  const matches = averages.some(value => Math.round(Number(value)) === cls.averagePayout);
  console.log(`  ${name}: ${averages.join(' / ')} vs §7.3 ${cls.averagePayout}${matches ? '' : ' (differs)'}`);
}

console.log('Reducer profiles | 32 independent fixtures per profile | net minted / allowed (Suncoins)');
const auditRandom = new SplitMix64(seed + 2n).nextDouble;
let failed = false;
const profiles = {
  'colluding pairs': () => raidProfile(auditRandom, 'pair', 'harvest'),
  'colluding rings': () => raidProfile(auditRandom, 'ring', 'harvest'),
  'Revenge ping-pong': () => raidProfile(auditRandom, 'revenge', 'harvest'),
  'Lantern farming': () => raidProfile(auditRandom, 'lantern', auditRandom() < .5 ? 'harvest' : 'shatter'),
  'Preserve/Graft repayment': () => raidProfile(auditRandom, 'repayment', auditRandom() < .5 ? 'preserve' : 'graft'),
  'auction wash trading': () => auctionProfile(auditRandom, 'wash'),
  '1 Suncoin listing spam': () => auctionProfile(auditRandom, 'listing'),
  'NPC Collector treasury': () => auctionProfile(auditRandom, 'npc'),
  'dispute abuse': () => auctionProfile(auditRandom, 'dispute'),
  'NPC raid pool farming': () => raidProfile(auditRandom, 'npc', 'harvest'),
  'seed hoarding into rollover': () => auctionProfile(auditRandom, 'seeds'),
};
for (const [name, profile] of Object.entries(profiles)) {
  let minted = 0;
  let allowed = 0;
  try {
    for (let i = 0; i < 32; i++) {
      const result = profile();
      assert(result.minted <= result.allowed);
      minted += result.minted;
      allowed += result.allowed;
    }
    console.log(`  ${name}: ${minted} / ${allowed}`);
  } catch (error) {
    failed = true;
    console.error(`  ${name}: FAILED — ${error instanceof Error ? error.message : String(error)}`);
  }
}
const ratio = totalBurn / totalMint;
if (!(ratio >= .85 && ratio <= .98)) {
  failed = true;
  console.error('Operating SinkRatio is outside 85–98%.');
}
console.log(`Elapsed ${((performance.now() - started) / 1000).toFixed(2)}s | ${failed ? 'FAIL' : 'PASS'}`);
process.exitCode = failed ? 1 : 0;

