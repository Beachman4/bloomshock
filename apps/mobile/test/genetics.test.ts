import type { CascadeBeat, GardenStormPayload } from '@bloomshock/engine';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { claimableGoals, decodeHerbarium } from '../src/almanac/herbarium';
import { cascadeFrame, chainCount, overchargeThreshold, planCascade, weatherCircuit } from '../src/conservatory/cascade';
import { markSeenReveal, parseSeenReveals, pendingGeneReveal, type Revealable } from '../src/conservatory/gene-reveal';
import { oddsSummary, richOddsPops, type JarOdds } from '../src/conservatory/jar-odds';
import { eligibleGraftPartners } from '../src/conservatory/view';
import { mysteryBulbTiers } from '../src/daily/controller';
import { geneFields } from '../src/game/server-sync';
import { spriteKey, spriteSources } from '../src/renderer/scene';
import type { ConservatoryOccupant } from '../src/renderer/types';
import { peakCard, peakMessage } from '../src/share/peak';
import { auctionBrowsePath, decodeAuctionBrowse, decodeNeighbors, decodePublicAuction, roofBreakerLabel } from '../src/social/social';
import { provenanceLines } from '../src/ui/provenance';

const source = (path: string) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');

describe('gene sprite keys', () => {
  it('appends the gene to cache keys and leaves ordinary plants on their existing entries', () => {
    expect(spriteKey('brinewick', [])).toBe('brinewick');
    expect(spriteKey('brinewick', [], 'under10', 'half_moon', 2)).toBe('brinewick-hm2');
    expect(spriteKey('brinewick', ['rime'], 'kg50', 'ghost')).toBe('brinewick-rime-kg50-gh');
    const patterns = ([0, 1, 2, 3] as const).map(pattern => spriteKey('brinewick', [], 'under10', 'half_moon', pattern));
    expect(new Set(patterns).size).toBe(4);
  });

  it('never pigments support pieces', () => {
    const occupant = (extra: Partial<ConservatoryOccupant>): ConservatoryOccupant =>
      ({ id: 'a', cellId: 0, speciesId: 'brinewick', rarity: 'common', gene: 'ghost', ...extra });
    const [flora, reed] = spriteSources([occupant({}), occupant({ id: 'b', supportKind: 'copper_reed' })]);
    expect(flora!.key).toBe('brinewick-gh');
    expect(reed!.key).not.toContain('gh');
    expect(reed!.gene).toBeUndefined();
  });
});

describe('gene decoding', () => {
  it('reads known genes, defaults a missing Half-Moon split, and ignores anything unknown', () => {
    expect(geneFields({ gene: 'half_moon', genePattern: 3 })).toEqual({ gene: 'half_moon', genePattern: 3 });
    expect(geneFields({ gene: 'half_moon' })).toEqual({ gene: 'half_moon', genePattern: 0 });
    expect(geneFields({ gene: 'ghost', genePattern: 2 })).toEqual({ gene: 'ghost' });
    expect(geneFields({ gene: 'golden' })).toEqual({});
    expect(geneFields({})).toEqual({});
  });
});

describe('Sprout Unfurl reveal', () => {
  const plant = (plantId: string, extra: Partial<Revealable> = {}): Revealable => ({
    plantId, speciesId: 'sp_common_01', rarity: 'common', kind: 'flora', state: 'GROWING', readyAtMs: 1_000, gene: 'half_moon', ...extra,
  });

  it('waits for the sprout to finish, then reveals each gene once', () => {
    const { gene: _gene, ...plain } = plant('plain');
    const plants = [plant('early', { readyAtMs: 5_000 }), plain, plant('moon')];
    expect(pendingGeneReveal(plants, new Set(), 500)).toBeUndefined();
    expect(pendingGeneReveal(plants, new Set(), 2_000)?.plantId).toBe('moon');
    expect(pendingGeneReveal(plants, new Set(['moon']), 2_000)).toBeUndefined();
    expect(pendingGeneReveal(plants, new Set(['moon']), 6_000)?.plantId).toBe('early');
    expect(pendingGeneReveal([plant('raided', { state: 'COMMITTED' })], new Set(), 9_000)).toBeUndefined();
  });

  it('stores seen ids safely and keeps only the newest 200', () => {
    expect([...parseSeenReveals('not json')]).toEqual([]);
    expect([...parseSeenReveals('[1,"a",null]')]).toEqual(['a']);
    let raw: string | undefined;
    for (let index = 0; index < 205; index++) raw = markSeenReveal(raw, 'p' + index);
    const seen = parseSeenReveals(raw);
    expect(seen.size).toBe(200);
    expect(seen.has('p0')).toBe(false);
    expect(seen.has('p204')).toBe(true);
  });
});

describe('Living Weather Circuits', () => {
  const arc = (from: number, cell: number, extra: Partial<Extract<CascadeBeat, { kind: 'resolution' }>> = {}): CascadeBeat =>
    ({ kind: 'resolution', phase: 7, cell, from, weather: 'lightning', depth: 2, reaction: 'conducted', outcome: 'accepted', ...extra } as CascadeBeat);

  it('joins every arc and redirect into one continuous bolt path', () => {
    expect(weatherCircuit([arc(0, 1), arc(1, 5), arc(5, 6)])).toEqual([0, 1, 5, 6]);
    expect(weatherCircuit([{ kind: 'bolt', phase: 3, cell: 2, outcome: 'hit', redirect: 3 } as CascadeBeat, arc(3, 7)]))
      .toEqual([2, 3, 7]);
    expect(weatherCircuit([arc(0, 1, { weather: 'rain' })])).toEqual([]);
  });

  it('lights OVERCHARGED only from two chained reactions, without touching the payout', () => {
    const beats = [arc(0, 1), arc(1, 2, { reaction: null }), arc(2, 3)];
    expect(chainCount(beats.filter((beat): beat is Extract<CascadeBeat, { kind: 'resolution' }> => beat.kind === 'resolution')))
      .toBe(overchargeThreshold);
    const storm: GardenStormPayload = { version: 2, stormId: 's', resolvedAtMs: 1_000, weather: 'lightning', wind: 'N', source: 'epoch',
      rows: 3, columns: 4, beats, preShatterSnapshots: [], settlements: [] };
    const plan = planCascade(storm, { reducedMotion: false, shelled: new Set() });
    const done = cascadeFrame(storm, plan, Infinity);
    expect(done.overcharged).toBe(true);
    expect(done.circuit).toEqual([0, 1, 2, 3]);
    expect(cascadeFrame(storm, plan, 0).overcharged).toBe(false);
  });
});

describe('Ghost fragility in the odds HUD', () => {
  it('flags Ghost plants on the rack without changing the number already shown', () => {
    const odds: JarOdds[] = [
      { cell: 0, shatterPercent: 35, shellPercent: 0, reactionId: null, fragile: true },
      { cell: 1, shatterPercent: 25, shellPercent: 0, reactionId: null },
    ];
    const [ghost, plain] = richOddsPops(odds);
    expect(ghost!.text).toBe('⚠ 35% GHOST SHATTER');
    expect(plain!.text).toBe('⚠ 25% SHATTER');
    expect(oddsSummary(odds, cell => 'Bed ' + (cell + 1))).toBe('Bed 1 35% (Ghost +10) · Bed 2 25%');
  });

  it('keeps the inspect sheet honest: Ghost note, sterile graft guard, tap Harvest and Swipe-to-Harvest side by side', () => {
    const details = source('conservatory/Details.tsx');
    expect(details).toContain('ghostFragilityNote');
    expect(details).toContain('ghostSterileNote');
    expect(details).toContain('disabled={locked || sterileGhost}');
    expect(details).toContain('eligibleGraftPartners(');
    expect(details).not.toMatch(/(?<!\$)\{sunGlyph\}|\$\{sunGlyph\}(?! Suncoins and a ✦ Trophy)/);
    expect(details).not.toContain('☀');
    expect(details).toContain('<CurrencyGlyph kind="suncoins" />');
    expect(details).toContain('<SwipeToHarvest');
    expect(details).toContain('<HarvestHold');
    expect(source('conservatory/ConservatoryScreen.tsx')).not.toContain('☀');
    expect(source('conservatory/SwipeToHarvest.tsx')).toContain("accessibilityActions={enabled ? [{ name: 'activate', label: 'Harvest' }]");
  });

  it('excludes sterile Ghost plants, self, supports, committed and still-growing plants from graft partners', () => {
    const now = 5_000;
    const plants = [
      { plantId: 'self', kind: 'flora' as const, state: 'GROWING' as const, readyAtMs: 1_000 },
      { plantId: 'ghost', kind: 'flora' as const, state: 'GROWING' as const, readyAtMs: 1_000, gene: 'ghost' as const },
      { plantId: 'moon', kind: 'flora' as const, state: 'GROWING' as const, readyAtMs: 1_000, gene: 'half_moon' as const },
      { plantId: 'titan', kind: 'titan' as const, state: 'LOCKED' as const, readyAtMs: 5_000 },
      { plantId: 'warming', kind: 'flora' as const, state: 'GROWING' as const, readyAtMs: 6_000 },
      { plantId: 'raided', kind: 'flora' as const, state: 'COMMITTED' as const, readyAtMs: 1_000 },
      { plantId: 'reed', kind: 'copper_reed' as const, state: 'GROWING' as const, readyAtMs: 1_000 },
    ];
    expect(eligibleGraftPartners(plants, 'self', now).map(plant => plant.plantId)).toEqual(['moon', 'titan']);
  });
});

describe('Herbarium', () => {
  it('decodes permanent entries and goals, skipping genes it does not know', () => {
    const herbarium = decodeHerbarium({
      entries: [
        { entryId: 'e1', speciesId: 'sp_common_01', artId: 'brinewick', rarity: 'common', gene: 'half_moon', genePattern: 1,
          source: 'roll', terminal: 'harvest', weightGrams: 900, stormsSurvived: 2, peakShatterPercent: 35, recordedAtMs: 10 },
        { entryId: 'e2', speciesId: 'sp_rare_01', artId: 'red_maw', rarity: 'rare', gene: 'aurora_gold', genePattern: null,
          source: 'roll', terminal: 'preserve', weightGrams: 1, stormsSurvived: 0, peakShatterPercent: 0, recordedAtMs: 11 },
      ],
      goals: [
        { id: 'first_light', title: 'First Light', description: 'Record a Half-Moon.', target: 1, progress: 1, unlocked: true, claimed: false,
          reward: { label: '60 Dewdrops', promoDewdrops: 60 } },
        { id: 'pale_visitor', title: 'Pale Visitor', description: 'Record a Ghost.', target: 1, progress: 0, unlocked: false, claimed: false,
          reward: { label: '2× Hatch Tickets + 100 Dewdrops', hatchTickets: 2, promoDewdrops: 100 } },
      ],
      counts: { halfMoon: 1, ghost: 0 },
    });
    expect(herbarium.entries.map(entry => [entry.entryId, entry.genePattern])).toEqual([['e1', 1]]);
    expect(claimableGoals(herbarium)).toBe(1);
    expect(herbarium.goals[1]!.reward).toEqual({ label: '2× Hatch Tickets + 100 Dewdrops', hatchTickets: 2, promoDewdrops: 100 });
  });
});

describe('gene auctions and Roof-Breaker neighbors', () => {
  const listing = (extra: Record<string, unknown> = {}) => ({
    id: 'a1', trophyId: 't1', reserve: 100, price: 120, endAt: 99, status: 'open', sellerHandle: 'fern',
    trophy: { speciesId: 'sp_common_01', appraisal: 300, frame: null }, ...extra,
  });

  it('reads gene and provenance from listings and still accepts older listings without them', () => {
    expect(decodePublicAuction(listing()).trophy.gene).toBeNull();
    expect(decodePublicAuction(listing()).provenance).toBeNull();
    const ghost = decodePublicAuction(listing({
      trophy: { speciesId: 'sp_common_01', appraisal: 900, frame: null, gene: 'ghost', genePattern: null },
      provenance: { gene: 'ghost', weightGrams: null, stormsSurvived: 3, peakShatterPercent: 45, cultivatedBy: 'fern', recordedAtMs: 5, serial: 12 },
    }));
    expect(ghost.trophy.gene).toBe('ghost');
    expect(ghost.provenance).toMatchObject({ stormsSurvived: 3, peakShatterPercent: 45, cultivatedBy: 'fern', serial: 12 });
    expect(decodeAuctionBrowse({ listings: [listing({ trophy: { speciesId: 'sp_common_01', appraisal: 1, frame: null, gene: 'half_moon', genePattern: 2 } })] })[0]!
      .trophy.genePattern).toBe(2);
  });

  it('filters by gene through the server query', () => {
    expect(auctionBrowsePath('all')).toBe('/v1/auction');
    expect(auctionBrowsePath('half_moon')).toBe('/v1/auction?gene=half_moon');
    expect(auctionBrowsePath('ghost')).toBe('/v1/auction?gene=ghost');
  });

  it('decodes Roof-Breaker badges for Row and Guild members', () => {
    const view = decodeNeighbors({ roofBreakerBucket: null, neighbors: [
      { handle: 'fern', group: 'row', self: false, roofBreakerBucket: 'kg250' },
      { handle: 'moss', group: 'guild', self: true, roofBreakerBucket: 'kg9000' },
    ] });
    expect(view.neighbors.map(entry => entry.roofBreakerBucket)).toEqual(['kg250', null]);
    expect(roofBreakerLabel('kg50')).toBe('ROOF-BREAKER · 50 kg');
  });
});

describe('Victorian Naturalist provenance', () => {
  const provenance = { species: 'Brinewick', gene: 'half_moon' as const, weightGrams: 51_200, stormsSurvived: 3, peakShatterPercent: 42,
    cultivatedBy: 'fern', recordedAtMs: Date.UTC(2026, 11, 18), serial: 7 };

  it('prints every line in order, with dashes for anything unknown', () => {
    expect(provenanceLines(provenance)).toEqual([
      ['Species', 'Brinewick · Half-Moon'], ['Weight', '51.2 kg'], ['Storms survived', '3'], ['Peak shatter odds beaten', '42%'],
      ['Cultivated by', '@fern'], ['Date', '18 Dec 2026'], ['Serial', 'No. 0007'],
    ]);
    expect(provenanceLines({ species: 'Brinewick' }).slice(1).every(([, value]) => value === '—')).toBe(true);
  });

  it('stamps the share card and its message with the provenance', () => {
    const card = peakCard({ kind: 'trophy', name: 'Brinewick', appraisal: 450, artId: 'brinewick', gene: 'half_moon', genePattern: 1, provenance });
    expect(card.gene).toBe('half_moon');
    expect(card.genePattern).toBe(1);
    expect(card.provenance).toHaveLength(7);
    expect(peakMessage(card)).toContain('Peak shatter odds beaten: 42%');
    expect(peakMessage(peakCard({ kind: 'trophy', name: 'Brinewick', appraisal: 450 }))).not.toContain('Peak shatter');
  });
});

describe('fair play', () => {
  it('offers Mystery Bulbs only as medal rewards, and never sells genes', () => {
    expect(Object.keys(mysteryBulbTiers)).toEqual(['Silver', 'Gold', 'Storm']);
    // The handle picker's "Reroll" button is about names, not genes; gene surfaces never offer one.
    for (const path of ['almanac/HerbariumPanel.tsx', 'almanac/herbarium.ts', 'conservatory/GeneReveal.tsx', 'conservatory/gene-reveal.ts',
      'ui/GeneBadge.tsx', 'ui/ProvenanceCard.tsx', 'ui/provenance.ts', 'conservatory/OverchargeBar.tsx']) {
      expect(source(path)).not.toMatch(/\b(bet|wager|reroll|odds boost)\b/i);
    }
    expect(source('daily/DailyStorm.tsx')).not.toMatch(/\b(bet|wager)\b/i);
    expect(source('almanac/HerbariumPanel.tsx')).toContain('never your');
  });

  it('adds no shader and never sizes a Skia canvas through onSize', () => {
    for (const path of ['renderer/HoloShimmer.tsx', 'conservatory/SwipeToHarvest.tsx', 'conservatory/GeneReveal.tsx',
      'conservatory/OverchargeBar.tsx', 'renderer/TrophyCloche.tsx', 'renderer/storm.tsx', 'renderer/artwork.ts']) {
      const text = source(path);
      expect(text).not.toContain('RuntimeEffect');
      expect(text).not.toMatch(/<Canvas[^>]*onSize/);
    }
  });
});
