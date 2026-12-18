import { DAILY_STORM } from './constants.js';
import { dailyStormTray } from './daily-storm.js';
import type { Board, GenePattern, GeneVariant, Plant } from './types.js';

export type RankedContext = 'daily_storm' | 'botanical_championship' | 'guild_conservation_cup';
export type CompetitionContext = RankedContext | 'open_exhibition';

type IsolationRules = {
  readonly inventoryAndBellJar: 'virtual_tray' | 'standardized_pool' | 'identical_virtual_inventory' | 'enabled';
  readonly paidPetStatsAndProcs: 'disabled' | 'enabled';
  readonly extraBedsAndExhibitionRows: 'disabled' | 'display_only_shelves';
  readonly paidGuildAndBottledStorms: 'disabled' | 'cosmetic_only' | 'cosmetic_or_personal';
  readonly legacyCratesAndFertilizers: 'disabled' | 'enabled';
  readonly purchasedSpecimens: 'ineligible' | 'provenance_marked';
  readonly geneticVariants: 'disabled' | 'enabled';
};

const rankedRules = Object.freeze({
  paidPetStatsAndProcs: 'disabled', extraBedsAndExhibitionRows: 'disabled',
  legacyCratesAndFertilizers: 'disabled', purchasedSpecimens: 'ineligible',
  geneticVariants: 'disabled',
} as const);

export const ISOLATION_MATRIX = Object.freeze({
  daily_storm: Object.freeze({
    ...rankedRules, inventoryAndBellJar: 'virtual_tray', paidGuildAndBottledStorms: 'disabled',
  }),
  botanical_championship: Object.freeze({
    ...rankedRules, inventoryAndBellJar: 'standardized_pool', paidGuildAndBottledStorms: 'disabled',
  }),
  guild_conservation_cup: Object.freeze({
    ...rankedRules, inventoryAndBellJar: 'identical_virtual_inventory', paidGuildAndBottledStorms: 'cosmetic_only',
  }),
  open_exhibition: Object.freeze({
    inventoryAndBellJar: 'enabled', paidPetStatsAndProcs: 'enabled', extraBedsAndExhibitionRows: 'display_only_shelves',
    paidGuildAndBottledStorms: 'cosmetic_or_personal', legacyCratesAndFertilizers: 'enabled', purchasedSpecimens: 'provenance_marked',
    geneticVariants: 'enabled',
  }),
} as const satisfies Record<CompetitionContext, IsolationRules>);

export interface SpecimenProvenance {
  readonly specimenId: string;
  readonly purchased: boolean;
  readonly gene?: GeneVariant | null;
  readonly genePattern?: GenePattern | null;
}

/** Strips genetic metadata completely when entering Competitive Contexts 1–3. */
export function stripGenesFromPlant(plant: Plant): Plant {
  if (plant.gene === undefined && plant.genePattern === undefined) return plant;
  const { gene: _g, genePattern: _p, ...clean } = plant;
  return clean;
}

export function stripGenesFromBoard(board: Board): Board {
  return {
    ...board,
    pieces: board.pieces.map(piece =>
      piece.kind === 'flora' || piece.kind === 'titan' ? { ...piece, plant: stripGenesFromPlant(piece.plant) } : piece,
    ),
  };
}

export function specimenEligibility(context: CompetitionContext, specimen: SpecimenProvenance) {
  const marked = ISOLATION_MATRIX[context].purchasedSpecimens === 'provenance_marked';
  return {
    eligible: !specimen.purchased || marked,
    provenanceMark: specimen.purchased && marked ? 'purchased' as const : null,
  };
}

export interface ExhibitionLoadout {
  readonly inventory: readonly string[];
  readonly bellJar: readonly string[];
  readonly paidPetStatsAndProcs: readonly string[];
  readonly exhibitionRows: readonly (readonly string[])[];
  readonly paidGuildStorms: readonly string[];
  readonly bottledStorms: readonly string[];
  readonly legacyCrates: readonly string[];
  readonly fertilizers: readonly string[];
  readonly specimens: readonly SpecimenProvenance[];
}

export interface VirtualPiece {
  readonly virtualId: string;
  readonly kind: keyof typeof DAILY_STORM.tray;
}

type ChampionshipContext = {
  readonly kind: 'botanical_championship';
  readonly standardizedPool: readonly VirtualPiece[];
};
type GuildCupContext = {
  readonly kind: 'guild_conservation_cup';
  readonly virtualInventory: readonly VirtualPiece[];
};

export type RankedLoadoutContext = { readonly kind: 'daily_storm' } | ChampionshipContext | GuildCupContext;
export type EffectiveLoadoutContext = RankedLoadoutContext | { readonly kind: 'open_exhibition' };

/** Championship and Cup pools are shared server configuration. Only virtual piece fields reach the resolver. */
export function rankedLoadout(context: RankedLoadoutContext) {
  const pieces = context.kind === 'daily_storm' ? dailyStormTray().map(({ id, kind }) => ({ virtualId: id, kind }))
    : context.kind === 'botanical_championship' ? context.standardizedPool : context.virtualInventory;
  return {
    context: context.kind, rules: ISOLATION_MATRIX[context.kind], board: { rows: 3, columns: 4 },
    pieces: pieces.map(({ virtualId, kind }) => ({ virtualId, kind })),
    weightGrams: context.kind === 'daily_storm' ? DAILY_STORM.weightGrams : null,
    attemptsPerUtcDay: context.kind === 'daily_storm' ? DAILY_STORM.rankedAttemptsPerUtcDay
      : context.kind === 'botanical_championship' ? 12 : null,
    guildStormEffect: context.kind === 'guild_conservation_cup' ? 'cosmetic_only' as const : 'disabled' as const,
  };
}

function exhibitionLoadout(account: ExhibitionLoadout) {
  const context = 'open_exhibition';
  return {
    context, rules: ISOLATION_MATRIX[context], board: { rows: 4, columns: 4 },
    inventory: [...account.inventory], bellJar: [...account.bellJar],
    paidPetStatsAndProcs: [...account.paidPetStatsAndProcs],
    displayOnlyShelves: account.exhibitionRows.map(row => [...row]),
    cosmeticGuildStorms: [...account.paidGuildStorms], personalBottledStorms: [...account.bottledStorms],
    legacyCrates: [...account.legacyCrates], fertilizers: [...account.fertilizers],
    specimens: account.specimens.map(specimen => ({ ...specimen, ...specimenEligibility(context, specimen) })),
  } as const;
}

export function effectiveCompetitiveLoadout(context: RankedLoadoutContext, account: ExhibitionLoadout): ReturnType<typeof rankedLoadout>;
export function effectiveCompetitiveLoadout(context: { readonly kind: 'open_exhibition' }, account: ExhibitionLoadout): ReturnType<typeof exhibitionLoadout>;
export function effectiveCompetitiveLoadout(context: EffectiveLoadoutContext, account: ExhibitionLoadout): ReturnType<typeof rankedLoadout> | ReturnType<typeof exhibitionLoadout>;
export function effectiveCompetitiveLoadout(context: EffectiveLoadoutContext, account: ExhibitionLoadout) {
  return context.kind === 'open_exhibition' ? exhibitionLoadout(account) : rankedLoadout(context);
}

export interface ParityOutcome {
  readonly state: unknown;
  readonly score: number;
  readonly eligibility: unknown;
}

/** Call with a deterministic resolver and a serializer for the resolver's state and eligibility. */
export function compareCompetitiveParity<Actions>(
  context: RankedLoadoutContext,
  freeAccount: ExhibitionLoadout,
  paidAccount: ExhibitionLoadout,
  actions: Actions,
  resolve: (loadout: ReturnType<typeof rankedLoadout>, actions: Actions) => ParityOutcome,
  serialize: (value: unknown) => string,
) {
  const free = resolve(effectiveCompetitiveLoadout(context, freeAccount), actions);
  const paid = resolve(effectiveCompetitiveLoadout(context, paidAccount), actions);
  const state = serialize(free.state) === serialize(paid.state);
  const score = Object.is(free.score, paid.score);
  const eligibility = serialize(free.eligibility) === serialize(paid.eligibility);
  return { state, score, eligibility, identical: state && score && eligibility };
}
