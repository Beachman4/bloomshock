import type { PlantProvenance } from '@bloomshock/engine';
import { table } from './definition.js';
import type { Piece, PlantState, Provenance, Rarity, Reaction, SeasonRules, ShopSource, StrikeSource, StrikeWeather, Weather, Wind } from './definition.js';

export interface BedsRow {
  id: string;
  account_id: string;
  number: number;
  unlocked_at: number | null;
  raid_trap_slot: number | null;
  overnight_risk_hold: boolean;
}

export interface PlantsRow {
  id: string;
  provenance: PlantProvenance;
  account_id: string;
  bed_id: string;
  species_id: string;
  rarity: Rarity;
  kind: Piece;
  state: PlantState;
  planted_at: number;
  last_strike_at: number | null;
  ready_at: number;
  base_value: number;
  weight_grams: number;
  strikes: readonly StrikeWeather[];
  checks_used: number;
  good_reactions: number;
  cumulative_transfers: number;
  escrow_claim: number;
  lantern_escrow: number;
  glass_shell: boolean;
  overload_used: boolean;
  no_fracture_drop: boolean;
  fracture_pending: boolean;
  eclipse_frame: boolean;
  cloak_until: number | null;
  harvest_disabled: boolean;
  weather_frozen: boolean;
  overnight_risk_hold: boolean;
  hazard_bonus: boolean;
  terminal_at: number | null;
  purchased_provenance: boolean;
  exhibition_only: boolean;
  bound: boolean;
  lantern_frame: boolean;
  redirect: Wind | null;
}

export interface PlantCellsRow {
  plant_id: string;
  bed_id: string;
  released_at: number | null;
}

export interface ArmedWeatherCursorRow {
  id: string;
  epoch_id: number;
  account_id: string | null;
  complete: boolean;
}

export interface SeedInventoryRow {
  id: string;
  provenance: PlantProvenance;
  weight_floor_grams: number | null;
  account_id: string;
  species_id: string;
  rarity: Rarity;
  kind: Piece;
  buy_price: number;
  growth_override_ms: number | null;
  purchased_entitlement: boolean;
  no_fracture_drop: boolean;
  bound: boolean;
  exhibition_only: boolean;
  source: string;
  acquired_at: number;
  redeemed_at: number | null;
  revoked_at: number | null;
  purchase_id: string | null;
}

export interface ItemInventoryRow {
  id: string;
  account_id: string;
  item_id: string;
  quantity: number;
  purchased_entitlement: boolean;
  no_fracture_drop: boolean;
  bound: boolean;
  source: string;
  acquired_at: number;
  redeemed_at: number | null;
  revoked_at: number | null;
  purchase_id: string | null;
}

export interface TrophiesRow {
  id: string;
  account_id: string;
  plant_id: string | null;
  species_id: string;
  appraisal: number;
  provenance: Provenance;
  tradeable: boolean;
  ladder_eligible: boolean;
  frame: string | null;
  discovery_name: string | null;
  created_at: number;
  retired_at: number | null;
}

export interface WeatherEpochsRow {
  id: number;
  starts_at: number;
  epoch_seed: string;
  weather: Weather;
  wind: Wind;
  season: SeasonRules;
  inversion: Reaction | null;
}

export interface OfflineQueueRow {
  id: string;
  account_id: string;
  plant_id: string;
  epoch_id: number;
  position: number;
  cell: number;
  source: StrikeSource;
  from_cell: number | null;
  weather: StrikeWeather;
}

export interface SyncCursorsRow {
  account_id: string;
  last_epoch_id: number | null;
  last_epoch_at: number | null;
  login_epoch_id: number | null;
  login_cells: readonly number[];
}

export interface BottleStateRow {
  account_id: string;
  last_bottled_day: number | null;
  weather: StrikeWeather | null;
  expires_at: number | null;
}

export interface FractureDailyRow {
  account_id: string;
  day: number;
  seeds: number;
}

export interface ShopEpochsRow {
  id: number;
  starts_at: number;
  expires_at: number;
}

export interface ShopSlotsRow {
  shop_epoch_id: number;
  slot_id: number;
  species_id: string;
  rarity: Rarity;
  kind: Piece;
  base_price: number;
}

export interface ShopPurchasesRow {
  id: string;
  account_id: string;
  shop_epoch_id: number;
  slot_id: number;
  source: ShopSource;
  paid_suncoins: number;
  seed_id: string;
  purchased_at: number;
}

export interface BellJarReservationsRow {
  id: string;
  account_id: string;
  shop_epoch_id: number;
  slot_id: number;
  locked_base_price: number;
  reserved_at: number;
  expires_at: number;
  claimed_at: number | null;
  replaced_at: number | null;
}

export interface PresenceIntervalsRow {
  account_id: string;
  starts_at: number;
  expires_at: number;
  quiet_start_minute: number;
  quiet_duration_minutes: number;
  utc_offset_minutes: number;
}

export interface WeatherAnnouncementsRow {
  epoch_id: number;
}

export interface BellJarSweepsRow {
  epoch_id: number;
  last_account_id: string | null;
  finished: boolean;
}

export const gardenTables = {
  presence_intervals: table<PresenceIntervalsRow>()({
    key: ["account_id", "starts_at"],
    columns: {
      account_id: { type: "s", reference: ["accounts", "id"] },
      starts_at: { type: "n" },
      expires_at: { type: "n" },
      quiet_start_minute: { type: "i" },
      quiet_duration_minutes: { type: "i" },
      utc_offset_minutes: { type: "z" },
    },
  }),
  weather_announcements: table<WeatherAnnouncementsRow>()({
    key: ["epoch_id"],
    columns: { epoch_id: { type: "n", reference: ["weather_epochs", "id"] } },
    appendOnly: true,
  }),
  shop_announcements: table<WeatherAnnouncementsRow>()({
    key: ["epoch_id"],
    columns: { epoch_id: { type: "n", reference: ["shop_epochs", "id"] } },
    appendOnly: true,
  }),
  bell_jar_sweeps: table<BellJarSweepsRow>()({
    key: ["epoch_id"],
    columns: {
      epoch_id: { type: "n", reference: ["shop_epochs", "id"] },
      last_account_id: { type: "s", nullable: true },
      finished: { type: "b", default: false },
    },
  }),
  beds: table<BedsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    number: { type: "i" },
    unlocked_at: { type: "n", nullable: true },
    raid_trap_slot: { type: "i", nullable: true },
    overnight_risk_hold: { type: "b", default: false },
    },
    unique: [{"columns":["account_id","number"]},{"columns":["account_id","id"]}],
  }),
  plants: table<PlantsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    bed_id: { type: "s", reference: ["beds", "id"] },
    species_id: { type: "s" },
    rarity: { type: "rarity" },
    kind: { type: "piece" },
    state: { type: "plant_state", default: "GROWING" },
    planted_at: { type: "n" },
    last_strike_at: { type: "n", nullable: true },
    ready_at: { type: "n" },
    base_value: { type: "n" },
    weight_grams: { type: "i" },
    provenance: { type: 'plant_provenance', default: 'ordinary' },
    strikes: { type: "strikes", default: [] },
    checks_used: { type: "i", default: 0 },
    good_reactions: { type: "i", default: 0 },
    cumulative_transfers: { type: "n", default: 0 },
    escrow_claim: { type: "n", default: 0 },
    lantern_escrow: { type: "n", default: 0 },
    glass_shell: { type: "b", default: false },
    overload_used: { type: "b", default: false },
    no_fracture_drop: { type: "b", default: false },
    fracture_pending: { type: "b", default: false },
    eclipse_frame: { type: "b", default: false },
    cloak_until: { type: "n", nullable: true },
    harvest_disabled: { type: "b", default: false },
    weather_frozen: { type: "b", default: false },
    overnight_risk_hold: { type: "b", default: false },
    hazard_bonus: { type: "b", default: false },
    terminal_at: { type: "n", nullable: true },
    purchased_provenance: { type: "b", default: false },
    exhibition_only: { type: "b", default: false },
    bound: { type: "b", default: false },
    lantern_frame: { type: "b", default: false },
    redirect: { type: "wind", nullable: true },
    },
    unique: [{ columns: ["bed_id"], where: "state IN ('GROWING', 'LOCKED', 'COMMITTED')" }],
  }),
  plant_cells: table<PlantCellsRow>()({
    key: ["plant_id","bed_id"],
    columns: {
    plant_id: { type: "s", reference: ["plants", "id"] },
    bed_id: { type: "s", reference: ["beds", "id"] },
    released_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["bed_id"],"where":"released_at IS NULL"}],
  }),
  seed_inventory: table<SeedInventoryRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    species_id: { type: "s" },
    rarity: { type: "rarity" },
    kind: { type: "piece" },
    buy_price: { type: "n", default: 0 },
    growth_override_ms: { type: "n", nullable: true },
    weight_floor_grams: { type: 'i', nullable: true },
    provenance: { type: 'plant_provenance', default: 'ordinary' },
    purchased_entitlement: { type: "b", default: false },
    no_fracture_drop: { type: "b", default: false },
    bound: { type: "b", default: false },
    exhibition_only: { type: "b", default: false },
    source: { type: "s" },
    acquired_at: { type: "n" },
    redeemed_at: { type: "n", nullable: true },
    revoked_at: { type: "n", nullable: true },
    purchase_id: { type: "s", nullable: true, reference: ["purchases", "id"] },
    },
  }),
  item_inventory: table<ItemInventoryRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    item_id: { type: "s" },
    quantity: { type: "i", default: 1 },
    purchased_entitlement: { type: "b", default: false },
    no_fracture_drop: { type: "b", default: false },
    bound: { type: "b", default: false },
    source: { type: "s" },
    acquired_at: { type: "n" },
    redeemed_at: { type: "n", nullable: true },
    revoked_at: { type: "n", nullable: true },
    purchase_id: { type: "s", nullable: true, reference: ["purchases", "id"] },
    },
  }),
  trophies: table<TrophiesRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    plant_id: { type: "s", nullable: true, reference: ["plants", "id"] },
    species_id: { type: "s" },
    appraisal: { type: "n" },
    provenance: { type: "provenance" },
    tradeable: { type: "b", default: true },
    ladder_eligible: { type: "b", default: true },
    frame: { type: "s", nullable: true },
    discovery_name: { type: "s", nullable: true },
    created_at: { type: "n" },
    retired_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["plant_id"]}],
  }),
  weather_epochs: table<WeatherEpochsRow>()({
    key: ["id"],
    columns: {
    id: { type: "n" },
    starts_at: { type: "n" },
    epoch_seed: { type: "s" },
    weather: { type: "weather" },
    wind: { type: "wind" },
    season: { type: "season_rules", default: "S1" },
    inversion: { type: "reaction", nullable: true },
    },
    unique: [{"columns":["starts_at"]}],
    appendOnly: true,
  }),
  offline_queue: table<OfflineQueueRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    plant_id: { type: "s", reference: ["plants", "id"] },
    epoch_id: { type: "n", reference: ["weather_epochs", "id"] },
    position: { type: "i" },
    cell: { type: "i" },
    source: { type: "strike_source" },
    from_cell: { type: "i", nullable: true },
    weather: { type: "strike_weather" },
    },
    unique: [{"columns":["account_id","position"]}],
  }),
  armed_weather_cursor: table<ArmedWeatherCursorRow>()({
    key: ["id"],
    columns: {
      id: { type: "s" },
      epoch_id: { type: "n" },
      account_id: { type: "s", nullable: true },
      complete: { type: "b", default: false },
    },
  }),
  sync_cursors: table<SyncCursorsRow>()({
    key: ["account_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    last_epoch_id: { type: "n", nullable: true, reference: ["weather_epochs", "id"] },
    last_epoch_at: { type: "n", nullable: true },
    login_epoch_id: { type: "n", nullable: true, reference: ["weather_epochs", "id"] },
    login_cells: { type: "ints", default: [] },
    },
  }),
  bottle_state: table<BottleStateRow>()({
    key: ["account_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    last_bottled_day: { type: "n", nullable: true },
    weather: { type: "strike_weather", nullable: true },
    expires_at: { type: "n", nullable: true },
    },
  }),
  fracture_daily: table<FractureDailyRow>()({
    key: ["account_id","day"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    day: { type: "n" },
    seeds: { type: "i", default: 0 },
    },
  }),
  shop_epochs: table<ShopEpochsRow>()({
    key: ["id"],
    columns: {
    id: { type: "n" },
    starts_at: { type: "n" },
    expires_at: { type: "n" },
    },
    unique: [{"columns":["starts_at"]}],
  }),
  shop_slots: table<ShopSlotsRow>()({
    key: ["shop_epoch_id","slot_id"],
    columns: {
    shop_epoch_id: { type: "n", reference: ["shop_epochs", "id"] },
    slot_id: { type: "i" },
    species_id: { type: "s" },
    rarity: { type: "rarity" },
    kind: { type: "piece" },
    base_price: { type: "n" },
    },
  }),
  shop_purchases: table<ShopPurchasesRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    shop_epoch_id: { type: "n" },
    slot_id: { type: "i" },
    source: { type: "shop_source" },
    paid_suncoins: { type: "n" },
    seed_id: { type: "s", reference: ["seed_inventory", "id"] },
    purchased_at: { type: "n" },
    },
    unique: [{"columns":["account_id","shop_epoch_id","slot_id"]},{"columns":["seed_id"]}],
  }),
  bell_jar_reservations: table<BellJarReservationsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    shop_epoch_id: { type: "n" },
    slot_id: { type: "i" },
    locked_base_price: { type: "n" },
    reserved_at: { type: "n" },
    expires_at: { type: "n" },
    claimed_at: { type: "n", nullable: true },
    replaced_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["account_id","shop_epoch_id","slot_id"]}],
  }),
} as const;
