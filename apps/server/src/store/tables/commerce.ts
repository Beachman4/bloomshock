import type { AdPlacement, AdRewardStatus } from '@bloomshock/telemetry';
import { table } from './definition.js';
import type { AuctionStatus, DisputeDecision, Json, PetRarity, PurchaseStatus, PurchaseStore, Piece, Rarity, Roster } from './definition.js';

export interface PetsRow {
  account_id: string;
  pet_id: string;
  rarity: PetRarity;
  copies: number;
  acquired_at: number;
  equipped_slot: number | null;
}

export interface PityRow {
  account_id: string;
  roster_version: Roster;
  c: number;
  target_pet_id: string | null;
  updated_at: number;
}

export interface HatchReceiptsRow {
  id: string;
  account_id: string;
  idempotency_key: string;
  request: Json;
  pulls: Json;
  tx_id: string;
  created_at: number;
}

export interface AuctionsRow {
  id: string;
  season_id: string;
  trophy_id: string;
  seller_id: string;
  reserve: number;
  price: number;
  status: AuctionStatus;
  created_at: number;
  original_end_at: number;
  end_at: number;
  settled_at: number | null;
  buyer_id: string | null;
  npc_buyer_id: string | null;
  leader_bid_id: string | null;
}

export interface AuctionBidsRow {
  id: string;
  auction_id: string;
  bidder_id: string | null;
  npc_id: string | null;
  max_bid: number;
  created_at: number;
}

export interface AuctionEscrowRow {
  auction_id: string;
  bid_id: string;
  amount: number;
  frozen: boolean;
  reserved_at: number;
  released_at: number | null;
}

export interface AuctionTreasuryRow {
  season_id: string;
  balance: number;
  seasonal_supply: number;
  updated_at: number;
}

export interface AuctionDisputesRow {
  auction_id: string;
  opened_at: number;
  resolved_at: number | null;
  decision: DisputeDecision | null;
}

export interface AuctionDisputeBalancesRow {
  season_id: string;
  account_id: string;
  original_balance: number;
  cumulative_released: number;
  credited_legacy: number;
}

export interface RevenuecatEventsRow {
  id: string;
  account_id: string | null;
  event_type: string;
  payload: Json;
  received_at: number;
  processed_at: number | null;
}

export interface PurchasesRow {
  id: string;
  account_id: string;
  event_id: string | null;
  store: PurchaseStore;
  store_transaction_id: string;
  sku_id: string;
  season_id: string | null;
  item_id: string | null;
  purchase_scope: string | null;
  purchased_at: number;
  transferred_at: number | null;
  status: PurchaseStatus;
  purchased_dewdrops: number;
}

export interface RefundsRow {
  id: string;
  purchase_id: string;
  event_id: string;
  refunded_at: number;
  dewdrops_revoked: number;
  debt_recorded: number;
}

export interface EntitlementsRow {
  id: string;
  account_id: string;
  purchase_id: string | null;
  item_id: string;
  kind: string;
  quantity: number;
  granted_at: number;
  transferred_at: number | null;
  expires_at: number | null;
  redeemed_at: number | null;
  revoked_at: number | null;
  permanent: boolean;
}

export interface MailboxRow {
  id: string;
  account_id: string;
  entitlement_id: string;
  created_at: number;
  expires_at: number | null;
  claimed_at: number | null;
}

type RestockView = {
  shopEpochId: number; startsAtMs: number; expiresAtMs: number;
  slots: { slot: number; speciesId: string; rarity: Rarity; kind: Piece; price: number }[];
};

export type AdReward = { kind: 'suncoins'; amount: number; plant_id?: string }
  | { kind: 'growth_boost'; plant_id: string; reduction_ms: number }
  | { kind: 'item'; item_id: string; quantity: number }
  | { kind: 'restock_peek' }
  | { kind: 'shatter_seed'; plant_id: string }
  | { kind: 'raid_shield'; extension_ms: number };

export type AdRewardOutcome = Exclude<AdReward, { kind: 'growth_boost' | 'raid_shield' | 'restock_peek' | 'shatter_seed' }>
  | { kind: 'restock_peek'; stock: RestockView }
  | { kind: 'shatter_seed'; plant_id: string; seed_id: string; species_id: string }
  | { kind: 'growth_boost'; plant_id: string; previous_ready_at: number; ready_at: number }
  | { kind: 'raid_shield'; immunity_until: number };

export type AdSsvReceipt = {
  transaction_id: string;
  custom_data: { attempt_id: string; user_id: string };
  ad_network?: string;
  ad_unit?: string;
  key_id?: string;
  reward_amount?: string;
  reward_item?: string;
  timestamp?: string;
  user_id?: string;
};

export interface AdRewardAttemptsRow {
  attempt_id: string;
  user_id: string;
  placement: AdPlacement;
  ssv_transaction_id: string | null;
  status: AdRewardStatus;
  reward_payload: { intended: AdReward; actual: AdRewardOutcome | null };
  created_at: number;
  granted_at: number | null;
  client_completed_at: number | null;
  ssv_verified_at: number | null;
  ssv_receipt: AdSsvReceipt | null;
  player_notified_at: number | null;
}

export const commerceTables = {
  ad_reward_attempts: table<AdRewardAttemptsRow>()({
    key: ['attempt_id'],
    columns: {
      attempt_id: { type: 's' },
      user_id: { type: 's', reference: ['accounts', 'id'] },
      placement: { type: 'ad_placement' },
      ssv_transaction_id: { type: 's', nullable: true },
      status: { type: 'ad_reward_status', default: 'started' },
      reward_payload: { type: 'j' },
      created_at: { type: 'n' },
      granted_at: { type: 'n', nullable: true },
      client_completed_at: { type: 'n', nullable: true },
      ssv_verified_at: { type: 'n', nullable: true },
      ssv_receipt: { type: 'j', nullable: true },
      player_notified_at: { type: 'n', nullable: true },
    },
    unique: [{ columns: ['ssv_transaction_id'] }],
  }),
  pets: table<PetsRow>()({
    key: ["account_id","pet_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    pet_id: { type: "s" },
    rarity: { type: "pet_rarity" },
    copies: { type: "i" },
    acquired_at: { type: "n" },
    equipped_slot: { type: "i", nullable: true },
    },
    unique: [{"columns":["account_id","equipped_slot"]}],
  }),
  pity: table<PityRow>()({
    key: ["account_id"],
    columns: {
    account_id: { type: "s", reference: ["accounts", "id"] },
    roster_version: { type: "roster", default: "launch" },
    c: { type: "i", default: 0 },
    target_pet_id: { type: "s", nullable: true },
    updated_at: { type: "n" },
    },
  }),
  hatch_receipts: table<HatchReceiptsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    idempotency_key: { type: "s" },
    request: { type: "j" },
    pulls: { type: "j" },
    tx_id: { type: "s" },
    created_at: { type: "n" },
    },
    unique: [{"columns":["account_id","idempotency_key"]},{"columns":["tx_id"]}],
  }),
  auctions: table<AuctionsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    season_id: { type: "s", reference: ["seasons", "id"] },
    trophy_id: { type: "s", reference: ["trophies", "id"] },
    seller_id: { type: "s", reference: ["accounts", "id"] },
    reserve: { type: "n" },
    price: { type: "n", default: 0 },
    status: { type: "auction_status", default: "open" },
    created_at: { type: "n" },
    original_end_at: { type: "n" },
    end_at: { type: "n" },
    settled_at: { type: "n", nullable: true },
    buyer_id: { type: "s", nullable: true, reference: ["accounts", "id"] },
    npc_buyer_id: { type: "s", nullable: true },
    leader_bid_id: { type: "s", nullable: true, reference: ["auction_bids", "id"] },
    },
    unique: [{"columns":["trophy_id"],"where":"status IN ('open', 'disputed')"}],
  }),
  auction_bids: table<AuctionBidsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    auction_id: { type: "s", reference: ["auctions", "id"] },
    bidder_id: { type: "s", nullable: true, reference: ["accounts", "id"] },
    npc_id: { type: "s", nullable: true },
    max_bid: { type: "n" },
    created_at: { type: "n" },
    },
  }),
  auction_escrow: table<AuctionEscrowRow>()({
    key: ["auction_id","bid_id"],
    columns: {
    auction_id: { type: "s", reference: ["auctions", "id"] },
    bid_id: { type: "s", reference: ["auction_bids", "id"] },
    amount: { type: "n" },
    frozen: { type: "b", default: false },
    reserved_at: { type: "n" },
    released_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["auction_id"],"where":"released_at IS NULL"}],
  }),
  auction_treasury: table<AuctionTreasuryRow>()({
    key: ["season_id"],
    columns: {
    season_id: { type: "s", reference: ["seasons", "id"] },
    balance: { type: "n", default: 0 },
    seasonal_supply: { type: "n" },
    updated_at: { type: "n" },
    },
  }),
  auction_disputes: table<AuctionDisputesRow>()({
    key: ["auction_id"],
    columns: {
    auction_id: { type: "s", reference: ["auctions", "id"] },
    opened_at: { type: "n" },
    resolved_at: { type: "n", nullable: true },
    decision: { type: "dispute_decision", nullable: true },
    },
  }),
  auction_dispute_balances: table<AuctionDisputeBalancesRow>()({
    key: ["season_id","account_id"],
    columns: {
    season_id: { type: "s", reference: ["seasons", "id"] },
    account_id: { type: "s", reference: ["accounts", "id"] },
    original_balance: { type: "n" },
    cumulative_released: { type: "n", default: 0 },
    credited_legacy: { type: "n", default: 0 },
    },
  }),
  revenuecat_events: table<RevenuecatEventsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", nullable: true, reference: ["accounts", "id"] },
    event_type: { type: "s" },
    payload: { type: "j" },
    received_at: { type: "n" },
    processed_at: { type: "n", nullable: true },
    },
  }),
  purchases: table<PurchasesRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    event_id: { type: "s", nullable: true, reference: ["revenuecat_events", "id"] },
    store: { type: "purchase_store" },
    store_transaction_id: { type: "s" },
    sku_id: { type: "s" },
    season_id: { type: "s", nullable: true, reference: ["seasons", "id"] },
    item_id: { type: "s", nullable: true },
    purchase_scope: { type: "s", nullable: true },
    purchased_at: { type: "n" },
    transferred_at: { type: "n", nullable: true },
    status: { type: "purchase_status", default: "verified" },
    purchased_dewdrops: { type: "n", default: 0 },
    },
    unique: [{"columns":["store","store_transaction_id"]},{"columns":["account_id","purchase_scope"]}],
  }),
  refunds: table<RefundsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    purchase_id: { type: "s", reference: ["purchases", "id"] },
    event_id: { type: "s", reference: ["revenuecat_events", "id"] },
    refunded_at: { type: "n" },
    dewdrops_revoked: { type: "n", default: 0 },
    debt_recorded: { type: "n", default: 0 },
    },
    unique: [{"columns":["purchase_id"]},{"columns":["event_id"]}],
  }),
  entitlements: table<EntitlementsRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    purchase_id: { type: "s", nullable: true, reference: ["purchases", "id"] },
    item_id: { type: "s" },
    kind: { type: "s" },
    quantity: { type: "i", default: 1 },
    granted_at: { type: "n" },
    transferred_at: { type: "n", nullable: true },
    expires_at: { type: "n", nullable: true },
    redeemed_at: { type: "n", nullable: true },
    revoked_at: { type: "n", nullable: true },
    permanent: { type: "b", default: false },
    },
    unique: [{"columns":["purchase_id","item_id"]}],
  }),
  mailbox: table<MailboxRow>()({
    key: ["id"],
    columns: {
    id: { type: "s" },
    account_id: { type: "s", reference: ["accounts", "id"] },
    entitlement_id: { type: "s", reference: ["entitlements", "id"] },
    created_at: { type: "n" },
    expires_at: { type: "n", nullable: true },
    claimed_at: { type: "n", nullable: true },
    },
    unique: [{"columns":["entitlement_id"]}],
  }),
} as const;
