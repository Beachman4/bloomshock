import { AUCTION } from './constants.js';
import { assertMoney, EngineError } from './errors.js';
import { disputeCredit } from './math.js';
import type { GenePattern, GeneVariant, LedgerPosting } from './types.js';

const minute = 60_000;
const hour = 60 * minute;
const week = 168 * hour;

function reject(message: string): never {
  throw new EngineError('INVALID_AUCTION_TRANSITION', message);
}

export interface AuctionAccount {
  readonly balance: number;
  readonly legacy: number;
  readonly createdAt: number;
  readonly activeDays: number;
  readonly harvests: number;
  readonly contracts: number;
}

export interface AuctionTrophy {
  readonly owner: string;
  readonly species: string;
  readonly appraisal: number;
  /** Non-genetic 1.00× appraisal used exclusively for NPC Collector valuation bands. */
  readonly baseAppraisal?: number;
  readonly gene?: GeneVariant;
  readonly genePattern?: GenePattern;
  readonly provenance: 'earned' | 'ineligible' | 'auction_purchase';
  readonly listingId?: string;
  readonly retired?: boolean;
}

export type AuctionBidder = { readonly kind: 'player' | 'npc'; readonly id: string };
interface Bid {
  readonly bidder: AuctionBidder;
  readonly max: number;
}

export interface AuctionListing {
  readonly id: string;
  readonly season: string;
  readonly trophyId: string;
  readonly seller: string;
  readonly reserve: number;
  readonly createdAt: number;
  readonly originalEndAt: number;
  readonly endAt: number;
  readonly status: 'open' | 'disputed' | 'sold' | 'unsold';
  readonly leader?: Bid;
  readonly price: number;
  readonly settledAt?: number;
}

export interface DisputeBalance {
  readonly originalBalance: number;
  readonly cumulativeReleased: number;
  readonly creditedLegacy: number;
}

export interface AuctionState {
  readonly season: string;
  readonly resetAt: number;
  readonly seasonalSupply: number;
  readonly treasury: number;
  readonly archivedTreasury?: Readonly<Record<string, number>>;
  readonly accounts: Readonly<Record<string, AuctionAccount>>;
  readonly trophies: Readonly<Record<string, AuctionTrophy>>;
  readonly listings: Readonly<Record<string, AuctionListing>>;
  readonly disputes: Readonly<Record<string, Readonly<Record<string, DisputeBalance>>>>;
}

export interface AuctionResult {
  readonly state: AuctionState;
  readonly postings: readonly LedgerPosting[];
}

export type NpcPriceBand = (species: string, appraisal: number) => { readonly min: number; readonly max: number } | undefined;

function player(state: AuctionState, id: string): AuctionAccount {
  return state.accounts[id] ?? reject('Unknown account.');
}

function eligible(account: AuctionAccount, now: number): boolean {
  return now - account.createdAt >= AUCTION.minAgeDays * 24 * hour &&
    account.activeDays >= AUCTION.minActiveDays && account.harvests >= AUCTION.minHarvests && account.contracts >= AUCTION.minContracts;
}

const treasury = 'auction:treasury';
const burn = 'burn:auction';
const wallet = (id: string) => `wallet:${id}`;
const escrow = (id: string) => `auction-escrow:${id}`;
const funding = (bidder: AuctionBidder) => bidder.kind === 'npc' ? treasury : wallet(bidder.id);

function post(postings: LedgerPosting[], from: string, to: string, amount: number): void {
  assertMoney(amount);
  if (amount) postings.push({ account: from, currency: 'suncoins', delta: -amount }, { account: to, currency: 'suncoins', delta: amount });
}

function adjust(state: AuctionState, bidder: AuctionBidder, delta: number): AuctionState {
  if (bidder.kind === 'npc') {
    const balance = state.treasury + delta;
    assertMoney(balance);
    return { ...state, treasury: balance };
  }
  const account = player(state, bidder.id);
  const balance = account.balance + delta;
  assertMoney(balance);
  return { ...state, accounts: { ...state.accounts, [bidder.id]: { ...account, balance } } };
}

export function capAuctionTreasury(state: AuctionState): AuctionResult {
  assertMoney(state.seasonalSupply);
  assertMoney(state.treasury);
  const committed = Object.values(state.listings).reduce((total, listing) =>
    total + ((listing.status === 'open' || listing.status === 'disputed') && listing.leader?.bidder.kind === 'npc' ? BigInt(listing.leader.max) : 0n), 0n);
  const liquidCap = BigInt(state.seasonalSupply) / 20n - committed;
  // A smaller season can exhaust the cap with escrow that stays frozen until adjudication.
  const excess = state.treasury - Number(liquidCap > 0n ? liquidCap : 0n);
  const postings: LedgerPosting[] = [];
  if (excess <= 0) return { state, postings };
  post(postings, treasury, burn, excess);
  return { state: { ...state, treasury: state.treasury - excess }, postings };
}

function updateListing(state: AuctionState, listing: AuctionListing): AuctionState {
  return { ...state, listings: { ...state.listings, [listing.id]: listing } };
}

export function auctionView(listing: AuctionListing) {
  return { id: listing.id, trophyId: listing.trophyId, reserve: listing.reserve,
    price: listing.price, endAt: listing.endAt, status: listing.status };
}

export interface ListAuction {
  readonly id: string;
  readonly seller: string;
  readonly trophyId: string;
  readonly reserve: number;
  readonly durationMs: number;
  readonly now: number;
}

export function listAuction(state: AuctionState, input: ListAuction): AuctionResult {
  const { id, seller, trophyId, reserve, durationMs, now } = input;
  assertMoney(reserve);
  const trophy = state.trophies[trophyId];
  if (!trophy || trophy.owner !== seller || trophy.listingId !== undefined || trophy.retired ||
      trophy.provenance !== 'earned' || state.listings[id] || !eligible(player(state, seller), now) ||
      now >= state.resetAt - AUCTION.closeMinutesBeforeReset * minute || !Number.isSafeInteger(durationMs) ||
      durationMs < 24 * hour || durationMs > 48 * hour ||
      Object.values(state.listings).filter(listing => listing.seller === seller && listing.createdAt > now - week).length >= 3) {
    reject('You can’t list this trophy right now.');
  }
  const fee = Math.max(1, Number((BigInt(reserve) + 49n) / 50n));
  const treasuryCredit = Math.floor(fee / 2);
  const price = reserve;
  const endAt = now + durationMs;
  const debited = adjust(state, { kind: 'player', id: seller }, -fee);
  const next = updateListing({ ...debited, treasury: state.treasury + treasuryCredit,
    trophies: { ...state.trophies, [trophyId]: { ...trophy, listingId: id } },
  }, { id, seller, trophyId, reserve, season: state.season, originalEndAt: endAt, endAt, createdAt: now, status: 'open', price });
  const postings: LedgerPosting[] = [];
  post(postings, wallet(seller), treasury, treasuryCredit);
  post(postings, wallet(seller), burn, fee - treasuryCredit);
  const capped = capAuctionTreasury(next);
  return { state: capped.state, postings: [...postings, ...capped.postings] };
}

function increment(amount: number): bigint {
  return (BigInt(amount) + 19n) / 20n || 1n;
}

export function bidAuction(state: AuctionState, id: string, bidder: AuctionBidder, max: number, now: number, band?: NpcPriceBand): AuctionResult {
  assertMoney(max);
  const listing = state.listings[id];
  if (!listing || listing.status !== 'open' || listing.season !== state.season || now < listing.createdAt ||
      now >= listing.endAt || max === 0 || bidder.id === listing.seller) reject('You can’t bid on this trophy.');
  if (bidder.kind === 'player') {
    const commitments = Object.values(state.listings).filter(other => other.id !== id && other.leader?.bidder.kind === 'player' &&
      other.leader.bidder.id === bidder.id && (other.status === 'open' || other.status === 'disputed' ||
        (other.status === 'sold' && (other.settledAt ?? -Infinity) > now - week)));
    if (!eligible(player(state, bidder.id), now) || commitments.length >= 5) reject('You can’t bid yet, or you’re at your limit of 5 wins a week.');
  } else {
    const trophy = state.trophies[listing.trophyId] ?? reject('Unknown trophy.');
    const allowed = band?.(trophy.species, trophy.baseAppraisal ?? trophy.appraisal);
    if (!allowed) reject('No NPC price band.');
    assertMoney(allowed.min);
    assertMoney(allowed.max);
    if (max < allowed.min || max > allowed.max || Math.max(listing.price, listing.reserve) < allowed.min) reject('Bid falls outside the NPC price band.');
  }
  const old = listing.leader;
  const same = old?.bidder.id === bidder.id && old.bidder.kind === bidder.kind;
  const minimum = same ? BigInt(old.max) + increment(old.max) :
    old ? BigInt(listing.price) + increment(listing.price) : BigInt(listing.reserve);
  if (BigInt(max) < minimum) reject('That bid is too low. Go higher.');
  const postings: LedgerPosting[] = [];
  let next = state;
  if (same) {
    next = adjust(next, bidder, old.max);
    post(postings, escrow(id), funding(bidder), old.max);
  }
  next = adjust(next, bidder, -max);
  post(postings, funding(bidder), escrow(id), max);
  const wins = same || !old || max > old.max;
  const leadingBid = wins ? { bidder, max } : old;
  if (old && !same) {
    const loser = wins ? old : { bidder, max };
    next = adjust(next, loser.bidder, loser.max);
    post(postings, escrow(id), funding(loser.bidder), loser.max);
  }
  const opposingMax = wins ? old?.max : max;
  const price = same || opposingMax === undefined ? listing.price :
    Number([BigInt(leadingBid.max), BigInt(opposingMax) + increment(opposingMax)].reduce((left, right) => left < right ? left : right));
  const endAt = same ? listing.endAt : Math.min(listing.originalEndAt + 10 * minute, Math.max(listing.endAt, now + 2 * minute));
  return { state: updateListing(next, { ...listing, leader: leadingBid, endAt, price }), postings };
}

export function freezeAuctionDispute(state: AuctionState, id: string): AuctionResult {
  const listing = state.listings[id];
  if (!listing || listing.status !== 'open' || !listing.leader) reject('No live escrow to dispute.');
  return { state: updateListing(state, { ...listing, status: 'disputed' }), postings: [] };
}

function releasePlayer(
  state: AuctionState, listing: AuctionListing, id: string, amount: number, postings: LedgerPosting[],
): AuctionState {
  if (!amount) return state;
  if (listing.season === state.season) {
    post(postings, escrow(listing.id), wallet(id), amount);
    return adjust(state, { kind: 'player', id }, amount);
  }
  const seasonDisputes = state.disputes[listing.season] ?? reject('Missing original-season dispute records.');
  const record = seasonDisputes[id] ?? reject('Missing original-season balance.');
  const cumulativeReleased = record.cumulativeReleased + amount;
  const credit = disputeCredit(record.originalBalance, cumulativeReleased, record.creditedLegacy);
  const account = player(state, id);
  const legacy = account.legacy + credit;
  assertMoney(legacy);
  post(postings, escrow(listing.id), 'retired:old-season-suncoins', amount);
  if (credit) postings.push(
    { account: 'issuance:dispute-legacy', currency: 'legacy', delta: -credit },
    { account: wallet(id), currency: 'legacy', delta: credit },
  );
  return {
    ...state,
    accounts: { ...state.accounts, [id]: { ...account, legacy } },
    disputes: { ...state.disputes, [listing.season]: { ...seasonDisputes,
      [id]: { ...record, cumulativeReleased, creditedLegacy: record.creditedLegacy + credit } } },
  };
}

export function settleAuction(state: AuctionState, id: string, now: number, adjudication?: 'honor' | 'void'): AuctionResult {
  const listing = state.listings[id];
  if (!listing || (adjudication ? listing.status !== 'disputed' : listing.status !== 'open' ||
      now < listing.endAt || listing.season !== state.season)) reject('Auction cannot settle.');
  const trophy = state.trophies[listing.trophyId];
  if (!trophy || trophy.listingId !== id) reject('Auction trophy is unavailable.');
  const { listingId: _listingId, ...unlocked } = trophy;
  const winner = listing.leader;
  const sold = !!winner && adjudication !== 'void';
  const price = sold ? listing.price : 0;
  const postings: LedgerPosting[] = [];
  let next = state;
  if (winner) {
    const refund = winner.max - price;
    if (winner.bidder.kind === 'player') next = releasePlayer(next, listing, winner.bidder.id, refund, postings);
    else {
      next = adjust(next, winner.bidder, refund);
      post(postings, escrow(id), treasury, refund);
    }
  }
  if (sold) {
    const seller = Number(BigInt(price) * 9n / 10n);
    const fee = price - seller;
    const treasuryCredit = Math.floor(fee / 2);
    next = releasePlayer(next, listing, listing.seller, seller, postings);
    if (listing.season === state.season) {
      next = { ...next, treasury: next.treasury + treasuryCredit };
      post(postings, escrow(id), treasury, treasuryCredit);
    } else if (treasuryCredit) {
      const archived = (next.archivedTreasury?.[listing.season] ?? 0) + treasuryCredit;
      assertMoney(archived);
      next = { ...next, archivedTreasury: { ...next.archivedTreasury, [listing.season]: archived } };
      post(postings, escrow(id), `auction:archived-treasury:${listing.season}`, treasuryCredit);
    }
    post(postings, escrow(id), burn, fee - treasuryCredit);
  }
  next = updateListing({ ...next, trophies: { ...next.trophies,
    [listing.trophyId]: sold ? { ...unlocked, owner: winner.bidder.id, provenance: 'auction_purchase', retired: winner.bidder.kind === 'npc' } : unlocked,
  } }, { ...listing, status: sold ? 'sold' : 'unsold', settledAt: adjudication ? now : listing.endAt });
  const capped = capAuctionTreasury(next);
  return { state: capped.state, postings: [...postings, ...capped.postings] };
}
