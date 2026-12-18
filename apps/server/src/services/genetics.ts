import {
  basePlantAppraisal, canonicalArtIdV1, GENES, geneRollStream, raidHazardAppraisal, rollMysteryBulbGene, rollPlantGene, utcDay,
} from '@bloomshock/engine';
import type { GenePattern, GeneVariant, Plant } from '@bloomshock/engine';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, GeneSource, HerbariumEntriesRow, PlantsRow, Reader, SeedInventoryRow, Transaction, TrophiesRow } from '../store/index.js';
import { publicHandle } from './moderation.js';
import { deferPostHog } from './posthog.js';
import { raidFruit } from './raid-state.js';

export interface GeneFields {
  readonly gene: GeneVariant;
  readonly gene_pattern: GenePattern | null;
  readonly gene_source: GeneSource;
}

/** Seed sources that may never roll a gene: tutorial specimens, graft offspring and paid seeds. */
const excludedSources = new Set(['graft', 'ftue_welcome_mythic', 'ftue_accelerated_sprout', 'first_front']);
export const day1IntroSource = 'ftue_accelerated_sprout';
export const mysteryBulbSource = 'daily_storm_mystery_bulb';

export function rollEligible(seed: SeedInventoryRow): boolean {
  return seed.kind === 'flora' && seed.provenance === 'ordinary' && !seed.purchased_entitlement && !seed.exhibition_only &&
    seed.purchase_id === null && !excludedSources.has(seed.source) && seed.source !== mysteryBulbSource;
}

/**
 * Server-side gene assignment at planting. Mystery Bulbs carry their guaranteed gene; the post-FTUE
 * Accelerated Sprout reveals the scripted, account-bound Day-1 Half-Moon; the first 8 earned ordinary
 * flora seeds planted per UTC day roll on an isolated stream (4% Half-Moon, 1% Ghost).
 */
export async function assignGene(tx: Transaction, deps: AppDeps, account: AccountsRow, seed: SeedInventoryRow,
  now: number): Promise<GeneFields | null> {
  if (seed.gene) return { gene: seed.gene, gene_pattern: seed.gene === 'half_moon' ? seed.gene_pattern ?? 0 : null, gene_source: 'mystery_bulb' };
  if (seed.source === day1IntroSource && seed.kind === 'flora') {
    const [prior] = await tx.find('plants', { account_id: account.id, gene_source: 'day1_intro' }, { limit: 1 });
    if (prior) return null;
    const pattern = Math.floor(geneRollStream(deps.config.serverSecret, account.id, 0, 0, 'day1-intro').nextDouble() * GENES.patterns);
    return { gene: 'half_moon', gene_pattern: pattern as GenePattern, gene_source: 'day1_intro' };
  }
  if (!rollEligible(seed)) return null;
  const day = utcDay(now);
  const key = { account_id: account.id, day };
  const counter = await tx.get('daily_gene_rolls', key, { forUpdate: true });
  const ordinal = counter?.rolls ?? 0;
  if (ordinal >= GENES.dailyPlantCap) return null;
  if (counter) await tx.update('daily_gene_rolls', key, { rolls: ordinal + 1 });
  else await tx.insert('daily_gene_rolls', { ...key, rolls: 1 });
  const rolled = rollPlantGene(geneRollStream(deps.config.serverSecret, account.id, day, ordinal, seed.id).nextDouble);
  if (!rolled.gene) return null;
  return { gene: rolled.gene, gene_pattern: rolled.genePattern ?? null, gene_source: 'roll' };
}

export function mysteryBulbGene(deps: AppDeps, accountId: string, day: number, medal: 'silver' | 'gold' | 'storm') {
  const rolled = rollMysteryBulbGene(medal, geneRollStream(deps.config.serverSecret, accountId, day, 0, 'mystery-bulb:' + medal).nextDouble);
  return { gene: rolled.gene, gene_pattern: rolled.genePattern ?? null };
}

export function geneOf(row: Pick<PlantsRow, 'gene' | 'gene_pattern'>): Pick<Plant, 'gene' | 'genePattern'> {
  return {
    ...(row.gene ? { gene: row.gene } : {}),
    ...(row.gene === 'half_moon' && row.gene_pattern !== null ? { genePattern: row.gene_pattern } : {}),
  };
}

/** Only reveal a gene once the sprout has unfurled (ready), so the reveal beat is never spoiled. */
export function revealedGene(row: Pick<PlantsRow, 'gene' | 'gene_pattern' | 'ready_at' | 'kind'>, now: number) {
  if (!row.gene || now < row.ready_at || (row.kind !== 'flora' && row.kind !== 'titan')) return {};
  return { gene: row.gene, ...(row.gene_pattern !== null ? { genePattern: row.gene_pattern } : {}) };
}

export async function nextSerial(tx: Transaction, speciesId: string): Promise<number> {
  const current = await tx.get('specimen_serials', speciesId, { forUpdate: true });
  if (!current) {
    if (await tx.insertIfAbsent('specimen_serials', { species_id: speciesId, last_serial: 1 })) return 1;
    return nextSerial(tx, speciesId);
  }
  const serial = current.last_serial + 1;
  await tx.update('specimen_serials', speciesId, { last_serial: serial });
  return serial;
}

/** Provenance card fields persisted onto a trophy at harvest or preserve. */
export async function trophyProvenance(tx: Transaction, account: AccountsRow, row: PlantsRow, plant: Plant) {
  return {
    gene: row.gene, gene_pattern: row.gene_pattern, gene_source: row.gene_source, peak_shatter_pp: row.peak_shatter_pp,
    base_appraisal: raidHazardAppraisal(raidFruit(row), basePlantAppraisal(plant)),
    weight_grams: row.weight_grams, storms_survived: Math.min(5, row.strikes.length),
    cultivated_by: account.privacy_enabled ? null : account.handle, serial: await nextSerial(tx, row.species_id),
  };
}

/** Every harvested or preserved genetic specimen becomes a permanent Herbarium entry. */
export async function recordHerbarium(tx: Transaction, deps: AppDeps, account: AccountsRow, row: PlantsRow,
  terminal: 'harvest' | 'preserve', trophy: Pick<TrophiesRow, 'id' | 'appraisal'> | null, now: number) {
  if (!row.gene || !row.gene_source || (row.kind !== 'flora' && row.kind !== 'titan')) return null;
  const inserted = await tx.insertIfAbsent('herbarium_entries', {
    id: deps.ids.next(), account_id: account.id, plant_id: row.id, trophy_id: trophy?.id ?? null, species_id: row.species_id,
    art_id: row.kind === 'titan' ? 'starfruit_titan' : canonicalArtIdV1(row.species_id, row.rarity), rarity: row.rarity,
    gene: row.gene, gene_pattern: row.gene === 'half_moon' ? row.gene_pattern ?? 0 : null, gene_source: row.gene_source,
    terminal, weight_grams: row.weight_grams, storms_survived: Math.min(5, row.strikes.length),
    peak_shatter_pp: row.peak_shatter_pp, appraisal: trophy?.appraisal ?? 0, recorded_at: now,
  });
  if (inserted) {
    deferPostHog(tx, {
      distinct_id: account.id,
      event: 'herbarium_recorded',
      timestamp: new Date(now).toISOString(),
      properties: {
        gene: inserted.gene,
        gene_source: inserted.gene_source,
        terminal: inserted.terminal,
        rarity: inserted.rarity,
        species_id: inserted.species_id,
        storms_survived: inserted.storms_survived,
        peak_shatter_pp: inserted.peak_shatter_pp,
      },
    });
  }
  return inserted;
}

type Entry = Pick<HerbariumEntriesRow, 'gene' | 'gene_pattern' | 'gene_source' | 'species_id' | 'rarity' | 'storms_survived'>;

/**
 * Six attainable curated collection goals across early and mid species.
 * The scripted Day-1 Half-Moon is excluded from organic discovery counts.
 */
export const HERBARIUM_GOALS = [
  { id: 'first_light', title: 'First Light', description: 'Record a Half-Moon you grew yourself.', target: 1,
    reward: { label: '60 Dewdrops', promoDewdrops: 60 },
    progress: (entries: readonly Entry[]) => entries.filter(entry => entry.gene === 'half_moon').length },
  { id: 'moonlit_commons', title: 'Moonlit Commons', description: 'Record Half-Moons on 2 different common species.', target: 2,
    reward: { label: '1× Hatch Ticket', hatchTickets: 1 },
    progress: (entries: readonly Entry[]) => new Set(entries.filter(entry => entry.gene === 'half_moon' && entry.rarity === 'common')
      .map(entry => entry.species_id)).size },
  { id: 'rare_crescent', title: 'Rare Crescent', description: 'Record a Half-Moon on a rare species.', target: 1,
    reward: { label: '100 Dewdrops', promoDewdrops: 100 },
    progress: (entries: readonly Entry[]) => entries.filter(entry => entry.gene === 'half_moon' && entry.rarity === 'rare').length },
  { id: 'four_phases', title: 'All Four Phases', description: 'Record Half-Moons in all 4 split orientations.', target: 4,
    reward: { label: '2× Hatch Tickets', hatchTickets: 2 },
    progress: (entries: readonly Entry[]) => new Set(entries.filter(entry => entry.gene === 'half_moon').map(entry => entry.gene_pattern)).size },
  { id: 'pale_visitor', title: 'Pale Visitor', description: 'Record a Ghost specimen.', target: 1,
    reward: { label: '2× Hatch Tickets + 100 Dewdrops', hatchTickets: 2, promoDewdrops: 100 },
    progress: (entries: readonly Entry[]) => entries.filter(entry => entry.gene === 'ghost').length },
  { id: 'storm_ghost', title: 'Ghost in the Storm', description: 'Record a Ghost that survived 2 or more storms.', target: 1,
    reward: { label: '3× Hatch Tickets + 150 Dewdrops', hatchTickets: 3, promoDewdrops: 150 },
    progress: (entries: readonly Entry[]) => entries.filter(entry => entry.gene === 'ghost' && entry.storms_survived >= 2).length },
] as const;

export type HerbariumGoalId = typeof HERBARIUM_GOALS[number]['id'];

export function organicEntries<T extends Entry>(entries: readonly T[]): T[] {
  return entries.filter(entry => entry.gene_source !== 'day1_intro');
}

export function herbariumGoals(entries: readonly Entry[], claimed: ReadonlySet<string>) {
  const organic = organicEntries(entries);
  return HERBARIUM_GOALS.map(goal => {
    const progress = Math.min(goal.target, goal.progress(organic));
    return { id: goal.id, title: goal.title, description: goal.description, target: goal.target, progress,
      reward: goal.reward, unlocked: progress >= goal.target, claimed: claimed.has(`herbarium_goal:${goal.id}`) };
  });
}

export async function herbariumView(reader: Reader, accountId: string) {
  const [entries, claims] = await Promise.all([
    reader.find('herbarium_entries', { account_id: accountId }, { orderBy: [['recorded_at', 'desc'], ['id', 'asc']], limit: 500 }),
    reader.find('account_claims', { account_id: accountId }),
  ]);
  const claimed = new Set(claims.map(row => row.claim_key));
  return {
    entries: entries.map(entry => ({
      entryId: entry.id, plantId: entry.plant_id, trophyId: entry.trophy_id, speciesId: entry.species_id, artId: entry.art_id,
      rarity: entry.rarity, gene: entry.gene, genePattern: entry.gene_pattern, source: entry.gene_source, terminal: entry.terminal,
      weightGrams: entry.weight_grams, stormsSurvived: entry.storms_survived, peakShatterPercent: entry.peak_shatter_pp,
      appraisal: entry.appraisal, recordedAtMs: entry.recorded_at,
    })),
    goals: herbariumGoals(entries, claimed),
    counts: {
      halfMoon: entries.filter(entry => entry.gene === 'half_moon').length,
      ghost: entries.filter(entry => entry.gene === 'ghost').length,
    },
  };
}

/** Roof-Breaker badge: a neighbor currently growing a 50 kg+ or 250 kg+ specimen bursting their glasshouse. */
export async function roofBreakerBucket(reader: Reader, accountId: string): Promise<'kg50' | 'kg250' | null> {
  let heaviest = 0;
  for (const state of ['GROWING', 'LOCKED', 'COMMITTED'] as const) {
    for (const plant of await reader.find('plants', { account_id: accountId, state })) {
      if ((plant.kind === 'flora' || plant.kind === 'titan') && plant.strikes.length >= 2) heaviest = Math.max(heaviest, plant.weight_grams);
    }
  }
  return heaviest >= 250_000 ? 'kg250' : heaviest >= 50_000 ? 'kg50' : null;
}


/** Row and Guild member profiles with their compact Roof-Breaker badge. */
export function neighborProfiles(deps: AppDeps, actor: AccountsRow) {
  return deps.store.read(async tx => {
    const account = await tx.get('accounts', actor.id);
    const [rowMembers, guildMembers] = await Promise.all([
      account?.row_id ? tx.find('row_members', { row_id: account.row_id, left_at: null }) : [],
      account?.guild_id ? tx.find('guild_members', { guild_id: account.guild_id, left_at: null }, { limit: 50 }) : [],
    ]);
    const seen = new Set<string>();
    const profiles = [];
    for (const [group, members] of [['row', rowMembers], ['guild', guildMembers]] as const) {
      for (const member of members) {
        if (seen.has(group + member.account_id)) continue;
        seen.add(group + member.account_id);
        const self = member.account_id === actor.id;
        const handle = self ? account?.handle ?? null : await publicHandle(tx, member.account_id, actor.id);
        if (!handle) continue;
        profiles.push({ handle, group, self, roofBreakerBucket: await roofBreakerBucket(tx, member.account_id) });
      }
    }
    return { neighbors: profiles, roofBreakerBucket: await roofBreakerBucket(tx, actor.id) };
  });
}
