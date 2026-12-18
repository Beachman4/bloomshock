import type {
  BoardPiece, BottleState, FractureLedger, OfflineState, PlantProvenance, QuietHours, RaidState,
  Rarity, RandomSource, StormEvent, StrikeWeather, Wind,
} from '@bloomshock/engine';

export interface GardenDeps {
  readonly now: () => number;
  readonly random: RandomSource;
  readonly id: () => string;
  readonly utcOffsetMinutes?: (atMs: number) => number;
}

export type SeedKind = BoardPiece['kind'];
export interface Seed {
  readonly id: string;
  readonly speciesId: string;
  readonly kind: SeedKind;
  readonly rarity: Rarity;
  readonly growthOverrideMs?: number;
  readonly noFractureDrop?: boolean;
  readonly provenance?: PlantProvenance;
  readonly weightFloorGrams?: number;
  /** A bound Daily Storm medal reward that carries a guaranteed gene, revealed when it unfurls. */
  readonly mysteryBulb?: boolean;
}

export interface ShopSlot extends Omit<Seed, 'id'> {
  readonly slot: number;
  readonly price: number;
}

export interface ShopEpoch {
  readonly shopEpochId: number;
  readonly startsAtMs: number;
  readonly expiresAtMs: number;
  readonly slots: readonly ShopSlot[];
}

export interface BellJarReservation extends ShopSlot {
  readonly reservationId: string;
  readonly shopEpochId: number;
  readonly expiresAtMs: number;
  readonly lockedBasePrice: number;
}

export type FtueStep = 'plant' | 'first_storm' | 'lightning' | 'blood_moon' | 'siren' | 'aurora' |
  'what_if' | 'harvest' | 'north_wing' | 'raid_ready' | 'raid' | 'consignment' | 'welcome_plant' | 'push' | 'complete';

export interface FtueState {
  readonly step: FtueStep;
  readonly primaryId: string;
  readonly choice?: 'harvest' | 'hold';
  readonly deadlineMs?: number;
  readonly raid?: RaidState;
  readonly inviterCode?: string;
  readonly welcomeBeds?: Readonly<Partial<Record<'mythic' | 'sprout', number>>>;
}

export interface Trophy {
  readonly id: string;
  readonly speciesId: string;
  readonly appraisal: number;
  readonly heirloom: boolean;
}

export interface StormLog {
  readonly atMs: number;
  readonly weather: StrikeWeather | 'clear';
  /** Set for jars, where the player picks the wind. */
  readonly wind?: Wind;
  readonly events: readonly StormEvent[];
}

export interface LocalFirstFront {
  readonly startedAtMs: number;
  readonly expiresAtMs: number;
  readonly nextJarAtMs: number;
  readonly completedAtMs?: number;
  readonly hand: readonly StrikeWeather[];
  readonly drawIndex: number;
  readonly handRevision: number;
}

export interface LocalStormRack {
  readonly day: number;
  readonly rackNumber: number;
  /** The first `handRevision` jars are spent. */
  readonly jars: readonly StrikeWeather[];
  readonly handRevision: number;
}

export interface LocalGarden {
  readonly mode: 'demo';
  readonly userId: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly gardenStartedAtMs?: number;
  readonly offline: OfflineState;
  readonly unlockedBeds: number;
  readonly pendingSessionExpansion?: boolean;
  readonly suncoins: number;
  readonly demoTickets: number;
  readonly seeds: readonly Seed[];
  readonly species: Readonly<Record<string, string>>;
  readonly trophies: readonly Trophy[];
  readonly bottle: BottleState;
  readonly overnightBeds: readonly number[];
  readonly lanternBed: number | null;
  readonly hasVoluntaryHold: boolean;
  readonly quietHours: QuietHours;
  readonly utcOffsetMinutes: number;
  readonly fracture: FractureLedger;
  readonly bellJar: readonly BellJarReservation[];
  readonly purchasedSlots: readonly string[];
  readonly events: readonly StormLog[];
  readonly replayLog?: string;
  readonly firstFront?: LocalFirstFront;
  readonly stormRacks?: readonly LocalStormRack[];
  readonly ftue: FtueState;
}
