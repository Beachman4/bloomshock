import { describe, expect, it } from 'vitest';
import { compareCompetitiveParity, dailyStormBoard, dailyStormTray, effectiveCompetitiveLoadout, ISOLATION_MATRIX, specimenEligibility } from '../src/index.js';
import type { ExhibitionLoadout, RankedLoadoutContext } from '../src/index.js';

const free: ExhibitionLoadout = {
  inventory: [], bellJar: [], paidPetStatsAndProcs: [], exhibitionRows: [], paidGuildStorms: [],
  bottledStorms: [], legacyCrates: [], fertilizers: [], specimens: [],
};
const paid: ExhibitionLoadout = {
  inventory: ['extra-seed'], bellJar: ['jar-slot'], paidPetStatsAndProcs: ['proc'], exhibitionRows: [['display-fruit']],
  paidGuildStorms: ['guild-storm'], bottledStorms: ['bottled-rain'], legacyCrates: ['head-start'],
  fertilizers: ['speed-grow'], specimens: [{ specimenId: 'paid-titan', purchased: true }, { specimenId: 'earned', purchased: false }],
};
const virtual = [{ virtualId: 'shared', kind: 'flora' }] as const;
const ranked = [
  { kind: 'daily_storm' }, { kind: 'botanical_championship', standardizedPool: virtual },
  { kind: 'guild_conservation_cup', virtualInventory: virtual },
] as const satisfies readonly RankedLoadoutContext[];

describe('GDD §5.2 Isolation', () => {
  it('encodes all 24 cells of the isolation matrix', () => {
    expect(Object.values(ISOLATION_MATRIX).map(rule => [
      rule.inventoryAndBellJar, rule.paidPetStatsAndProcs, rule.extraBedsAndExhibitionRows,
      rule.paidGuildAndBottledStorms, rule.legacyCratesAndFertilizers, rule.purchasedSpecimens,
    ])).toEqual([
      ['virtual_tray', 'disabled', 'disabled', 'disabled', 'disabled', 'ineligible'],
      ['standardized_pool', 'disabled', 'disabled', 'disabled', 'disabled', 'ineligible'],
      ['identical_virtual_inventory', 'disabled', 'disabled', 'cosmetic_only', 'disabled', 'ineligible'],
      ['enabled', 'enabled', 'display_only_shelves', 'cosmetic_or_personal', 'enabled', 'provenance_marked'],
    ]);
  });

  it.each(ranked)('builds $kind without reading account state', context => {
    const unreadable = new Proxy(paid, { get: () => { throw new Error('Ranked read account data'); } });
    const effective = effectiveCompetitiveLoadout(context, unreadable);
    expect(effective.board).toEqual({ rows: 3, columns: 4 });
    expect(specimenEligibility(context.kind, paid.specimens[0]!)).toEqual({ eligible: false, provenanceMark: null });
    expect(specimenEligibility(context.kind, paid.specimens[1]!)).toEqual({ eligible: true, provenanceMark: null });
    if (context.kind === 'daily_storm') {
      expect(effective.pieces.map(piece => piece.kind)).toEqual([
        'flora', 'flora', 'flora', 'flora', 'flora', 'flora', 'flora', 'flora', 'titan',
        'copper_reed', 'copper_reed', 'mist_fern', 'mist_fern', 'canopy', 'canopy',
      ]);
      expect(effective.weightGrams).toBe(1000);
    } else {
      expect(effective.pieces).toEqual([{ virtualId: 'shared', kind: 'flora' }]);
      if (context.kind === 'botanical_championship') expect(effective.attemptsPerUtcDay).toBe(12);
      else expect(effective.guildStormEffect).toBe('cosmetic_only');
    }
    expect(compareCompetitiveParity(context, free, paid, [0], (loadout, actions) => ({
      state: actions.map(cell => loadout.pieces[cell]),
      score: loadout.pieces.length,
      eligibility: loadout.rules.purchasedSpecimens,
    }), JSON.stringify)).toEqual({ state: true, score: true, eligibility: true, identical: true });
  });

  it('preserves Exhibition extras and purchase marks with shelves separate from the board', () => {
    const loadout = effectiveCompetitiveLoadout({ kind: 'open_exhibition' }, paid);
    expect(loadout).toMatchObject({
      board: { rows: 4, columns: 4 }, inventory: ['extra-seed'], bellJar: ['jar-slot'],
      paidPetStatsAndProcs: ['proc'], displayOnlyShelves: [['display-fruit']],
      cosmeticGuildStorms: ['guild-storm'], personalBottledStorms: ['bottled-rain'],
      legacyCrates: ['head-start'], fertilizers: ['speed-grow'],
      specimens: [
        { specimenId: 'paid-titan', purchased: true, eligible: true, provenanceMark: 'purchased' },
        { specimenId: 'earned', purchased: false, eligible: true, provenanceMark: null },
      ],
    });
  });
});

it('uses the real Daily Storm tray in the ranked loadout', () => {
  const loadout = effectiveCompetitiveLoadout({ kind: 'daily_storm' }, paid);
  expect(loadout.pieces.map(({ virtualId, kind }) => ({ id: virtualId, kind }))).toEqual(dailyStormTray());
  const flora = loadout.pieces.find(piece => piece.kind === 'flora')!;
  expect(dailyStormBoard([{ pieceId: flora.virtualId, cell: 0 }]).pieces).toHaveLength(1);
});
