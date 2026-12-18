import {
  AUCTION, auctionView, bidAuction, EngineError, freezeAuctionDispute, listAuction, settleAuction,
} from '@bloomshock/engine';
import type { AuctionBidder, AuctionListing, AuctionResult, AuctionState, AuctionTrophy, NpcPriceBand } from '@bloomshock/engine';
import { requireHandle } from '../auth.js';
import { HttpError } from '../errors.js';
import { deferEvent } from '../deferred-events.js';
import { provisional } from '../game-config.js';
import { withIdempotency } from '../idempotency.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import { StoreError } from '../store/index.js';
import type { AccountsRow, AuctionBidsRow, AuctionsRow, AuctionTreasuryRow, Reader, Transaction, TrophiesRow } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { isBlocked, publicHandle } from './moderation.js';
import { dayMs } from './raid-state.js';
import { catchUpSeasonalSupply, sweepSeasonalSupply } from './seasonal-supply.js';
import { currentSeason, requireSeason } from './seasons.js';
import { applyPostings, lockEconomyAccounts } from './wallet.js';

const rollingWeek = 7 * dayMs;
const npcCollector: AuctionBidder = { kind: 'npc', id: 'collector-house' };

function missing(): never {
  throw new HttpError(404, 'AUCTION_NOT_FOUND', 'This auction is gone.');
}

async function treasuryFor(tx: Transaction, seasonId: string) {
  const record = await tx.get('auction_treasury', seasonId, { forUpdate: true });
  if (!record) throw new HttpError(409, 'TREASURY_UNAVAILABLE', 'Auctions are closed right now.');
  return record;
}

async function leaderOf(tx: Reader, listing: AuctionsRow) {
  return listing.leader_bid_id === null ? undefined : await tx.get('auction_bids', listing.leader_bid_id);
}

function engineListing(row: AuctionsRow, leader?: AuctionBidsRow): AuctionListing {
  const bid: AuctionListing['leader'] = leader ? {
    max: leader.max_bid,
    bidder: leader.bidder_id !== null ? { kind: 'player', id: leader.bidder_id } : { kind: 'npc', id: leader.npc_id! },
  } : undefined;
  return {
    id: row.id, season: row.season_id, trophyId: row.trophy_id, seller: row.seller_id, reserve: row.reserve,
    createdAt: row.created_at, originalEndAt: row.original_end_at, endAt: row.end_at, status: row.status, price: row.price,
    ...(row.settled_at === null ? {} : { settledAt: row.settled_at }),
    ...(bid ? { leader: bid } : {}),
  };
}

/** NPC Collector valuation is strictly 1.00×: genes never raise the NPC price band. */
export function npcAppraisal(row: Pick<TrophiesRow, 'appraisal' | 'base_appraisal'>): number {
  return row.base_appraisal ?? row.appraisal;
}

function trophyView(row: TrophiesRow, listingId?: string): AuctionTrophy {
  return {
    owner: row.account_id, species: row.species_id, appraisal: row.appraisal, baseAppraisal: npcAppraisal(row),
    ...(row.gene ? { gene: row.gene } : {}), ...(row.gene_pattern !== null ? { genePattern: row.gene_pattern } : {}),
    provenance: row.provenance === 'earned' && row.tradeable ? 'earned' :
      row.provenance === 'auction_purchase' ? 'auction_purchase' : 'ineligible',
    retired: row.retired_at !== null,
    ...(listingId ? { listingId } : {}),
  };
}

async function loadAuctions(tx: Transaction, input: {
  now: number; accountIds: readonly string[]; trophy: TrophiesRow;
  listing?: AuctionsRow; listFor?: string; bidFor?: string; oldSeasonId?: string; settleInSeason?: string;
}) {
  const { now, accountIds, trophy, listing, listFor, bidFor, oldSeasonId } = input;
  const season = input.settleInSeason ? await tx.get('seasons', input.settleInSeason) : await requireSeason(tx, now);
  if (!season) throw new StoreError('missing');
  const treasury = await catchUpSeasonalSupply(tx, season, await treasuryFor(tx, season.id), now);
  const oldTreasury = oldSeasonId && oldSeasonId !== season.id ? await treasuryFor(tx, oldSeasonId) : undefined;
  const listings = new Map<string, AuctionListing>();
  async function add(row: AuctionsRow, leader?: AuctionBidsRow) {
    if (!listings.has(row.id)) listings.set(row.id, engineListing(row, leader ?? await leaderOf(tx, row)));
  }
  if (listing) await add(listing);
  if (listFor) {
    const [previous, locksOpen, locksDisputed] = await Promise.all([
      tx.find('auctions', { seller_id: listFor }, { gt: { created_at: now - rollingWeek } }),
      tx.find('auctions', { trophy_id: trophy.id, status: 'open' }, { limit: 1 }),
      tx.find('auctions', { trophy_id: trophy.id, status: 'disputed' }, { limit: 1 }),
    ]);
    for (const row of [...previous, ...locksOpen, ...locksDisputed]) await add(row);
  }
  if (bidFor) {
    const sold = await tx.find('auctions', { buyer_id: bidFor, status: 'sold' }, { gt: { settled_at: now - rollingWeek } });
    for (const row of sold) await add(row);
    for (const bid of await tx.find('auction_bids', { bidder_id: bidFor })) {
      if (listings.has(bid.auction_id)) continue;
      const row = await tx.get('auctions', bid.auction_id);
      if (row && row.leader_bid_id === bid.id && (row.status === 'open' || row.status === 'disputed')) await add(row, bid);
    }
  }
  // Open and frozen NPC maximums, including prior seasons, count toward the Treasury cap.
  for (const bid of await tx.find('auction_bids', {}, { gt: { npc_id: '' } })) {
    if (listings.has(bid.auction_id)) continue;
    const row = await tx.get('auctions', bid.auction_id);
    if (row && row.leader_bid_id === bid.id && (row.season_id === season.id || row.status === 'disputed') &&
        (row.status === 'open' || row.status === 'disputed')) await add(row, bid);
  }
  const accounts: Record<string, AuctionState['accounts'][string]> = Object.create(null);
  const balances: Record<string, AuctionState['disputes'][string][string]> = Object.create(null);
  for (const id of new Set(accountIds)) {
    const [account, wallet, dispute] = await Promise.all([
      tx.get('accounts', id), tx.get('wallets', id),
      oldTreasury ? tx.get('auction_dispute_balances', { season_id: oldTreasury.season_id, account_id: id }) : undefined,
    ]);
    if (!account || !wallet) throw new StoreError('missing');
    accounts[id] = {
      balance: wallet.suncoins, legacy: wallet.legacy, createdAt: account.created_at,
      activeDays: account.active_days, harvests: account.harvests, contracts: account.contracts,
    };
    if (dispute) balances[id] = {
      originalBalance: dispute.original_balance, cumulativeReleased: dispute.cumulative_released,
      creditedLegacy: dispute.credited_legacy,
    };
  }
  const linked = [...listings.values()].find(row => row.trophyId === trophy.id && (row.status === 'open' || row.status === 'disputed'));
  const state: AuctionState = {
    season: season.id, resetAt: season.resets_at, seasonalSupply: treasury.seasonal_supply, treasury: treasury.balance,
    accounts, trophies: { [trophy.id]: trophyView(trophy, linked?.id) }, listings: Object.fromEntries(listings),
    disputes: oldTreasury ? { [oldTreasury.season_id]: balances } : {},
    ...(oldTreasury ? { archivedTreasury: { [oldTreasury.season_id]: oldTreasury.balance } } : {}),
  };
  return { state, treasury, oldTreasury };
}

async function saveAuctionEconomy(tx: Transaction, deps: AppDeps, loaded: Awaited<ReturnType<typeof loadAuctions>>,
  result: AuctionResult, now: number, reason: string) {
  const txId = deps.ids.next();
  await applyPostings(tx, { txId, nowMs: now, reason }, result.postings);
  const saveTreasury = async (row: AuctionTreasuryRow, balance: number) => {
    if (row.balance !== balance) await tx.update('auction_treasury', row.season_id, { balance, updated_at: now });
  };
  await saveTreasury(loaded.treasury, result.state.treasury);
  if (loaded.oldTreasury) {
    const id = loaded.oldTreasury.season_id;
    await saveTreasury(loaded.oldTreasury, result.state.archivedTreasury![id]!);
    for (const [account_id, balance] of Object.entries(result.state.disputes[id]!)) {
      const before = loaded.state.disputes[id]![account_id];
      if (before === balance) continue;
      await tx.update('auction_dispute_balances', { season_id: id, account_id }, {
        cumulative_released: balance.cumulativeReleased, credited_legacy: balance.creditedLegacy,
      });
    }
  }
  return txId;
}

async function auctionTelemetry(tx: Transaction, deps: AppDeps, accountId: string, auctionId: string, txId: string,
  event: 'auction_escrowed' | 'auction_settled') {
  const account = await tx.get('accounts', accountId);
  if (!account) throw new StoreError('missing');
  await writeTelemetry(tx, deps.ids, 'app', {
    account_id: accountId, cohort_id: account.cohort_id, ts_ms: deps.clock.now(), config_version: deps.config.configVersion,
    tx_id: txId, event, properties: { auction_id: auctionId }, balance_delta: [],
  });
}

export async function offerAuction(deps: AppDeps, actor: AccountsRow, input: {
  trophyId: string; reserve: number; durationMs: number;
}, key: string) {
  requireHandle(actor);
  return deps.store.transaction(async tx => {
    await lockEconomyAccounts(tx, [actor.id]);
    const now = deps.clock.now();
    return withIdempotency(tx, { accountId: actor.id, scope: 'auction.list', key, body: input, nowMs: now }, async () => {
      const trophy = await tx.get('trophies', input.trophyId, { forUpdate: true });
      if (!trophy || trophy.account_id !== actor.id) missing();
      const loaded = await loadAuctions(tx, { now, accountIds: [actor.id], trophy, listFor: actor.id });
      const id = deps.ids.next();
      const result = listAuction(loaded.state, { id, seller: actor.id, now, ...input });
      const listing = result.state.listings[id]!;
      await tx.insert('auctions', {
        id, season_id: listing.season, trophy_id: trophy.id, seller_id: actor.id, reserve: listing.reserve,
        price: listing.price, created_at: now, original_end_at: listing.originalEndAt, end_at: listing.endAt,
      });
      await saveAuctionEconomy(tx, deps, loaded, result, now, 'auction.list');
      return { status: 200, body: auctionView(listing) };
    });
  });
}

async function lockListing(tx: Transaction, id: string, bidder?: AuctionBidder) {
  const read = await tx.get('auctions', id);
  if (!read) missing();
  const previous = await leaderOf(tx, read);
  const ids = [read.seller_id];
  if (previous?.bidder_id) ids.push(previous.bidder_id);
  if (bidder?.kind === 'player') ids.push(bidder.id);
  await lockEconomyAccounts(tx, ids);
  const listing = await tx.get('auctions', id, { forUpdate: true });
  if (!listing) missing();
  if (listing.leader_bid_id !== read.leader_bid_id) {
    throw Object.assign(new Error('Auction leader changed while acquiring account locks.'), { code: '40001' });
  }
  const trophy = await tx.get('trophies', listing.trophy_id);
  if (!trophy) throw new StoreError('missing');
  return { listing, trophy, previous, ids };
}

const priceBand: NpcPriceBand = (species, appraisal) =>
  /^sp_(?:common|rare|epic|mythic|prismatic)_\d+$/.test(species)
    ? provisional.npcBidBands.find(band => appraisal <= band.appraisalThrough) : undefined;

async function makeBid(tx: Transaction, deps: AppDeps, scope: Awaited<ReturnType<typeof lockListing>>, bidder: AuctionBidder, maxBid?: number) {
  const { listing, trophy, previous, ids } = scope;
  const now = deps.clock.now();
  if (bidder.kind === 'player' && await isBlocked(tx, bidder.id, listing.seller_id)) missing();
  const loaded = await loadAuctions(tx, {
    now, accountIds: ids, listing, trophy, ...(bidder.kind === 'player' ? { bidFor: bidder.id } : {}),
  });
  const band = priceBand(trophy.species_id, npcAppraisal(trophy));
  if (bidder.kind === 'npc' && (!band || previous?.npc_id === bidder.id)) {
    throw new HttpError(409, 'NPC_BID_UNAVAILABLE', 'Collectors aren’t bidding on this one.');
  }
  const max = maxBid ?? Math.min(loaded.state.treasury, band?.max ?? 0);
  const result = bidAuction(loaded.state, listing.id, bidder, max, now, priceBand);
  const after = result.state.listings[listing.id]!;
  const leaderChanged = after.leader !== loaded.state.listings[listing.id]!.leader;
  const id = deps.ids.next();
  await tx.insert('auction_bids', {
    id, auction_id: listing.id, bidder_id: bidder.kind === 'player' ? bidder.id : null,
    npc_id: bidder.kind === 'npc' ? bidder.id : null, max_bid: max, created_at: now,
  });
  if (leaderChanged && previous) {
    await tx.update('auction_escrow', { auction_id: listing.id, bid_id: previous.id }, { released_at: now });
  }
  await tx.insert('auction_escrow', {
    auction_id: listing.id, bid_id: id, amount: max, reserved_at: now, released_at: leaderChanged ? null : now,
  });
  await tx.update('auctions', listing.id, {
    leader_bid_id: leaderChanged ? id : listing.leader_bid_id, end_at: after.endAt, price: after.price,
  });
  const txId = await saveAuctionEconomy(tx, deps, loaded, result, now, 'auction.bid');
  await auctionTelemetry(tx, deps, bidder.kind === 'player' ? bidder.id : listing.seller_id, listing.id, txId, 'auction_escrowed');
  return auctionView(after);
}

export async function placeAuctionBid(deps: AppDeps, actor: AccountsRow, id: string, maxBid: number, key: string) {
  requireHandle(actor);
  return deps.store.transaction(async tx => {
    const bidder = { kind: 'player', id: actor.id } as const;
    const scope = await lockListing(tx, id, bidder);
    const now = deps.clock.now();
    return withIdempotency(tx, {
      accountId: actor.id, scope: 'auction.bid', key, body: { auctionId: id, maxBid }, nowMs: now,
    }, async () => ({ status: 200, body: await makeBid(tx, deps, scope, bidder, maxBid) }));
  });
}

export async function placeNpcBid(deps: AppDeps, id: string) {
  return deps.store.transaction(async tx => makeBid(tx, deps, await lockListing(tx, id, npcCollector), npcCollector));
}

export async function freezeListing(deps: AppDeps, id: string) {
  return deps.store.transaction(async tx => {
    const { listing, previous, trophy, ids } = await lockListing(tx, id);
    if (listing.status === 'disputed') return auctionView(engineListing(listing, previous));
    const now = deps.clock.now();
    const loaded = await loadAuctions(tx, { now, accountIds: ids, trophy, listing });
    const frozen = freezeAuctionDispute(loaded.state, id).state.listings[id]!;
    await tx.update('auctions', id, { status: frozen.status });
    await tx.update('auction_escrow', { auction_id: id, bid_id: previous!.id }, { frozen: true });
    await tx.insert('auction_disputes', { auction_id: id, opened_at: now });
    return auctionView(frozen);
  });
}

async function settleListing(deps: AppDeps, id: string, adjudication?: 'honor' | 'void', viewerId?: string) {
  return deps.store.transaction(async tx => {
    const { listing, trophy, previous, ids } = await lockListing(tx, id);
    if (viewerId && await isBlocked(tx, listing.seller_id, viewerId)) missing();
    if (listing.status === 'sold' || listing.status === 'unsold') return auctionView(engineListing(listing, previous));
    const now = deps.clock.now();
    const loaded = await loadAuctions(tx, {
      now, accountIds: ids, trophy, listing,
      ...(adjudication ? { oldSeasonId: listing.season_id } : { settleInSeason: listing.season_id }),
    });
    const result = settleAuction(loaded.state, id, now, adjudication);
    const settled = result.state.listings[id]!;
    const sold = settled.status === 'sold';
    const asset = result.state.trophies[trophy.id]!;
    await tx.update('auctions', id, {
      status: settled.status, settled_at: settled.settledAt!,
      buyer_id: sold ? previous?.bidder_id ?? null : null, npc_buyer_id: sold ? previous?.npc_id ?? null : null,
    });
    if (sold) await tx.update('trophies', trophy.id, {
      account_id: asset.retired ? trophy.account_id : asset.owner,
      provenance: asset.provenance, tradeable: false, retired_at: asset.retired ? settled.settledAt! : null,
    });
    if (previous) await tx.update('auction_escrow', { auction_id: id, bid_id: previous.id }, { frozen: false, released_at: now });
    if (adjudication) await tx.update('auction_disputes', id, { decision: adjudication, resolved_at: now });
    const txId = await saveAuctionEconomy(tx, deps, loaded, result, now, 'auction.settle');
    await auctionTelemetry(tx, deps, listing.seller_id, id, txId, 'auction_settled');
    for (const accountId of ids) {
      deferEvent(tx, deps.clock, { accountId, topic: 'auction.settled', payload: auctionView(settled) });
    }
    return auctionView(settled);
  });
}

export const settleDueListing = (deps: AppDeps, id: string, viewerId?: string) => settleListing(deps, id, undefined, viewerId);

/** Moderation and rollover workers may adjudicate frozen escrow. */
export const adjudicateListing = (deps: AppDeps, id: string, decision: 'honor' | 'void') => settleListing(deps, id, decision);

/** Victorian Naturalist provenance card fields stamped on every listing. */
export function provenanceCard(trophy: TrophiesRow) {
  return {
    speciesId: trophy.species_id, gene: trophy.gene, genePattern: trophy.gene_pattern,
    weightGrams: trophy.storms_survived >= 2 ? trophy.weight_grams : null, stormsSurvived: trophy.storms_survived,
    peakShatterPercent: trophy.peak_shatter_pp,
    cultivatedBy: trophy.cultivated_by, recordedAtMs: trophy.created_at, serial: trophy.serial,
  };
}

async function publicListing(tx: Reader, row: AuctionsRow, viewer: string, known?: TrophiesRow) {
  const trophy = known ?? await tx.get('trophies', row.trophy_id);
  if (!trophy) throw new StoreError('missing');
  return {
    ...auctionView(engineListing(row)), trophy: {
      speciesId: trophy.species_id, appraisal: trophy.appraisal, frame: trophy.frame,
      gene: trophy.gene, genePattern: trophy.gene_pattern,
    },
    provenance: provenanceCard(trophy),
    sellerHandle: await publicHandle(tx, row.seller_id, viewer),
  };
}

export type AuctionGeneFilter = 'half_moon' | 'ghost';

export async function browseAuctions(deps: AppDeps, actor: AccountsRow, gene?: AuctionGeneFilter) {
  return deps.store.read(async tx => {
    const now = deps.clock.now();
    const rows = await tx.find('auctions', { status: 'open' }, { gt: { end_at: now }, orderBy: [['end_at', 'asc']], limit: 100 });
    const result = [];
    for (const row of rows) {
      if (await isBlocked(tx, actor.id, row.seller_id)) continue;
      const trophy = await tx.get('trophies', row.trophy_id);
      if (!trophy || (gene && trophy.gene !== gene)) continue;
      result.push(await publicListing(tx, row, actor.id, trophy));
    }
    return { listings: result, ...(gene ? { gene } : {}) };
  });
}

export async function auctionDetail(deps: AppDeps, actor: AccountsRow, id: string) {
  const row = await deps.store.read(tx => tx.get('auctions', id));
  if (!row) missing();
  if (row.status === 'open' && row.end_at <= deps.clock.now()) {
    await settleDueListing(deps, id, actor.id);
  }
  return deps.store.read(async tx => {
    const live = await tx.get('auctions', id);
    if (!live || await isBlocked(tx, actor.id, live.seller_id)) missing();
    return publicListing(tx, live, actor.id);
  });
}

async function sweepAuctions(deps: AppDeps) {
  const now = deps.clock.now();
  const candidates = await deps.store.read(async tx => {
    const due = await tx.find('auctions', { status: 'open' }, { lte: { end_at: now }, orderBy: [['end_at', 'asc']], limit: 100 });
    if (due.length === 100) return due;
    const season = await currentSeason(tx, now);
    const open = season ? await tx.find('auctions', { season_id: season.id, status: 'open', leader_bid_id: null }, {
      gt: { end_at: now }, orderBy: [['end_at', 'asc']], limit: 100 - due.length,
    }) : [];
    return [...due, ...open];
  });
  for (const row of candidates) {
    try {
      if (row.end_at <= now) await settleDueListing(deps, row.id);
      else if (row.leader_bid_id === null) await placeNpcBid(deps, row.id);
    } catch (error) {
      if (!(error instanceof EngineError && error.code === 'INVALID_AUCTION_TRANSITION') &&
          !(error instanceof HttpError && ['NPC_BID_UNAVAILABLE', 'TREASURY_UNAVAILABLE'].includes(error.code))) throw error;
    }
  }
}

export const auctionJobs: readonly PeriodicJob[] = [
  { name: 'auction-sweep', intervalMs: AUCTION.antiSnipeMinutes * 5_000, run: sweepAuctions },
  { name: 'auction-seasonal-supply', intervalMs: 5_000, run: sweepSeasonalSupply },
];

