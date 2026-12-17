import { artRecipes } from '@bloomshock/art-pipeline';
import { GACHA, hatchDisclosure, hatchRoster, HATCH_PROB_TABLE_VERSION, resolveHatch, type HatchState } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { decodeBanner, decodeHatchReceipt, petArt, petArtworks, petName, practiceBanner, previewFunding, rarities, refundLabel } from '../src/hatchery/hatchery';
import { ApiProtocolError } from '../src/net/api';

const balances = { tickets: 2, promo: 350, purchased: 450, dust: 0, essence: 0 };
const state: HatchState = { accountId: 'hatch-test', balances, c: 0, copies: {}, rosterVersion: 'launch' };
const target = 'pet_m_01';

describe('Hatchery disclosures', () => {
  it('names every companion uniquely and preserves the art archetype', () => {
    const ids = hatchRoster('year1');
    expect(new Set(ids.map(petName)).size).toBe(ids.length);
    for (const id of ids) {
      const animal = petArt(id).split('_').at(-1);
      expect(petName(id).toLowerCase().split(' ').at(-1)).toBe(animal);
    }
  });

  it.each([[0, .01], [59, .01], [60, .03], [78, .39], [79, 1]])('decodes the live table at c=%d', (c, probability) => {
    const next = { ...state, c };
    const local = practiceBanner(next, target);
    const server = decodeBanner({ ...hatchDisclosure(next, target, '100 💧'), locked: false,
      targets: hatchRoster('launch').filter(id => id.startsWith('pet_m_')) });
    if (local.locked || server.locked) throw new Error('Expected a live banner');
    expect(server.n).toBe(c + 1);
    expect(server.pullsToGuarantee).toBe(GACHA.pity.guaranteeAt - c);
    expect(server.rarityOdds.mythic).toBeCloseTo(probability);
    expect(server.itemOdds.find(row => row.petId === target)?.probability).toBeCloseTo(probability);
    expect(server.itemOdds.find(row => row.petId === 'pet_m_02')?.probability).toBe(0);
    expect(server.itemOdds.length).toBe(hatchRoster('launch').length);
    expect(server.itemOdds.reduce((sum, row) => sum + row.probability, 0)).toBeCloseTo(1);
    expect(local.rarityOdds).toEqual(server.rarityOdds);
    for (const rarity of rarities) {
      const items = server.itemOdds.filter(item => item.rarity === rarity);
      expect(items.length).toBeGreaterThan(0);
      expect(items.reduce((total, item) => total + item.probability, 0)).toBeCloseTo(server.rarityOdds[rarity]);
    }
  });

  it('decodes a locked banner and rejects inconsistent tables', () => {
    const maxed = Object.fromEntries(hatchRoster('launch').filter(id => id.startsWith('pet_m_')).map(id => [id, GACHA.fusionCopies[4]]));
    const banner = practiceBanner({ ...state, copies: maxed });
    expect(banner.locked).toBe(true);
    expect(decodeBanner(banner)).toEqual(banner);
    expect(() => decodeBanner({ ...banner, targets: [target] })).toThrow(ApiProtocolError);
    expect(() => decodeBanner({ ...practiceBanner(state, target), n: 2 })).toThrow(ApiProtocolError);
  });

  it('spreads the 52 launch pets over 12 artworks that all ship, three per animal', () => {
    const artworks = petArtworks.flat();
    const launch = hatchRoster('launch');
    expect(launch).toHaveLength(52);
    expect([...artworks].sort()).toEqual(artRecipes.filter(recipe => recipe.category === 'pets').map(recipe => recipe.id).sort());
    expect(new Set(artworks).size).toBe(12);
    expect(petArtworks.every(row => row.length === 3)).toBe(true);
    for (const art of artworks) expect([4, 5]).toContain(launch.filter(id => petArt(id) === art).length);
    for (const rarity of ['c', 'r', 'e', 'm']) {
      const first = launch.filter(id => id.startsWith(`pet_${rarity}_`)).slice(0, 12);
      expect(new Set(first.map(petArt)).size).toBe(12);
    }
  });

  it.each([
    ['pet_c_01', 'Bramble Fox', 'briar_fox'],
    ['pet_c_03', 'Clover Moth', 'luna_moth'],
    ['pet_r_02', 'Lotus Frog', 'lotus_frog'],
    ['pet_r_03', 'Violet Moth', 'mutator_moth'],
    ['pet_r_04', 'Copperleaf Beetle', 'rhino_beetle'],
    ['pet_e_05', 'Silver Birch Fox', 'vesper_fox'],
    ['pet_e_08', 'Gilded Ash Beetle', 'scarab_beetle'],
    ['pet_m_05', 'Emberthorn Fox', 'briar_fox'],
    ['pet_m_06', 'Sapphire Reed Frog', 'gloam_frog'],
    ['pet_m_14', 'Pearl Lily Frog', 'lotus_frog'],
    ['pet_m_16', 'Amberroot Beetle', 'rhino_beetle'],
  ])('pairs %s (%s) with %s', (id, name, artwork) => {
    expect(petName(id)).toBe(name);
    expect(petArt(id)).toBe(artwork);
  });
});

describe('Hatchery funding', () => {
  it('previews a full ten-pull and displays unused legs on their original ledgers', () => {
    expect(previewFunding(balances, 10)).toEqual({ tickets: 2, promo: 350, purchased: 450, affordable: true });
    expect(previewFunding(balances, 10, true)).toEqual({ tickets: 2, promo: 0, purchased: 0, affordable: false });
    const copies = Object.fromEntries(hatchRoster('launch').filter(id => id.startsWith('pet_m_'))
      .map(id => [id, GACHA.fusionCopies[4] - (id === target ? 1 : 0)]));
    const request = { accountId: state.accountId, idempotencyKey: 'retry', target, count: 10,
      probTableVersion: HATCH_PROB_TABLE_VERSION, rosterVersion: state.rosterVersion };
    const result = resolveHatch({ ...state, copies, c: GACHA.pity.guaranteeAt - 1 }, request, [], () => .5);
    const decoded = decodeHatchReceipt({ ...request, receiptId: 'confirmed', c: result.state.c, target: null,
      balances: result.state.balances, pulls: result.receipt.pulls, bannerLocked: true });
    expect(decoded.pulls[0]).toMatchObject({ refunded: false, stars: GACHA.fusionCopies.length });
    expect(refundLabel(decoded.pulls[1]!)).toContain('1 ticket');
    expect(refundLabel(decoded.pulls[5]!)).toContain('50 bonus 💧 · 50 purchased 💧');
    expect(result.state.balances).toEqual({ ...balances, tickets: 1 });
    expect(() => decodeHatchReceipt({ ...decoded, pulls: [{ refunded: true, funding: { tickets: 1, promo: 10, purchased: 0 } }] }))
      .toThrow(ApiProtocolError);
  });
});
