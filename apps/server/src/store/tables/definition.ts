import { AD_PLACEMENTS, AD_REWARD_STATUSES } from '@bloomshock/telemetry';

export type Json = null | boolean | string | number | readonly Json[] | { readonly [key: string]: Json };
export type Currency = "suncoins" | "dewdrops" | "legacy" | "essence" | "dust" | "hatch_ticket" | "guild_voucher" | "appraisal" | "purchased_debt";
export type Subledger = "promo" | "purchased";
export type TelemetryFamily = "app" | "web";
export type ReplayKind = "harvest" | "shatter" | "raid" | "trap" | "daily_storm";
export type SeasonRules = "S1" | "S2" | "S3";
export type Reaction = "conducted" | "glasswort" | "overload" | "eclipse" | "black_ice" | "fracture" | "short_circuit";
export type Rarity = "common" | "rare" | "epic" | "mythic" | "prismatic";
export type Piece = "flora" | "titan" | "copper_reed" | "mist_fern" | "canopy";
export type PlantState = "GROWING" | "LOCKED" | "COMMITTED" | "HARVEST" | "SHATTER" | "PRESERVE" | "GRAFT";
export type Wind = "N" | "S" | "E" | "W";
export type Provenance = "earned" | "purchased" | "auction_purchase" | "exhibition" | "heirloom" | "ineligible";
export type Weather = "clear" | "rain" | "frost" | "lightning" | "blood_moon" | "aurora";
export type StrikeWeather = "rain" | "frost" | "lightning" | "blood_moon" | "aurora";
export type StrikeSource = "weather" | "fern" | "arc";
export type ShopSource = "live" | "bell_jar";
export type RowKind = "standard" | "starter" | "sister";
export type GuildRole = "member" | "officer" | "owner";
export type ReservationStatus = "reserved" | "active" | "fulfilled" | "expired" | "refunded" | "cancelled";
export type PushPlatform = "ios" | "android";
export type PushChannel = "prismatic_drops" | "bell_jar_catchup" | "weather_storms" | "guild_totems" | "raids_revenge";
export type PushStatus = "queued" | "sent" | "failed" | "suppressed";
export type ReportStatus = "open" | "resolved" | "dismissed";
export type RaidState = "LOCKED" | "COMMITTED" | "RESOLVED" | "CANCELLED";
export type CancelReason = "harvest" | "shatter" | "preserve" | "graft" | "shield";
export type ClaimState = "pending" | "paid" | "void";
export type Vine = "real" | "decoy" | "trap";
export type Medal = "Bronze" | "Silver" | "Gold" | "Storm" | "No Medal";
export type PetRarity = "common" | "rare" | "epic" | "mythic";
export type Roster = "launch" | "season2" | "season3" | "season4" | "year1";
export type AuctionStatus = "open" | "disputed" | "sold" | "unsold";
export type DisputeDecision = "honor" | "void";
export type PurchaseStore = "apple" | "google";
export type PurchaseStatus = "verified" | "refunded";
export type OAuthProvider = "google" | "apple";

export const enumValues = {
  currency: ["suncoins","dewdrops","legacy","essence","dust","hatch_ticket","guild_voucher","appraisal","purchased_debt"],
  subledger: ["promo","purchased"],
  telemetry_family: ["app","web"],
  replay_kind: ["harvest","shatter","raid","trap","daily_storm"],
  season_rules: ["S1","S2","S3"],
  reaction: ["conducted","glasswort","overload","eclipse","black_ice","fracture","short_circuit"],
  rarity: ["common","rare","epic","mythic","prismatic"],
  piece: ["flora","titan","copper_reed","mist_fern","canopy"],
  plant_state: ["GROWING","LOCKED","COMMITTED","HARVEST","SHATTER","PRESERVE","GRAFT"],
  plant_provenance: ['ordinary', 'first_front', 'experiment'],
  gene: ['half_moon', 'ghost'],
  gene_source: ['roll', 'day1_intro', 'mystery_bulb'],
  herbarium_terminal: ['harvest', 'preserve'],
  poll_prediction: ['survive', 'shatter'],
  wind: ["N","S","E","W"],
  provenance: ["earned","purchased","auction_purchase","exhibition","heirloom","ineligible"],
  weather: ["clear","rain","frost","lightning","blood_moon","aurora"],
  strike_weather: ["rain","frost","lightning","blood_moon","aurora"],
  strike_source: ["weather","fern","arc"],
  shop_source: ["live","bell_jar"],
  row_kind: ["standard","starter","sister"],
  guild_role: ["member","officer","owner"],
  reservation_status: ["reserved","active","fulfilled","expired","refunded","cancelled"],
  push_platform: ["ios","android"],
  push_channel: ["prismatic_drops","bell_jar_catchup","weather_storms","guild_totems","raids_revenge"],
  push_status: ["queued","sent","failed","suppressed"],
  report_status: ["open","resolved","dismissed"],
  account_deletion_status: ['received', 'verified', 'completed', 'rejected'],
  account_deletion_resolution: ['purged', 'ownership_unverified', 'account_not_found', 'withdrawn'],
  raid_state: ["LOCKED","COMMITTED","RESOLVED","CANCELLED"],
  cancel_reason: ["harvest","shatter","preserve","graft","shield"],
  claim_state: ["pending","paid","void"],
  vine: ["real","decoy","trap"],
  medal: ["Bronze","Silver","Gold","Storm","No Medal"],
  pet_rarity: ["common","rare","epic","mythic"],
  roster: ["launch","season2","season3","season4","year1"],
  auction_status: ["open","disputed","sold","unsold"],
  dispute_decision: ["honor","void"],
  purchase_store: ["apple","google"],
  purchase_status: ["verified","refunded"],
  replay_export_status: ["queued", "ready", "failed"],
  ad_placement: AD_PLACEMENTS,
  ad_reward_status: AD_REWARD_STATUSES,
  oauth_provider: ["google", "apple"],
} as const;

export interface Column {
  readonly type: 's' | 'n' | 'z' | 'q' | 'i' | 'b' | 'f' | 'j' | 'strikes' | 'ints' | keyof typeof enumValues;
  readonly nullable?: true;
  readonly default?: Json;
  readonly reference?: readonly [string, string];
}

export interface UniqueRule {
  readonly columns: readonly string[];
  readonly lowercase?: true;
  readonly where?: string;
}

export interface Definition {
  readonly key: readonly string[];
  readonly columns: Readonly<Record<string, Column>>;
  readonly unique?: readonly UniqueRule[];
  readonly appendOnly?: true;
}

export function table<Row>() {
  return <const T extends Definition & { key: readonly (keyof Row & string)[]; columns: Record<keyof Row, Column> }>(
    definition: T,
  ): T & { readonly row?: Row } => definition;
}
