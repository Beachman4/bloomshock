import { describe, expect, it } from 'vitest';
import {
  assertCanGraft, basePlantAppraisal, compareCompetitiveParity, displayAppraisal, effectiveCompetitiveLoadout, GENES, geneAppraisalMultiplier,
  geneRollStream, geneShatterDeltaPoints, ISOLATION_MATRIX, isGeneSterile, planStrike, plantAppraisal, previewStrike, rankedLoadout,
  rollMysteryBulbGene, rollPlantGene, shatterProbability, spendableSuncoins, stripGenesFromBoard, stripGenesFromPlant,
} from '../src/index.js';
import type { Board, ExhibitionLoadout, GeneVariant, Plant, RankedLoadoutContext } from '../src/index.js';

const plant = (overrides: Partial<Plant> = {}): Plant => ({
  id: 'p1', rarity: 'rare', baseValue: 100, weightGrams: 4_000, strikes: [], checksUsed: 0, goodReactions: 0,
  glassShell: false, overloadUsed: false, releasedTransfers: 0, ...overrides,
});

describe('Genes / Variants', () => {
  it('rolls Half-Moon at 4% and Ghost at 1% from an isolated deterministic stream', () => {
    const counts = { half_moon: 0, ghost: 0, none: 0 };
    const patterns = [0, 0, 0, 0];
    const trials = 200_000;
    for (let i = 0; i < trials; i++) {
      const rolled = rollPlantGene(geneRollStream('secret', 'account', 20_000, i % GENES.dailyPlantCap, 'seed-' + i).nextDouble);
      counts[rolled.gene ?? 'none']++;
      if (rolled.gene === 'half_moon') patterns[rolled.genePattern!]!++;
      if (rolled.gene === 'ghost') expect(rolled.genePattern).toBeUndefined();
    }
    expect(counts.half_moon / trials).toBeCloseTo(0.04, 2);
    expect(counts.ghost / trials).toBeCloseTo(0.01, 2);
    for (const count of patterns) expect(count / counts.half_moon).toBeCloseTo(0.25, 1);
    // Same inputs always give the same gene; the stream is independent of rarity, weight and weather streams.
    const a = rollPlantGene(geneRollStream('s', 'a', 1, 0, 'seed').nextDouble);
    const b = rollPlantGene(geneRollStream('s', 'a', 1, 0, 'seed').nextDouble);
    expect(a).toEqual(b);
    expect(GENES.dailyPlantCap).toBe(8);
  });

  it('maps draws at the exact thresholds', () => {
    const draws = (...values: number[]) => () => values.shift()!;
    expect(rollPlantGene(draws(0))).toEqual({ gene: 'ghost' });
    expect(rollPlantGene(draws(0.009999))).toEqual({ gene: 'ghost' });
    expect(rollPlantGene(draws(0.01, 0.99))).toEqual({ gene: 'half_moon', genePattern: 3 });
    expect(rollPlantGene(draws(0.049999, 0))).toEqual({ gene: 'half_moon', genePattern: 0 });
    expect(rollPlantGene(draws(0.05))).toEqual({});
  });

  it('awards guaranteed Mystery Bulb genes per medal', () => {
    for (const medal of ['silver', 'gold'] as const) {
      for (let i = 0; i < 200; i++) {
        expect(rollMysteryBulbGene(medal, geneRollStream('s', 'a', 1, i, medal).nextDouble).gene).toBe('half_moon');
      }
    }
    let ghosts = 0;
    const trials = 50_000;
    for (let i = 0; i < trials; i++) {
      if (rollMysteryBulbGene('storm', geneRollStream('s', 'a', 1, i, 'storm').nextDouble).gene === 'ghost') ghosts++;
    }
    expect(ghosts / trials).toBeCloseTo(0.2, 1);
    expect(GENES.mysteryBulb.dailyCap).toBe(1);
  });

  it('adds +10 shatter points for Ghost, clamped to [0%, 95%]', () => {
    expect(geneShatterDeltaPoints('ghost')).toBe(10);
    expect(geneShatterDeltaPoints('half_moon')).toBe(0);
    expect(geneShatterDeltaPoints(undefined)).toBe(0);
    expect(shatterProbability(3, 'neutral', 10)).toBe(0.35);
    expect(shatterProbability(5, 'bad', 200)).toBe(0.95);
    expect(shatterProbability(3, 'good', -200)).toBe(0);
    // Ghost turns a free first and second strike into a 10% risk.
    expect(planStrike(plant({ gene: 'ghost' }), 'rain', 0)!.shatterProbability).toBe(0.1);
    expect(planStrike(plant(), 'rain', 0)!.shatterProbability).toBe(0);
    expect(planStrike(plant({ gene: 'half_moon', genePattern: 2 }), 'rain', 0)!.shatterProbability).toBe(0);
    const deep = plant({ gene: 'ghost', strikes: ['rain', 'frost', 'lightning', 'aurora'], checksUsed: 4 });
    const plan = planStrike(deep, 'blood_moon', 0)!;
    expect(plan.shatterProbability).toBeLessThanOrEqual(0.95);
    expect(plan.shatterProbability).toBeGreaterThan(planStrike((({ gene: _gene, ...rest }) => rest)(deep), 'blood_moon', 0)!.shatterProbability - 1e-9);
  });

  it('marks Ghost sterile and refuses grafts with GHOST_STERILE', () => {
    expect(isGeneSterile('ghost')).toBe(true);
    expect(isGeneSterile('half_moon')).toBe(false);
    expect(() => assertCanGraft({ gene: 'ghost' }, {})).toThrow(expect.objectContaining({ code: 'GHOST_STERILE' }));
    expect(() => assertCanGraft({}, { gene: 'ghost' })).toThrow(expect.objectContaining({ code: 'GHOST_STERILE' }));
    expect(() => assertCanGraft({ gene: 'half_moon' }, {})).not.toThrow();
  });

  it('keeps Suncoins and NPC auction valuation strictly 1.00× while lifting display appraisal', () => {
    for (const gene of ['half_moon', 'ghost'] as const satisfies readonly GeneVariant[]) {
      expect(GENES.variants[gene].suncoinMultiplier).toBe(1);
      expect(GENES.variants[gene].npcAuctionMultiplier).toBe(1);
      const genetic = plant({ gene, strikes: ['rain', 'frost'], checksUsed: 2 });
      const plain = plant({ strikes: ['rain', 'frost'], checksUsed: 2 });
      expect(basePlantAppraisal(genetic)).toBe(plantAppraisal(plain));
      expect(plantAppraisal(genetic)).toBeGreaterThan(plantAppraisal(plain));
      expect(spendableSuncoins(100, 2, 0, 4_000)).toBe(spendableSuncoins(100, 2, 0, 4_000));
      const geneticPreview = previewStrike({ baseValue: 100, stacks: 2, goodReactions: 0, weightGrams: 4_000, raidProbability: 0, reaction: 'neutral', gene });
      const plainPreview = previewStrike({ baseValue: 100, stacks: 2, goodReactions: 0, weightGrams: 4_000, raidProbability: 0, reaction: 'neutral' });
      expect(geneticPreview.harvestNowSuncoins).toBe(plainPreview.harvestNowSuncoins);
      expect(geneticPreview.harvestNowAppraisal).toBeGreaterThan(plainPreview.harvestNowAppraisal);
    }
    expect(geneAppraisalMultiplier('half_moon')).toBe(1.5);
    expect(geneAppraisalMultiplier('ghost')).toBe(3);
    expect(displayAppraisal(100, 0, 0, 1_000, 'ghost')).toBe(displayAppraisal(300, 0, 0, 1_000));
  });

  it('previews Ghost fragility in the Hold EV', () => {
    const ghost = previewStrike({ baseValue: 100, stacks: 2, goodReactions: 0, weightGrams: 4_000, raidProbability: 0, reaction: 'neutral', gene: 'ghost' });
    const plain = previewStrike({ baseValue: 100, stacks: 2, goodReactions: 0, weightGrams: 4_000, raidProbability: 0, reaction: 'neutral' });
    expect(ghost.shatterProbability).toBeCloseTo(plain.shatterProbability + 0.1, 10);
  });
});

describe('Genes are isolated from ranked Contexts 1–3', () => {
  it('disables genetic variants in every ranked context and enables them only in Open Exhibition', () => {
    expect(ISOLATION_MATRIX.daily_storm.geneticVariants).toBe('disabled');
    expect(ISOLATION_MATRIX.botanical_championship.geneticVariants).toBe('disabled');
    expect(ISOLATION_MATRIX.guild_conservation_cup.geneticVariants).toBe('disabled');
    expect(ISOLATION_MATRIX.open_exhibition.geneticVariants).toBe('enabled');
  });

  it('strips gene metadata from plants and boards', () => {
    const genetic = plant({ gene: 'ghost' });
    expect(stripGenesFromPlant(genetic)).not.toHaveProperty('gene');
    const plain = plant();
    expect(stripGenesFromPlant(plain)).toBe(plain);
    const board: Board = { rows: 1, columns: 2, pieces: [
      { kind: 'flora', plant: plant({ gene: 'half_moon', genePattern: 1 }), cells: [0] },
      { kind: 'mist_fern', cell: 1 },
    ] };
    expect(JSON.stringify(stripGenesFromBoard(board))).not.toMatch(/gene/);
  });

  it('keeps F2P and a max-spend genetic collector identical in ranked parity', () => {
    const free: ExhibitionLoadout = {
      inventory: [], bellJar: [], paidPetStatsAndProcs: [], exhibitionRows: [], paidGuildStorms: [],
      bottledStorms: [], legacyCrates: [], fertilizers: [], specimens: [],
    };
    const whale: ExhibitionLoadout = {
      ...free, inventory: ['seed'], paidPetStatsAndProcs: ['proc'], legacyCrates: ['crate'],
      specimens: [
        { specimenId: 'ghost', purchased: false, gene: 'ghost' },
        { specimenId: 'moon', purchased: true, gene: 'half_moon', genePattern: 3 },
      ],
    };
    const contexts: RankedLoadoutContext[] = [
      { kind: 'daily_storm' },
      { kind: 'botanical_championship', standardizedPool: [{ virtualId: 'v', kind: 'flora' }] },
      { kind: 'guild_conservation_cup', virtualInventory: [{ virtualId: 'v', kind: 'flora' }] },
    ];
    for (const context of contexts) {
      const loadout = effectiveCompetitiveLoadout(context, whale);
      expect(JSON.stringify(loadout)).not.toMatch(/"gene(Pattern)?"|ghost|half_moon/);
      expect(loadout).toEqual(rankedLoadout(context));
      const parity = compareCompetitiveParity(context, free, whale, null, value => ({
        state: value, score: JSON.stringify(value).length, eligibility: value.rules,
      }), JSON.stringify);
      expect(parity.identical).toBe(true);
    }
    const open = effectiveCompetitiveLoadout({ kind: 'open_exhibition' }, whale);
    expect(open.specimens.map(specimen => specimen.gene)).toEqual(['ghost', 'half_moon']);
  });
});
