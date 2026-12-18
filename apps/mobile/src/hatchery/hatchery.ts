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
    throw new ApiProtocolError('Couldn’t check the hatch odds. Try again.');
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
  return `${funding.tickets.toLocaleString()} ticket${funding.tickets === 1 ? '' : 's'} · ${funding.promo.toLocaleString()} bonus 💧 · ${funding.purchased.toLocaleString()} purchased 💧`;
}

export function refundLabel(pull: HatchPull, practice = false) {
  return pull.refunded ? `Refunded · ${fundingLabel(pull.funding, practice)}` : null;
}

export const petArtworks = [
  ['guardian_fox', 'vesper_fox', 'briar_fox'],
  ['harvester_frog', 'lotus_frog', 'gloam_frog'],
  ['mutator_moth', 'luna_moth', 'ember_moth'],
  ['titan_beetle', 'rhino_beetle', 'scarab_beetle'],
] as const;

type PetArtwork = (typeof petArtworks)[number][number];

// Keep each name and its portrait together. Array order is the engine's one-based ID within a rarity.
const companions: Readonly<Record<string, readonly (readonly [name: string, art: PetArtwork])[]>> = {
  c: [
    ['Bramble Fox', 'briar_fox'],
    ['Pondweed Frog', 'harvester_frog'],
    ['Clover Moth', 'luna_moth'],
    ['Acorn Beetle', 'titan_beetle'],
    ['Sorrel Fox', 'guardian_fox'],
    ['Duckweed Frog', 'lotus_frog'],
    ['Yarrow Moth', 'ember_moth'],
    ['Pinecone Beetle', 'rhino_beetle'],
    ['Fern Fox', 'vesper_fox'],
    ['Reed Frog', 'gloam_frog'],
    ['Daisy Moth', 'mutator_moth'],
    ['Hazelnut Beetle', 'scarab_beetle'],
  ],
  r: [
    ['Juniper Fox', 'vesper_fox'],
    ['Lotus Frog', 'lotus_frog'],
    ['Violet Moth', 'mutator_moth'],
    ['Copperleaf Beetle', 'rhino_beetle'],
    ['Rowan Fox', 'guardian_fox'],
    ['Marigold Frog', 'gloam_frog'],
    ['Wisteria Moth', 'luna_moth'],
    ['Cedar Beetle', 'titan_beetle'],
    ['Hawthorn Fox', 'briar_fox'],
    ['Lilypad Frog', 'harvester_frog'],
    ['Primrose Moth', 'ember_moth'],
    ['Sandalwood Beetle', 'scarab_beetle'],
  ],
  e: [
    ['Foxglove Fox', 'guardian_fox'],
    ['Jade Lily Frog', 'harvester_frog'],
    ['Ghost Orchid Moth', 'mutator_moth'],
    ['Ironwood Beetle', 'titan_beetle'],
    ['Silver Birch Fox', 'vesper_fox'],
    ['Glasswort Frog', 'lotus_frog'],
    ['Velvet Iris Moth', 'ember_moth'],
    ['Gilded Ash Beetle', 'scarab_beetle'],
    ['Crimson Maple Fox', 'briar_fox'],
    ['Onyx Lotus Frog', 'gloam_frog'],
    ['Silverbloom Moth', 'luna_moth'],
    ['Banyan Beetle', 'rhino_beetle'],
  ],
  m: [
    ['Solstice Fox', 'guardian_fox'],
    ['Moonlotus Frog', 'lotus_frog'],
    ['Aether Moth', 'luna_moth'],
    ['Obsidian Beetle', 'titan_beetle'],
    ['Emberthorn Fox', 'briar_fox'],
    ['Sapphire Reed Frog', 'gloam_frog'],
    ['Nocturne Moth', 'mutator_moth'],
    ['Crownwood Beetle', 'scarab_beetle'],
    ['Hellebore Fox', 'vesper_fox'],
    ['Opaline Moss Frog', 'harvester_frog'],
    ['Astral Orchid Moth', 'ember_moth'],
    ['Thunderbark Beetle', 'rhino_beetle'],
    ['Winterberry Fox', 'vesper_fox'],
    ['Pearl Lily Frog', 'lotus_frog'],
    ['Eclipse Moth', 'ember_moth'],
    ['Amberroot Beetle', 'rhino_beetle'],
    ['Bloodrose Fox', 'briar_fox'],
    ['Halcyon Frog', 'harvester_frog'],
    ['Starlace Moth', 'luna_moth'],
    ['Gilded Laurel Beetle', 'scarab_beetle'],
    ['Dawn Cypress Fox', 'guardian_fox'],
    ['Gloaming Frog', 'gloam_frog'],
    ['Silk Magnolia Moth', 'mutator_moth'],
    ['Ebon Truffle Beetle', 'titan_beetle'],
    ['Frostmyrtle Fox', 'vesper_fox'],
    ['Verdigris Frog', 'harvester_frog'],
    ['Nightbloom Moth', 'mutator_moth'],
    ['Sunken Oak Beetle', 'titan_beetle'],
    ['Incense Fox', 'guardian_fox'],
    ['Rainspire Frog', 'lotus_frog'],
    ['Celestial Saffron Moth', 'ember_moth'],
    ['Ancient Sequoia Beetle', 'rhino_beetle'],
  ],
};

function companion(id: string) {
  const [, rarity, number] = id.split('_');
  return companions[rarity ?? '']?.[Number(number) - 1];
}

export function petName(id: string) {
  return companion(id)?.[0] ?? 'Unknown companion';
}

export function petArt(id: string): PetArtwork {
  return companion(id)?.[1] ?? 'guardian_fox';
}

export interface CompanionPerk {
  readonly short: string;
  readonly detail: string;
}

const archetypePerks: Readonly<Record<string, { common: string; rare: string; epic: string; mythic: string; label: string }>> = {
  fox: { common: '+2%', rare: '+4%', epic: '+6%', mythic: '+8%', label: 'Garden harvest ☀' },
  frog: { common: '-3%', rare: '-5%', epic: '-8%', mythic: '-10%', label: 'Seed growth time' },
  moth: { common: '+2%', rare: '+4%', epic: '+6%', mythic: '+10%', label: 'Contract XP bonus' },
  beetle: { common: '+3%', rare: '+5%', epic: '+8%', mythic: '+12%', label: 'Garden trophy ✦' },
};

/** Personal Conservatory / Open Exhibition perk only — strictly disabled in Ranked Modes (Contexts 1–3). */
export function petPerk(id: string): CompanionPerk {
  const [, code] = id.split('_');
  const rarityKey = code === 'm' ? 'mythic' : code === 'e' ? 'epic' : code === 'r' ? 'rare' : 'common';
  const art = petArt(id);
  const archetype = art.split('_').at(-1) ?? 'fox';
  const spec = archetypePerks[archetype] ?? archetypePerks.fox!;
  const value = spec[rarityKey];
  return {
    short: `${value} ${spec.label}`,
    detail: `${value} ${spec.label} in Personal Conservatory · Disabled in Ranked Modes`,
  };
}
