import {
  craftMythic, GACHA, hatchBannerLocked, hatchDisclosure, hatchRoster, HATCH_PROB_TABLE_VERSION, resolveHatch,
  starsForCopies, utcDay,
} from '@bloomshock/engine';
import type { HatchPosting, HatchRequest, HatchState, PetRarity } from '@bloomshock/engine';
import type { BalanceDelta, InAppEnvelope } from '@bloomshock/telemetry';
import { BlockList, isIP } from 'node:net';
import { assertAccountActive } from '../auth.js';
import { HttpError } from '../errors.js';
import type { Config } from '../config.js';
import { withIdempotency } from '../idempotency.js';
import type { AppDeps } from '../runtime.js';
import type { Reader, Transaction, WalletsRow } from '../store/index.js';
import { writeTelemetry } from '../telemetry.js';
import { applyPostings, lockEconomyAccounts } from './wallet.js';

const dayMs = 86_400_000;

async function loadHatch(tx: Reader, wallet: WalletsRow) {
  const [pity, pets] = await Promise.all([
    tx.get('pity', wallet.account_id), tx.find('pets', { account_id: wallet.account_id }),
  ]);
  const state: HatchState = {
    accountId: wallet.account_id, c: pity?.c ?? 0, rosterVersion: pity?.roster_version ?? 'launch',
    copies: Object.fromEntries(pets.map(pet => [pet.pet_id, pet.copies])),
    balances: { tickets: wallet.hatch_tickets, promo: wallet.dewdrops_promo, purchased: wallet.dewdrops_purchased,
      essence: wallet.essence, dust: wallet.dust },
  };
  return { state, pity };
}

function incompleteMythics(state: HatchState) {
  return hatchRoster(state.rosterVersion).filter(id => id.startsWith('pet_m_') &&
    (state.copies[id] ?? 0) < GACHA.fusionCopies[4]);
}

export function trustedGachaCountry(config: Config) {
  const proxies = new BlockList();
  for (const ip of config.gachaTrustedProxyIps) proxies.addAddress(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
  return (peer: string | undefined, country: string | string[] | undefined): string | undefined => {
    if (config.trustProxy !== 1 || !peer || !isIP(peer) ||
        !proxies.check(peer, isIP(peer) === 6 ? 'ipv6' : 'ipv4') || country === undefined) return;
    // A present but malformed proxy header must not fall back to an allowed market.
    return typeof country === 'string' && /^[A-Za-z]{2}$/.test(country) ? country.toUpperCase() : '';
  };
}

async function gachaRegion(deps: AppDeps, ip: string, trustedCountry?: string) {
  if (!deps.config.gachaRegions.length) return;
  return trustedCountry ?? await deps.resolveGachaRegion?.(ip).catch(() => '') ?? deps.config.gachaLaunchRegion;
}

function assertGachaRegion(deps: AppDeps, region: string | undefined) {
  if (!deps.config.gachaRegions.length) return;
  if (!region || !deps.config.gachaRegions.includes(region.toUpperCase())) {
    throw new HttpError(403, 'HATCH_REGION_UNAVAILABLE', 'The Hatchery isn’t available in your region.');
  }
}

export async function getDisclosures(deps: AppDeps, accountId: string, ip: string, target?: string, acceptLanguage?: string,
  trustedCountry?: string) {
  assertGachaRegion(deps, await gachaRegion(deps, ip, trustedCountry));
  let formatter: Intl.NumberFormat;
  try { formatter = new Intl.NumberFormat(acceptLanguage?.split(',')[0]?.split(';')[0]?.trim() || 'en'); }
  catch { formatter = new Intl.NumberFormat('en'); }
  const localizedPrice = formatter.format(GACHA.dewdropsPerPull) + ' 💧';
  return deps.store.read(async tx => {
    const wallet = await tx.get('wallets', accountId);
    if (!wallet) throw new HttpError(404, 'WALLET_NOT_FOUND', 'We couldn’t load your balance. Try again.');
    const { state, pity } = await loadHatch(tx, wallet);
    const targets = incompleteMythics(state);
    if (hatchBannerLocked(state)) return {
      locked: true, targets, rosterVersion: state.rosterVersion, probTableVersion: HATCH_PROB_TABLE_VERSION,
    };
    const remembered = pity?.target_pet_id;
    const selected = target ?? (remembered && targets.includes(remembered) ? remembered : targets[0]!);
    return { locked: false, targets, baseRarityOdds: GACHA.odds, pityRule: GACHA.pity,
      ...hatchDisclosure(state, selected, localizedPrice) };
  });
}

async function saveCopies(tx: Transaction, before: HatchState, after: HatchState,
  updated: ReadonlyMap<string, PetRarity>, now: number) {
  for (const [pet_id, rarity] of updated) {
    const prior = before.copies[pet_id] ?? 0;
    const copies = after.copies[pet_id] ?? 0;
    if (copies === prior) continue;
    const key = { account_id: before.accountId, pet_id };
    if (prior === 0) await tx.insert('pets', { ...key, rarity, copies, acquired_at: now });
    else await tx.update('pets', key, { copies });
  }
}

function accountDeltas(postings: readonly HatchPosting[], accountId: string): BalanceDelta[] {
  const deltas = new Map<string, BalanceDelta>();
  for (const entry of postings) {
    if (entry.account !== 'account:' + accountId) continue;
    const key = entry.currency === 'dewdrops' ? entry.currency + ':' + entry.subledger : entry.currency;
    const amount = (deltas.get(key)?.amount ?? 0) + entry.delta;
    if (entry.currency === 'dewdrops') {
      deltas.set(key, { currency: entry.currency, amount, ...(entry.subledger === undefined ? {} : { subledger: entry.subledger }) });
    } else deltas.set(key, { currency: entry.currency, amount });
  }
  return [...deltas.values()].filter(delta => delta.amount !== 0);
}

async function checkSpendLimit(tx: Transaction, deps: AppDeps, accountId: string, now: number, postings: readonly HatchPosting[]) {
  const cap = deps.config.gachaDailyPurchasedLimit;
  if (cap === undefined) return;
  const reserved = postings.reduce((sum, posting) => posting.account === 'account:' + accountId &&
    posting.currency === 'dewdrops' && posting.subledger === 'purchased' && posting.delta < 0 ? sum - posting.delta : sum, 0);
  if (reserved === 0) return;
  const dayStart = utcDay(now) * dayMs;
  const rows = await tx.find('audit_ledger', {
    account_id: accountId, currency: 'dewdrops', subledger: 'purchased', reason: 'hatch_pull',
  }, { gt: { created_at: dayStart - 1 } });
  const spent = rows.reduce((sum, row) => sum - row.delta, 0);
  if (spent + reserved > cap) throw new HttpError(409, 'HATCH_SPEND_LIMIT', 'That pull goes over your daily spending limit.');
}

// Other (unrestricted) ticket grants are consumed first. Remaining purchase grants are consumed oldest first.
async function consumePurchasedTickets(tx: Transaction, accountId: string, ticketsBefore: number, spent: number, now: number) {
  if (spent === 0) return;
  const grants = await tx.find('entitlements', {
    account_id: accountId, kind: 'hatch_tickets', revoked_at: null, redeemed_at: null,
  }, { forUpdate: true, orderBy: [['granted_at', 'asc']] });
  const attributed = grants.reduce((sum, grant) => sum + grant.quantity, 0);
  let remaining = spent - Math.max(0, ticketsBefore - attributed);
  for (const grant of grants) {
    if (remaining <= 0) break;
    const used = Math.min(remaining, grant.quantity);
    const patch = used === grant.quantity ? { redeemed_at: now } : { quantity: grant.quantity - used };
    await tx.update('entitlements', grant.id, patch);
    remaining -= used;
  }
}

export type PullInput = Omit<HatchRequest, 'accountId' | 'idempotencyKey'>;

export async function pullHatch(deps: AppDeps, accountId: string, key: string, input: PullInput, ip: string, trustedCountry?: string) {
  const region = await gachaRegion(deps, ip, trustedCountry);
  return deps.store.transaction(async tx => {
    const { accounts, wallets } = await lockEconomyAccounts(tx, [accountId]);
    const account = accounts.get(accountId)!;
    assertAccountActive(account);
    const now = deps.clock.now();
    return withIdempotency(tx, { accountId, scope: 'gacha.pull', key, body: input, nowMs: now }, async () => {
      assertGachaRegion(deps, region);
      const { state, pity } = await loadHatch(tx, wallets.get(accountId)!);
      const { state: after, receipt } = resolveHatch(state, { ...input, accountId, idempotencyKey: key }, [], deps.random);
      await checkSpendLimit(tx, deps, accountId, now, receipt.postings);
      const receiptId = deps.ids.next();
      const txId = deps.ids.next();
      await applyPostings(tx, { txId, nowMs: now, reason: 'hatch_pull' }, receipt.postings);
      await consumePurchasedTickets(tx, accountId, state.balances.tickets, state.balances.tickets - after.balances.tickets, now);
      const updates = new Map<string, PetRarity>();
      for (const pull of receipt.pulls) if (!pull.refunded) updates.set(pull.petId, pull.rarity);
      await saveCopies(tx, state, after, updates, now);
      const targets = incompleteMythics(after);
      const target_pet_id = targets.includes(input.target) ? input.target : targets[0] ?? null;
      if (pity) await tx.update('pity', accountId, { c: after.c, target_pet_id, updated_at: now });
      else await tx.insert('pity', { account_id: accountId, roster_version: after.rosterVersion, c: after.c, target_pet_id, updated_at: now });
      const pulls = receipt.pulls.map(pull => ({ ...pull, funding: { ...pull.funding } }));
      await tx.insert('hatch_receipts', {
        id: receiptId, account_id: accountId, idempotency_key: key, request: { ...input }, pulls, tx_id: txId, created_at: now,
      });
      const envelope: InAppEnvelope = {
        account_id: accountId, cohort_id: account.cohort_id, ts_ms: now, tx_id: txId,
        config_version: deps.config.configVersion, balance_delta: [],
      };
      const runningCopies = { ...state.copies };
      for (const pull of receipt.pulls) {
        if (pull.refunded) continue;
        await writeTelemetry(tx, deps.ids, 'app', {
          ...envelope, event: 'hatch_resolved', properties: { pet_id: pull.petId,
            prob_table_version: input.probTableVersion, active_roster_version: input.rosterVersion },
        });
        const owned = runningCopies[pull.petId] ?? 0;
        if (pull.stars > starsForCopies(owned) && owned > 0) {
          await writeTelemetry(tx, deps.ids, 'app', { ...envelope, event: 'pet_fused', properties: { pet_id: pull.petId, stars: pull.stars } });
        }
        runningCopies[pull.petId] = Math.min(owned + 1, GACHA.fusionCopies[4]);
      }
      await writeTelemetry(tx, deps.ids, 'app', {
        ...envelope, event: 'pity_updated', balance_delta: accountDeltas(receipt.postings, accountId), properties: { c: after.c },
      });
      return { status: 200, body: {
        receiptId, pulls, balances: { ...after.balances }, c: after.c, bannerLocked: hatchBannerLocked(after),
        target: target_pet_id,
        probTableVersion: input.probTableVersion, rosterVersion: input.rosterVersion,
      } };
    });
  });
}

export function craftHatchMythic(deps: AppDeps, accountId: string, key: string, target: string) {
  return deps.store.transaction(async tx => {
    const { accounts, wallets } = await lockEconomyAccounts(tx, [accountId]);
    const account = accounts.get(accountId)!;
    assertAccountActive(account);
    const now = deps.clock.now();
    return withIdempotency(tx, { accountId, scope: 'gacha.craft', key, body: { target }, nowMs: now }, async () => {
      const { state } = await loadHatch(tx, wallets.get(accountId)!);
      const result = craftMythic(state, target);
      const txId = deps.ids.next();
      await applyPostings(tx, { txId, nowMs: now, reason: 'mythic_craft' }, result.postings);
      await saveCopies(tx, state, result.state, new Map([[target, 'mythic']]), now);
      const prior = starsForCopies(state.copies[target] ?? 0);
      const stars = starsForCopies(result.state.copies[target]!);
      if (stars > prior && prior > 0) await writeTelemetry(tx, deps.ids, 'app', {
        account_id: accountId, cohort_id: account.cohort_id, ts_ms: now, tx_id: txId,
        config_version: deps.config.configVersion, balance_delta: accountDeltas(result.postings, accountId),
        event: 'pet_fused', properties: { pet_id: target, stars },
      });
      return { status: 200, body: { target, stars, essence: result.state.balances.essence, bannerLocked: hatchBannerLocked(result.state) } };
    });
  });
}

