export type Weather = 'clear' | 'rain' | 'frost' | 'lightning' | 'blood_moon' | 'aurora';
export type StrikeWeather = Exclude<Weather, 'clear'>;
export type Wind = 'N' | 'S' | 'E' | 'W';
export type ReactionId = 'conducted' | 'glasswort' | 'overload' | 'eclipse' | 'black_ice' | 'fracture' | 'short_circuit';
export type ReactionClass = 'good' | 'neutral' | 'bad';
export type PetRarity = 'common' | 'rare' | 'epic' | 'mythic';
export type Rarity = PetRarity | 'prismatic';
export type TerminalState = 'harvest' | 'shatter' | 'preserve' | 'graft';
export type Currency = 'appraisal' | 'suncoins' | 'dewdrops' | 'legacy' | 'essence' | 'dust';
export type CellId = number;

export interface Storm {
  readonly weather: Weather;
  /** Wind origin. */
  readonly wind: Wind;
}

export interface Plant {
  readonly id: string;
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
