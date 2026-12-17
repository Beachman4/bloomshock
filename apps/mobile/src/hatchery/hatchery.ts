import {
  GACHA, hatchBannerLocked, hatchDisclosure, hatchRoster, HATCH_PROB_TABLE_VERSION, type HatchBalances,
  type HatchFunding, type HatchPull, type HatchRosterVersion, type HatchState,
} from '@bloomshock/engine';
import { ApiProtocolError } from '../net/api';
import { array, boolean, integer, member, object, text } from '../net/decode-fields';

export const rosterVersions = ['launch', 'season2', 'season3', 'season4', 'year1'] as const;
export const rarities = ['common', 'rare', 'epic', 'mythic'] as const;
export const pullCounts = [1, 10] as const;
export const copyCap = GACHA.fusionCopies.at(-1)!;
export type PullCount = typeof pullCounts[number];
export type Disclosure = ReturnType<typeof hatchDisclosure>;
export type HatchBanner =
  | { locked: true; targets: string[]; rosterVersion: HatchRosterVersion; probTableVersion: string }
  | (Disclosure & { locked: false; targets: string[] });

export function practiceBanner(state: HatchState, chosen?: string): HatchBanner {
  const targets = hatchRoster(state.rosterVersion).filter(id => id.startsWith('pet_m_') && (state.copies[id] ?? 0) < copyCap);
  if (hatchBannerLocked(state)) {
    return { locked: true, targets, rosterVersion: state.rosterVersion, probTableVersion: HATCH_PROB_TABLE_VERSION };
  }
  const target = chosen && targets.includes(chosen) ? chosen : targets[0]!;
  return { ...hatchDisclosure(state, target, `${GACHA.dewdropsPerPull.toLocaleString()} 💧`), targets, locked: false };
}

function probability(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new ApiProtocolError();
  return value;
}

export function decodeBanner(value: unknown): HatchBanner {
  const data = object(value);
  const rosterVersion = member(data.rosterVersion, rosterVersions);
  const probTableVersion = member(data.probTableVersion, [HATCH_PROB_TABLE_VERSION]);
  const roster = hatchRoster(rosterVersion);
  const targets = array(data.targets, id => member(id, roster.filter(pet => pet.startsWith('pet_m_'))));
  const locked = boolean(data.locked);
  if (new Set(targets).size !== targets.length || locked !== (targets.length === 0)) throw new ApiProtocolError();
  if (locked) return { locked, targets, rosterVersion, probTableVersion };
  const target = member(data.target, targets);
  const c = integer(data.c, 0, GACHA.pity.guaranteeAt - 1);
  const expected = hatchDisclosure({ accountId: 'disclosure', c, rosterVersion, copies: {},
    balances: { tickets: 0, promo: 0, purchased: 0, dust: 0, essence: 0 } }, target, text(data.localizedPrice));
  const odds = object(data.rarityOdds);
  const rarityOdds = { common: probability(odds.common), rare: probability(odds.rare), epic: probability(odds.epic), mythic: probability(odds.mythic) };
  const itemOdds = array(data.itemOdds, entry => {
    const item = object(entry);
    return { petId: member(item.petId, roster), rarity: member(item.rarity, rarities), probability: probability(item.probability) };
  });
  if (data.n !== expected.n || data.pullsToGuarantee !== expected.pullsToGuarantee ||
      data.dewdropsPerPull !== expected.dewdropsPerPull || data.targetDelivery !== expected.targetDelivery ||
      data.retarget !== expected.retarget || data.refund !== expected.refund || data.pityCarriesOver !== true ||
      data.lockWhenComplete !== true || data.dustUse !== expected.dustUse ||
      array(data.fundingOrder, text).join() !== expected.fundingOrder.join() ||
      array(data.fusionCopies, integerField).join() !== expected.fusionCopies.join() ||
      integer(object(data.essence).overflow) !== expected.essence.overflow ||
      integer(object(data.essence).targetCraft) !== expected.essence.targetCraft ||
      rarities.some(rarity => rarityOdds[rarity] !== expected.rarityOdds[rarity]) ||
      (['common', 'rare', 'epic'] as const).some(rarity => object(data.dust)[rarity] !== expected.dust[rarity]) ||
      itemOdds.length !== roster.length || new Set(itemOdds.map(item => item.petId)).size !== itemOdds.length ||
      itemOdds.some(item => !expected.itemOdds.some(known => item.petId === known.petId &&
        item.rarity === known.rarity && item.probability === known.probability))) {
    throw new ApiProtocolError('The Hatchery odds could not be verified.');
  }
  return { ...expected, locked, targets, rarityOdds, itemOdds };
}

function integerField(value: unknown) { return integer(value); }

export function decodeFunding(value: unknown): HatchFunding {
  const data = object(value);
  return { tickets: integer(data.tickets, 0, 1), promo: integer(data.promo), purchased: integer(data.purchased) };
}

export function decodeBalances(value: unknown): HatchBalances {
  const data = object(value);
  return { ...decodeFunding({ ...data, tickets: 0 }), tickets: integer(data.tickets), dust: integer(data.dust), essence: integer(data.essence) };
}

export function decodeHatchReceipt(value: unknown) {
  const data = object(value);
  const rosterVersion = member(data.rosterVersion, rosterVersions);
  const roster = hatchRoster(rosterVersion);
  const pulls = array(data.pulls, (entry): HatchPull => {
    const pull = object(entry);
    const funding = decodeFunding(pull.funding);
    if (funding.promo + funding.purchased !== (funding.tickets ? 0 : GACHA.dewdropsPerPull)) throw new ApiProtocolError();
    if (boolean(pull.refunded)) return { funding, refunded: true };
    const petId = member(pull.petId, roster);
    const rarity = member(pull.rarity, rarities);
    if (!petId.startsWith(`pet_${rarity[0]}_`)) throw new ApiProtocolError();
    return { funding, refunded: false, petId, rarity, stars: integer(pull.stars, 1, GACHA.fusionCopies.length) };
  });
  if (!pullCounts.some(count => count === pulls.length)) throw new ApiProtocolError();
  return {
    receiptId: text(data.receiptId), pulls, rosterVersion, probTableVersion: member(data.probTableVersion, [HATCH_PROB_TABLE_VERSION]),
    balances: decodeBalances(data.balances), c: integer(data.c, 0, GACHA.pity.guaranteeAt - 1),
    bannerLocked: boolean(data.bannerLocked), target: data.target === null ? null : member(data.target, roster.filter(id => id.startsWith('pet_m_'))),
  };
}

export function decodeCraftReceipt(value: unknown) {
  const data = object(value);
  return { target: member(data.target, hatchRoster('year1').filter(id => id.startsWith('pet_m_'))),
    stars: integer(data.stars, 1, GACHA.fusionCopies.length), essence: integer(data.essence), bannerLocked: boolean(data.bannerLocked) };
}

export function previewFunding(balances: HatchBalances, count: PullCount, practice = false) {
  const tickets = Math.min(count, balances.tickets);
  const dewdrops = (count - tickets) * GACHA.dewdropsPerPull;
  const promo = practice ? 0 : Math.min(dewdrops, balances.promo);
  const purchased = practice ? 0 : Math.min(dewdrops - promo, balances.purchased);
  return { tickets, promo, purchased, affordable: practice ? tickets === count : promo + purchased === dewdrops };
}

export function fundingLabel(funding: HatchFunding, practice = false): string {
  if (practice) return `${funding.tickets.toLocaleString()} practice ticket${funding.tickets === 1 ? '' : 's'}`;
  return `${funding.tickets.toLocaleString()} ticket${funding.tickets === 1 ? '' : 's'} · ${funding.promo.toLocaleString()} promo 💧 · ${funding.purchased.toLocaleString()} purchased 💧`;
}

export function refundLabel(pull: HatchPull, practice = false) {
  return pull.refunded ? `Returned to original funding · ${fundingLabel(pull.funding, practice)}` : null;
}

const petNames: Readonly<Record<string, readonly string[]>> = {
  c: ['Bramble Fox', 'Pondweed Frog', 'Clover Moth', 'Acorn Beetle',
    'Sorrel Fox', 'Duckweed Frog', 'Yarrow Moth', 'Pinecone Beetle',
    'Fern Fox', 'Reed Frog', 'Daisy Moth', 'Hazelnut Beetle'],
  r: ['Juniper Fox', 'Lotus Frog', 'Violet Moth', 'Copperleaf Beetle',
    'Rowan Fox', 'Marigold Frog', 'Wisteria Moth', 'Cedar Beetle', 'Hawthorn Fox', 'Lilypad Frog', 'Primrose Moth', 'Sandalwood Beetle'],
  e: ['Foxglove Fox', 'Jade Lily Frog', 'Ghost Orchid Moth', 'Ironwood Beetle',
    'Silver Birch Fox', 'Glasswort Frog', 'Velvet Iris Moth', 'Gilded Ash Beetle', 'Crimson Maple Fox', 'Onyx Lotus Frog', 'Silverbloom Moth', 'Banyan Beetle'],
  m: ['Solstice Fox', 'Moonlotus Frog', 'Aether Moth', 'Obsidian Beetle',
    'Emberthorn Fox', 'Sapphire Reed Frog', 'Nocturne Moth', 'Crownwood Beetle',
    'Hellebore Fox', 'Opaline Moss Frog', 'Astral Orchid Moth', 'Thunderbark Beetle',
    'Winterberry Fox', 'Pearl Lily Frog', 'Eclipse Moth', 'Amberroot Beetle',
    'Bloodrose Fox', 'Halcyon Frog', 'Starlace Moth', 'Gilded Laurel Beetle',
    'Dawn Cypress Fox', 'Gloaming Frog', 'Silk Magnolia Moth', 'Ebon Truffle Beetle',
    'Frostmyrtle Fox', 'Verdigris Frog', 'Nightbloom Moth', 'Sunken Oak Beetle',
    'Incense Fox', 'Rainspire Frog', 'Celestial Saffron Moth', 'Ancient Sequoia Beetle'],
};

export function petName(id: string) {
  const [, rarity, number] = id.split('_');
  return petNames[rarity ?? '']?.[Number(number) - 1] ?? 'Unknown companion';
}

export function petArt(id: string, archetypes: readonly string[]) {
  const index = Number(id.split('_').at(-1)) - 1;
  return archetypes[index % archetypes.length] ?? archetypes[0] ?? id;
}
