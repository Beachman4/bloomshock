import { legacyFromBalance, settleRaidForRollover } from '@bloomshock/engine';
import { seasonDurationMs } from '../config.js';
import { HttpError } from '../errors.js';
import type { PeriodicJob } from '../jobs.js';
import type { AppDeps } from '../runtime.js';
import type { Reader, SeasonsRow, Store, Transaction } from '../store/index.js';
import { catchUpSeasonalSupply } from './seasonal-supply.js';
import { applyPostings, suncoinGrant, walletAccount } from './wallet.js';
import type { WalletPosting } from './wallet.js';

export const seasonOneId = 'season-1';
const dayMs = 86_400_000;
const seasonRules = ['S1', 'S2', 'S3'] as const;

function seasonWindow(id: string, startsAt: number, rules: SeasonsRow['rules']) {
  return { id, starts_at: startsAt, resets_at: startsAt + seasonDurationMs, rules, inversion: 'conducted' as const,
    inversion_start_at: startsAt + 14 * dayMs, inversion_end_at: startsAt + 17 * dayMs };
}

export async function bootstrapSeasonOne(store: Store, now: number, configuredStart?: number) {
  return store.transaction(async tx => {
    const startsAt = configuredStart ?? now;
    const [existing] = await tx.find('seasons', { rules: 'S1' }, { orderBy: [['starts_at', 'asc']], limit: 1 });
    const season = existing ?? await tx.insertIfAbsent('seasons', seasonWindow(seasonOneId, startsAt, 'S1')) ??
      await tx.get('seasons', seasonOneId);
    if (!season) throw new Error('Season 1 could not be initialized');
    await tx.insertIfAbsent('auction_treasury', { season_id: season.id, balance: 0, seasonal_supply: 0, updated_at: now });
    return season;
  });
}

export async function currentSeason(tx: Reader, now: number) {
  const [season] = await tx.find('seasons', { settled_at: null }, {
    lte: { starts_at: now }, gt: { resets_at: now }, orderBy: [['starts_at', 'desc']], limit: 1,
  });
  if (season) {
    const prior = await tx.find('seasons', {}, { lte: { resets_at: now, starts_at: season.starts_at - 1 } });
    for (const archived of prior) {
      const [due] = await tx.find('auctions', { season_id: archived.id, status: 'open' }, { lte: { end_at: now }, limit: 1 });
      if (due) return undefined;
    }
  }
  return season;
}

export async function requireSeason(tx: Reader, now: number) {
  const season = await currentSeason(tx, now);
  if (!season) throw new HttpError(409, 'SEASON_UNAVAILABLE', 'There’s no season running right now.');
  return season;
}

async function settleStandings(tx: Transaction, season: SeasonsRow) {
  const { rankedGuildCup } = await import('./guild-cup.js');
  let rank = 0;
  let position = 0;
  let previous: number | undefined;
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const entries = await tx.championshipStandings(season.id, pageSize, offset);
    for (const entry of entries) {
      position++;
      if (entry.score !== previous) rank = position;
      previous = entry.score;
      await tx.update('championship_seasons', { season_id: season.id, account_id: entry.account_id }, { final_rank: rank });
    }
    if (entries.length < pageSize) break;
  }
  for (const entry of await rankedGuildCup(tx, season, season.resets_at)) {
    await tx.update('guild_cup_seasons', { season_id: season.id, guild_id: entry.guildId },
      { final_rank: entry.rank, final_member_count: entry.memberCount });
  }
}

async function settleEconomy(tx: Transaction, deps: AppDeps, season: SeasonsRow) {
  // These services also read seasons during their normal write paths.
  const [{ plantFromRow, savePlant }, { applyRaidResult, loadRaidSlice, lockRaidScope, settleFruitTerminal }] = await Promise.all([
    import('./plants.js'), import('./raid-state.js'),
  ]);
  const reset = season.resets_at;
  const timed = { ...deps, clock: { now: () => reset } };
  const eligible = await tx.find('accounts', {}, { lte: { created_at: reset - 1 } });
  const plants = await tx.find('plants', { terminal_at: null }, { lte: { planted_at: reset - 1 } });
  const { accounts } = await lockRaidScope(tx, eligible.map(row => row.id), plants.map(row => row.id));
  for (const plant of await tx.find('plants', { terminal_at: null }, { lte: { planted_at: reset - 1 } })) {
    const raids = await tx.find('raids', { plant_id: plant.id }, { lte: { commit_at: reset } });
    for (const raid of raids) {
      if (raid.state !== 'LOCKED' && raid.state !== 'COMMITTED') continue;
      const slice = await loadRaidSlice(tx, timed, [raid.attacker_id, raid.defender_id], [plant.id], reset, [raid.commit_at]);
      await applyRaidResult(tx, slice, settleRaidForRollover(slice, raid.id, reset), 'season.rollover.raid');
    }
    const live = (await tx.get('plants', plant.id))!;
    const { plantRow } = await settleFruitTerminal(tx, timed, { plantRow: live, terminal: 'harvest' });
    await savePlant(tx, plantRow, { ...plantFromRow(plantRow), terminal: 'harvest' }, { terminal_at: reset });
  }
  for (const { id } of eligible) {
    const account = accounts.get(id)!;
    const seeds = await tx.find('seed_inventory', { account_id: id, purchased_entitlement: false, redeemed_at: null,
      revoked_at: null, exhibition_only: false }, { lte: { acquired_at: reset - 1 }, orderBy: [['buy_price', 'desc']] });
    const proceeds = seeds.slice(0, 5).reduce((total, seed) => total + Math.floor(seed.buy_price / 2), 0);
    for (const seed of seeds) await tx.update('seed_inventory', seed.id, { revoked_at: reset });
    const wallet = (await tx.get('wallets', id))!;
    const originalBalance = wallet.suncoins + proceeds;
    const legacy = legacyFromBalance(originalBalance);
    await tx.insert('auction_dispute_balances', {
      season_id: season.id, account_id: id, original_balance: originalBalance, credited_legacy: legacy,
    });
    const postings: WalletPosting[] = [];
    if (proceeds) postings.push(...suncoinGrant(id, 'issuance:ordinary-seed-conversion', proceeds));
    if (originalBalance) postings.push(
      { account: walletAccount(id), currency: 'suncoins', delta: -originalBalance },
      { account: 'retired:season-rollover', currency: 'suncoins', delta: originalBalance },
    );
    if (legacy) postings.push(
      { account: 'issuance:season-legacy', currency: 'legacy', delta: -legacy },
      { account: walletAccount(id), currency: 'legacy', delta: legacy },
    );
    await applyPostings(tx, { txId: 'season-rollover:' + season.id + ':account:' + id,
      nowMs: reset - 1, reason: 'season.rollover' }, postings);
    for (const item of await tx.find('item_inventory', { account_id: id, item_id: 'speed_grow_fertilizer',
      purchased_entitlement: false, redeemed_at: null, revoked_at: null }, { lte: { acquired_at: reset - 1 } })) {
      await tx.update('item_inventory', item.id, { revoked_at: reset });
    }
    for (const jar of await tx.find('bell_jar_reservations', { account_id: id, claimed_at: null, replaced_at: null },
      { lte: { reserved_at: reset - 1 }, gt: { expires_at: reset } })) {
      await tx.update('bell_jar_reservations', jar.id, { expires_at: reset });
    }
    if ((await tx.get('bottle_state', id))?.weather) await tx.update('bottle_state', id, { weather: null, expires_at: null });
    if (account.season_pass_id === season.id) await tx.update('accounts', id, { season_pass_id: null });
  }
  for (const receipt of await tx.find('revenge_receipts', { expired_at: null, consumed_at: null }, { lte: { issued_at: reset } })) {
    await tx.update('revenge_receipts', receipt.id, { expired_at: reset });
  }
}

export async function rollDueSeasons(deps: AppDeps) {
  const now = deps.clock.now();
  for (;;) {
    const [due] = await deps.store.read(tx => tx.find('seasons', { settled_at: null }, {
      lte: { resets_at: now }, orderBy: [['resets_at', 'asc']], limit: 1,
    }));
    if (!due) return;
    const { settleDueListing } = await import('./auction.js');
    const auctions = await deps.store.read(tx => tx.find('auctions', { season_id: due.id, status: 'open' },
      { lte: { end_at: now } }));
    for (const listing of auctions) await settleDueListing(deps, listing.id);
    const settled = await deps.store.transaction(async tx => {
      const key = 'season-rollover';
      await tx.insertIfAbsent('service_locks', { name: key });
      await tx.get('service_locks', key, { forUpdate: true });
      const season = await tx.get('seasons', due.id);
      if (!season || season.settled_at !== null) return true;
      const [openAuction] = await tx.find('auctions', { season_id: season.id, status: 'open' }, { limit: 1 });
      if (openAuction) return false;
      await settleEconomy(tx, deps, season);
      await settleStandings(tx, season);
      const first = (await tx.get('seasons', seasonOneId)) ?? season;
      const reset = season.resets_at;
      const number = Math.floor((reset - first.starts_at) / seasonDurationMs) + 1;
      const [existing] = await tx.find('seasons', { starts_at: reset }, { limit: 1 });
      const next = existing ?? await tx.insert('seasons',
        seasonWindow('season-' + number, reset, seasonRules[(number - 1) % seasonRules.length]!));
      const nextTreasury = await tx.insertIfAbsent('auction_treasury', {
        season_id: next.id, balance: 0, seasonal_supply: 0, updated_at: reset,
      }) ?? await tx.get('auction_treasury', next.id, { forUpdate: true });
      const oldTreasury = await tx.get('auction_treasury', season.id, { forUpdate: true });
      if (oldTreasury) {
        await catchUpSeasonalSupply(tx, season, oldTreasury, reset);
        const headroom = Math.floor((nextTreasury?.seasonal_supply ?? 0) / 20) - (nextTreasury?.balance ?? 0);
        const carry = Math.min(Math.max(0, headroom), oldTreasury.balance);
        if (carry && nextTreasury) await tx.update('auction_treasury', next.id, { balance: nextTreasury.balance + carry });
        await tx.update('auction_treasury', season.id, { balance: 0, updated_at: reset });
        const retired = oldTreasury.balance - carry;
        if (retired) await applyPostings(tx, { txId: 'season-rollover:' + season.id + ':treasury', nowMs: reset,
          reason: 'season.rollover.treasury' }, [
          { account: 'auction:treasury', currency: 'suncoins', delta: -retired },
          { account: 'burn:auction', currency: 'suncoins', delta: retired },
        ]);
      }
      await tx.update('seasons', season.id, { settled_at: now });
      return true;
    });
    if (!settled) return;
  }
}

export const seasonJobs: readonly PeriodicJob[] = [
  { name: 'season-rollover', intervalMs: 1_000, run: rollDueSeasons },
];
