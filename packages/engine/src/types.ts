import type { SpeciesArtId } from './constants.js';

export type Weather = 'clear' | 'rain' | 'frost' | 'lightning' | 'blood_moon' | 'aurora';
export type StrikeWeather = Exclude<Weather, 'clear'>;
export type Wind = 'N' | 'S' | 'E' | 'W';
export type ReactionId = 'conducted' | 'glasswort' | 'overload' | 'eclipse' | 'black_ice' | 'fracture' | 'short_circuit';
export type ReactionClass = 'good' | 'neutral' | 'bad';
export type PetRarity = 'common' | 'rare' | 'epic' | 'mythic';
export type Rarity = PetRarity | 'prismatic';
export type GeneVariant = 'half_moon' | 'ghost';
export type GenePattern = 0 | 1 | 2 | 3;
export type TerminalState = 'harvest' | 'shatter' | 'preserve' | 'graft';
export type Currency = 'appraisal' | 'suncoins' | 'dewdrops' | 'legacy' | 'essence' | 'dust';
export type CellId = number;

export interface Storm {
  readonly weather: Weather;
  /** Wind origin. */
  readonly wind: Wind;
}

export type PlantProvenance = 'ordinary' | 'first_front' | 'experiment';

export interface Plant {
  readonly id: string;
  /** Legacy boards and standardized trays omit this field and resolve as ordinary. */
  readonly provenance?: PlantProvenance;
  readonly rarity: Rarity;
  /** Includes any Titan base-value multiplier. */
  readonly baseValue: number;
  readonly weightGrams: number;
  /** Accepted strikes in order. */
  readonly strikes: readonly StrikeWeather[];
  readonly checksUsed: number;
  readonly goodReactions: number;
  readonly glassShell: boolean;
  readonly overloadUsed: boolean;
  readonly releasedTransfers: number;
  readonly escrowClaim?: number;
  readonly noFractureDrop?: boolean;
  readonly fracturePending?: boolean;
  readonly eclipseFrame?: boolean;
  readonly beaconCloakedUntilMs?: number;
  readonly readyAtMs?: number;
  readonly harvestDisabled?: boolean;
  readonly weatherFrozen?: boolean;
  readonly terminal?: TerminalState;
  readonly gene?: GeneVariant;
  readonly genePattern?: GenePattern;
}

export type BoardPiece =
  | { readonly kind: 'flora' | 'titan'; readonly plant: Plant; readonly cells: readonly CellId[] }
  | { readonly kind: 'copper_reed'; readonly cell: CellId; readonly redirect: Wind }
  | { readonly kind: 'mist_fern' | 'canopy'; readonly cell: CellId };

export interface Board {
  readonly rows: number;
  readonly columns: number;
  readonly pieces: readonly BoardPiece[];
}

/** A signed double-entry leg. Each transaction sums to zero within each currency. */
export interface LedgerPosting {
  readonly account: string;
  readonly currency: Currency;
  readonly delta: number;
  readonly subledger?: 'promo' | 'purchased';
}

export type RandomSource = () => number;

type StrikeBeat = {
  readonly cell: CellId;
  readonly from?: CellId;
  readonly weather: StrikeWeather;
  readonly depth: number;
  readonly reaction: ReactionId | null;
  readonly shatterProbability?: number;
  readonly reactionClass?: ReactionClass;
};

/** A raw StrikeCandidate contains the private plant and its weight. */
export type CascadeBeat =
  | { readonly phase: 1; readonly kind: 'fern'; readonly cell: CellId; readonly from: CellId }
  | { readonly phase: 2; readonly kind: 'shield'; readonly cell: CellId; readonly from: CellId }
  | { readonly phase: 3; readonly kind: 'bolt'; readonly cell: CellId; readonly redirect?: CellId;
      readonly outcome: 'hit' | 'absorbed' | 'fizzle' }
  | (StrikeBeat & { readonly phase: 1 | 4 | 6; readonly kind: 'strike' | 'skip' | 'queue' })
  | (StrikeBeat & { readonly phase: 1 | 5 | 6; readonly kind: 'reaction' })
  | (StrikeBeat & { readonly phase: 1 | 7; readonly kind: 'resolution';
      readonly outcome: 'accepted' | 'intercepted' | 'shattered'; readonly revealedGain?: number });

export type StormSpecimenSnapshot = {
  readonly plantId: string; readonly cells: readonly CellId[]; readonly artId: SpeciesArtId;
  readonly strikes: readonly StrikeWeather[];
  readonly shatterProbability?: number;
  readonly reactionClass?: ReactionClass;
  readonly gene?: GeneVariant;
  readonly genePattern?: GenePattern;
};

export type GardenStormPayload = {
  readonly version: 2;
  readonly stormId: string;
  readonly resolvedAtMs: number;
  readonly weather: StrikeWeather;
  readonly wind: Wind;
  readonly source: 'epoch' | 'jar' | 'bottle' | 'queued';
  readonly rows: number;
  readonly columns: number;
  readonly beats: readonly CascadeBeat[];
  readonly preStormSnapshots?: readonly StormSpecimenSnapshot[];
  readonly preShatterSnapshots: readonly StormSpecimenSnapshot[];
  readonly settlements: readonly {
    readonly plantId: string; readonly provenance: PlantProvenance; readonly netSuncoins: number;
  }[];
};

export type ChallengePreview =
  | { readonly kind: 'hold'; readonly artId: SpeciesArtId; readonly bankSuncoins: number;
      readonly shatterPercent: number; readonly weather: StrikeWeather;
      readonly gene?: GeneVariant; readonly genePattern?: GenePattern }
  | { readonly kind: 'ghost'; readonly archivedDay: number };

/** Public readers receive only the preview. The committed result stays server-side until play. */
export type ChallengeRecord = {
  readonly code: string;
  readonly accountId: string;
  readonly createdAtMs: number;
  readonly version: 1;
} & (
  | { readonly preview: Extract<ChallengePreview, { kind: 'hold' }>;
      readonly committedResult: { readonly outcome: 'accepted' | 'intercepted' | 'shattered'; readonly netSuncoins: number } }
  | { readonly preview: Extract<ChallengePreview, { kind: 'ghost' }>;
      readonly committedResult: { readonly score: number; readonly replayId: string } }
);
