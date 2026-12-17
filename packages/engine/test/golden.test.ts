import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  AUCTION, DAILY_STORM, ECONOMY, GACHA, M, R, RAID, SKU_REGISTRY, STRIKE_MATH, WEATHER, WEIGHT_TIERS, SplitMix64,
  expectedMythicPulls, hatchDisclosure, hatchDrawBenchmarks, legacyFromBalance, listAuction, normalizedEV, pityOdds,
  plantAppraisal, previewStrike, resolveSingleStrike, uaProjections,
} from '../src/index.js';
import type { Board, Plant } from '../src/index.js';

function tutorialPlant() {
  const plant: Plant = {
    id: 'tutorial', rarity: 'mythic', baseValue: 400, weightGrams: 5000, strikes: [],
    checksUsed: 0, goodReactions: 0, glassShell: false, overloadUsed: false, releasedTransfers: 0,
  };
  let board: Board = { rows: 2, columns: 2, pieces: [
    { kind: 'flora', cells: [0], plant },
    { kind: 'flora', cells: [1], plant: { ...plant, id: 'wet', strikes: ['rain'], checksUsed: 1 } },
  ] };
  for (const weather of ['frost', 'rain', 'lightning', 'blood_moon', 'aurora'] as const) {
    board = resolveSingleStrike(board, { weather, cell: 0, source: 'weather' },
      { nowMs: 0, decideShatter: () => false, weightRandom: () => () => 0 }).board;
  }
  const result = board.pieces[0];
  if (result?.kind !== 'flora') throw new Error('Tutorial flora missing');
  return result.plant;
}

it('§2 FTUE raw multiplier is 885.9375', () => {
  const p = tutorialPlant();
  expect(R(p.strikes.length, p.goodReactions)).toBe(885.9375);
});
it('§2 FTUE soft-capped multiplier is 813.98611486', () => {
  const p = tutorialPlant();
  expect(M(R(p.strikes.length, p.goodReactions)).toFixed(8)).toBe('813.98611486');
});
it('§2 FTUE appraisal is 1,627,972', () => expect(plantAppraisal(tutorialPlant())).toBe(1_627_972));

const evRows = [
  [3, 'good', 1.345, 4.030], [3, 'neutral', 1.019, 2.244], [3, 'bad', .865, 1.795],
  [4, 'good', 1.396, 2.581], [4, 'neutral', 1.015, 1.362], [4, 'bad', .806, .991],
  [5, 'good', 1.472, 1.939], [5, 'neutral', 1.010, .967], [5, 'bad', .725, .604],
] as const;

for (const [strike, reaction, coins, appraisal] of evRows) {
  for (const [currency, expected] of [['suncoins', coins], ['appraisal', appraisal]] as const) {
    it(`§3.4 strike ${strike} ${reaction} ${currency} EV is ${expected.toFixed(3)}`, () => {
      const live = previewStrike({ baseValue: 120, weightGrams: 2000, stacks: strike - 1,
        goodReactions: strike - 3, reaction, raidProbability: .4 });
      expect.soft(normalizedEV(strike, reaction)[currency].toFixed(3)).toBe(expected.toFixed(3));
      expect((currency === 'suncoins' ? live.suncoinRatio : live.appraisalRatio)?.toFixed(3)).toBe(expected.toFixed(3));
    });
  }
}

it.each([[4, 2, '230.84'], [5, 3, '813.99']])('§8.1 ad strike %i with %i reactions shows M=%s',
  (stacks, good, expected) => expect(M(R(stacks, good)).toFixed(2)).toBe(expected));
it('§8.1 Eclipse survival branch shows 3.53x appraisal', () =>
  expect((M(R(5, 3)) / M(R(4, 2))).toFixed(2)).toBe('3.53'));
it('§8.1 Eclipse shows 45% shatter', () => expect(previewStrike({
  baseValue: 600, weightGrams: 140_000, stacks: 4, goodReactions: 2, reaction: 'good', raidProbability: .4,
}).shatterProbability).toBe(.45));

for (const [scenario, claims] of [
  ['downside', [1.0, 7.9, 21.4]], ['base', [6.7, 32.2, 75.3]], ['scaleGate', [16.7, 61.0, 126.5]],
] as const) {
  for (const [i, day] of [1, 3, 7].entries()) {
    it(`§7.1 ${scenario} D${day} Net ROAS is ${claims[i]}%`, () => {
      expect((uaProjections(scenario)[i]!.netRoas * 100).toFixed(1)).toBe(claims[i]!.toFixed(1));
    });
  }
}

it('§7.4 analytical pity expectation is 49.711124', () =>
  expect(expectedMythicPulls().toFixed(6)).toBe('49.711124'));
it('§7.4 pity simulation agrees with 49.711124 within five standard errors', () => {
  const random = new SplitMix64(7031n).nextDouble;
  const probabilities = Array.from({ length: 80 }, (_, c) => pityOdds(c).rarityOdds.mythic);
  const samples = 100_000;
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < samples; i++) {
    let n = 1;
    while (random() >= probabilities[n - 1]!) n++;
    sum += n;
    squares += n * n;
  }
  const mean = sum / samples;
  expect(Math.abs(mean - 49.711124)).toBeLessThan(5 * Math.sqrt((squares / samples - mean ** 2) / samples));
}, 30_000);
it.each([
  ['launchExpected', 9789], ['launchHardPity', 15753], ['year1Expected', 19578],
  ['year1HardPity', 31506], ['year1WithCatalog', 25377],
] as const)('§7.4 %s costs $%i', (claim, value) => expect(hatchDrawBenchmarks()[claim]).toBe(value));
it('§7.4 permanent prestige catalog costs $5,799.08', () => {
  const total = Object.values(SKU_REGISTRY).reduce((sum, sku) =>
    sum + (sku.cap === 'once_per_item' ? sku.priceCents * sku.entitlements.itemCount : 0), 0);
  expect(total).toBe(579_908);
});
it('§7.4 max-pack cost per pull is $0.7692', () => {
  const pack = SKU_REGISTRY.bs_dew_19999;
  expect((pack.priceCents * GACHA.dewdropsPerPull / pack.entitlements.dewdrops.amount / 100).toFixed(4)).toBe('0.7692');
});
const disclosure = hatchDisclosure({
  accountId: 'reader', rosterVersion: 'launch', c: 0, copies: {},
  balances: { tickets: 0, promo: 0, purchased: 0, dust: 0, essence: 0 },
}, 'pet_m_01', '$0.7692');
it.each([['common', '4.583'], ['rare', '2.667'], ['epic', '1.000']] as const)(
  '§7.4 %s base odds per item are %s%%', (rarity, expected) => {
    const items = disclosure.itemOdds.filter(item => item.rarity === rarity);
    expect(items).toHaveLength(12);
    for (const item of items) expect((item.probability * 100).toFixed(3)).toBe(expected);
  });
it('§7.4 base Mythic odds are 1% for the selected target', () => {
  const mythics = disclosure.itemOdds.filter(item => item.rarity === 'mythic');
  expect(mythics).toHaveLength(16);
  for (const item of mythics) expect(item.probability).toBe(item.petId === 'pet_m_01' ? .01 : 0);
});
it.each([
  ['weather', Object.values(WEATHER.odds)],
  ['weight', WEIGHT_TIERS.map(tier => tier.probability)],
  ['rarity', Object.values(GACHA.odds)],
])('§3.1/§3.4/§7.4 %s odds sum to 100%', (_, odds) =>
  expect(odds.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12));

const classes = Object.values(ECONOMY.seedClasses);
it('§7.3 daily seed spend is 3,500', () =>
  expect(classes.reduce((a, b) => a + b.cost * b.dailyHarvests, 0)).toBe(3500));
it('§7.3 daily harvest payout is 7,000', () =>
  expect(classes.reduce((a, b) => a + b.averagePayout * b.dailyHarvests, 0)).toBe(7000));
it('§7.3 daily activity totals 36.1 including supports', () =>
  expect(classes.reduce((a, b) => a + b.dailyHarvests, 0)).toBe(36.1));
const mint = Object.values(ECONOMY.faucets).reduce((a: number, b) => a + b, 0);
const burn = Object.values(ECONOMY.sinks).reduce((a: number, b) => a + b, 0);
it('§7.3 mature daily issuance is 10,000', () => expect(mint).toBe(10000));
it('§7.3 mature daily burn is 9,500', () => expect(burn).toBe(9500));
it('§7.3 mature benchmark sink ratio is 95%', () => expect(burn / mint).toBe(.95));
it('§5.3 balance reaches 100 Legacy at 198,000 Suncoins', () => {
  expect(legacyFromBalance(198_000)).toBe(100);
  expect(legacyFromBalance(197_999)).toBe(99);
  expect(legacyFromBalance(200_000)).toBe(100);
});
it('§4.3 listing cutoff covers 48h plus 10m plus 24h', () =>
  expect(AUCTION.closeMinutesBeforeReset).toBe(48 * 60 + 10 + 24 * 60));

const skuClaims = [
  ['bs_dew_099', 99, 100], ['bs_dew_499', 499, 520], ['bs_dew_999', 999, 1100],
  ['bs_dew_1999', 1999, 2300], ['bs_dew_4999', 4999, 6000], ['bs_dew_9999', 9999, 12500],
  ['bs_dew_19999', 19999, 26000], ['bs_totem_1999', 1999, 2300], ['bs_totem_4999', 4999, 6000],
  ['bs_totem_9999', 9999, 12500], ['bs_arch_9999', 9999, 0], ['bs_gal_4999', 4999, 0],
  ['bs_petevo_4999', 4999, 0], ['bs_wx_9999', 9999, 0], ['bs_set_4999', 4999, 0],
  ['bs_starter_099', 99, 100], ['bs_starter_299', 299, 300], ['bs_hatch_499', 499, 500],
  ['bs_gh_pass_999', 999, 60], ['bs_season_1499', 1499, 600], ['bs_petset_1999', 1999, 2300],
  ['bs_gallery_4999', 4999, 6000],
] as const;
for (const [id, cents, amount] of skuClaims) {
  it(`§7.2 ${id} costs ${cents} cents`, () => expect(SKU_REGISTRY[id].priceCents).toBe(cents));
  if (!amount) continue;
  it(`§7.2 ${id} grants ${amount} Dewdrops on its specified schedule`, () => {
    const sku = SKU_REGISTRY[id];
    const dew = 'fulfillmentFailure' in sku ? sku.fulfillmentFailure.dewdrops :
      'dewdrops' in sku.entitlements ? sku.entitlements.dewdrops : null;
    expect(dew && ('amount' in dew ? dew.amount : dew.amountPerDay)).toBe(amount);
  });
}
const doc = readFileSync(new URL('../../../GAME_DESIGN_DOCUMENT.md', import.meta.url), 'utf8').split('### 8.3')[1]!;
it.each([
  ['title', /Title `([^`]+)`/, 30], ['subtitle', /Subtitle `([^`]+)`/, 30],
  ['keywords', /Keywords[^:]+: `([^`]+)`/, 99], ['Play short description', /Short Description[^:]+: `([^`]+)`/, 78],
] as const)('§8.3 %s has %s characters as published (%i)', (_, pattern, length) =>
  expect(doc.match(pattern)?.[1]?.length).toBe(length));


it('§4.3 a 1 Suncoin listing fee is burned in full', () => {
  const result = listAuction({
    season: 's1', resetAt: 30 * 86_400_000, seasonalSupply: 10_000, treasury: 500,
    accounts: { seller: { balance: 1, legacy: 0, createdAt: 0, activeDays: 5, harvests: 50, contracts: 10 } },
    trophies: { t: { owner: 'seller', species: 'flora', appraisal: 1, provenance: 'earned' } },
    listings: {}, disputes: {},
  }, { now: 8 * 86_400_000, id: 'l', seller: 'seller', trophyId: 't', reserve: 1, durationMs: 86_400_000 });
  expect(result.state.accounts.seller?.balance).toBe(0);
  expect(result.state.treasury).toBe(500);
  expect(result.postings).toContainEqual({ currency: 'suncoins', account: 'burn:auction', delta: 1 });
});

it('§3.4 independently reproduces the strike-3 Good discrepancy from appraisal flooring', () => {
  const softCap = (raw: number) => 1 + 9999 * (raw - 1) / (9999 + raw - 1);
  const before = softCap(4 * 3.5);
  const after = softCap(4 * 3.5 * 3 * 1.5);
  expect((.9 * after / before).toFixed(3)).toBe('4.030');
  expect((.9 * Math.floor(240 * after) / Math.floor(240 * before)).toFixed(3)).toBe('4.031');
});
it.each([
  ['clear', .25], ['rain', .22], ['frost', .18], ['lightning', .16], ['blood_moon', .12], ['aurora', .07],
] as const)('§3.1 %s weather probability is %f', (weather, probability) =>
  expect(WEATHER.odds[weather]).toBe(probability));

for (const [index, [lowerKg, upperKg, probability]] of [
  [1, 3, .75], [3, 10, .20], [10, 50, .04], [50, 250, .009],
  [250, 1000, .00099], [1000, 4500, .00001],
].entries()) {
  it(`§3.4 weight tier ${lowerKg}–${upperKg} kg has probability ${probability}`, () =>
    expect(WEIGHT_TIERS[index]).toEqual({ lowerKg, upperKg, probability }));
}

for (const [index, [appraisal, suncoins, shatter]] of [
  [4, 3, 0], [3.5, 6, 0], [3, 8.5, 25], [2.5, 15.5, 45], [2.5, 37, 60],
].entries()) {
  const strike = index + 1;
  it(`§3.4 strike ${strike} appraisal factor is ${appraisal}`, () => expect(STRIKE_MATH.g[strike]).toBe(appraisal));
  it(`§3.4 strike ${strike} Suncoin factor is ${suncoins}`, () => expect(STRIKE_MATH.D[strike]).toBe(suncoins));
  it(`§3.4 strike ${strike} base shatter is ${shatter}%`, () =>
    expect(STRIKE_MATH.baseShatterPoints[strike]).toBe(shatter));
}

it.each([
  ['§3.1 weather epochs per day', WEATHER.epochsPerDay, 120],
  ['§3.1 exact forecast minutes', WEATHER.epochMinutes * WEATHER.exactEpochs, 36],
  ['§3.1 forecast minutes including bands', WEATHER.epochMinutes * (WEATHER.exactEpochs + WEATHER.bandEpochs), 72],
  ['§3.1 check cap', WEATHER.maxChecks, 6],
  ['§3.1 strike cap', WEATHER.maxStrikes, 5],
  ['§3.1 offline stack cap', WEATHER.offlineStackCap, 2],
  ['§4.1 raid lock minutes', RAID.lockedMinutes, 10],
  ['§4.1 raid play window minutes', RAID.playWindowMinutes, 10],
  ['§4.1 raid mini-game seconds', RAID.miniGameSeconds, 20],
  ['§4.1 weather freeze seconds', RAID.maxFreezeSeconds, 620],
  ['§4.2 Lantern reserve percent', RAID.lantern.totalReservePercent, 35],
  ['§4.2 raid allowance per day', RAID.allowancePerDay, 1000],
  ['§5.1 total Daily Storm seconds', DAILY_STORM.placementSeconds + DAILY_STORM.stormCount * DAILY_STORM.stormSeconds, 90],
  ['§5.1 Daily Storm tray pieces', Object.values(DAILY_STORM.tray).reduce((a: number, b) => a + b, 0), 15],
  ['§5.1 Daily Storm board cells', DAILY_STORM.rows * DAILY_STORM.columns, 12],
] as const)('%s is %i as published (%i)', (_, actual, expected) => expect(actual).toBe(expected));

it.each([[1, .01], [60, .01], [61, .03], [79, .39], [80, 1]] as const)(
  '§7.4 pull %i Mythic chance is %f', (pull, chance) => expect(pityOdds(pull - 1).rarityOdds.mythic).toBeCloseTo(chance, 14));