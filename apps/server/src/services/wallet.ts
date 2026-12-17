import type { HatchPosting, LedgerPosting } from '@bloomshock/engine';
import { StoreError } from '../store/index.js';
import type { AccountsRow, Transaction, WalletsRow } from '../store/index.js';

export type WalletPosting = HatchPosting | {
  readonly account: string;
  readonly currency: 'purchased_debt' | 'guild_voucher';
  readonly delta: number;
};

export interface PostingBatch {
  readonly txId: string;
  readonly nowMs: number;
  readonly reason: string;
}

type Balance = Exclude<keyof WalletsRow, 'account_id'>;

const balanceColumn = {
  suncoins: 'suncoins',
  legacy: 'legacy',
  essence: 'essence',
  dust: 'dust',
  hatch_ticket: 'hatch_tickets',
  purchased_debt: 'purchased_debt',
} as const satisfies Partial<Record<WalletPosting['currency'], Balance>>;

export const walletAccount = (accountId: string): string => 'wallet:' + accountId;

export function suncoinGrant(accountId: string, source: string, amount: number): readonly LedgerPosting[] {
  return [
    { account: source, currency: 'suncoins', delta: -amount },
    { account: walletAccount(accountId), currency: 'suncoins', delta: amount },
  ];
}

export async function lockAccounts(tx: Transaction, ids: Iterable<string>): Promise<ReadonlyMap<string, AccountsRow>> {
  const accounts = new Map<string, AccountsRow>();
  for (const id of [...new Set(ids)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    const row = await tx.get('accounts', id, { forUpdate: true });
    if (!row) throw new StoreError('missing');
    accounts.set(id, row);
  }
  return accounts;
}

/** Acquire this before locking beds, plants, raids, auctions or guilds in a wallet transaction. */
export async function lockEconomyAccounts(tx: Transaction, ids: Iterable<string>): Promise<{
  accounts: ReadonlyMap<string, AccountsRow>;
  wallets: ReadonlyMap<string, WalletsRow>;
}> {
  const accounts = await lockAccounts(tx, ids);
  const wallets = new Map<string, WalletsRow>();
  for (const id of accounts.keys()) {
    const wallet = await tx.get('wallets', id, { forUpdate: true });
    if (!wallet) throw new StoreError('missing');
    wallets.set(id, wallet);
  }
  return { accounts, wallets };
}

function walletOwner(account: string): string | null {
  const match = /^(?:wallet|account):(.*)$/.exec(account);
  if (!match) return null;
  if (!match[1]?.trim()) throw new StoreError('constraint');
  return match[1];
}

/** Validate the whole batch before applying wallet deltas and writing the original ledger legs. */
export async function applyPostings(tx: Transaction, batch: PostingBatch, postings: readonly WalletPosting[]): Promise<void> {
  const sums = new Map<WalletPosting['currency'], bigint>();
  const changes = new Map<string, Map<Balance, bigint>>();
  const entries = postings.map((posting, posting_index) => {
    if (!posting.account.trim() || !Number.isSafeInteger(posting.delta)) throw new StoreError('constraint');
    const subledger = 'subledger' in posting ? posting.subledger ?? null : null;
    if ((posting.currency === 'dewdrops') !== (subledger !== null)) throw new StoreError('constraint');
    const account_id = walletOwner(posting.account);
    const delta = BigInt(posting.delta);
    sums.set(posting.currency, (sums.get(posting.currency) ?? 0n) + delta);
    if (account_id !== null) {
      if (posting.currency === 'appraisal' || posting.currency === 'guild_voucher') throw new StoreError('constraint');
      const balance = posting.currency === 'dewdrops'
        ? (subledger === 'promo' ? 'dewdrops_promo' : 'dewdrops_purchased') : balanceColumn[posting.currency];
      const walletChanges = changes.get(account_id) ?? new Map<Balance, bigint>();
      walletChanges.set(balance, (walletChanges.get(balance) ?? 0n) + delta);
      changes.set(account_id, walletChanges);
    }
    return {
      id: batch.txId + ':' + posting_index, tx_id: batch.txId, posting_index, account: posting.account, account_id,
      currency: posting.currency, subledger, delta: posting.delta, created_at: batch.nowMs, reason: batch.reason,
    };
  });
  if ([...sums.values()].some(value => value !== 0n)) throw new StoreError('constraint');
  if (!entries.length) return;
  const { wallets } = await lockEconomyAccounts(tx, changes.keys());
  const patches = new Map<string, Partial<Record<Balance, number>>>();
  for (const [id, wallet] of wallets) {
    const patch: Partial<Record<Balance, number>> = {};
    for (const [column, delta] of changes.get(id)!) {
      const next = BigInt(wallet[column]) + delta;
      if (next < 0n || next > BigInt(Number.MAX_SAFE_INTEGER)) throw new StoreError('constraint');
      patch[column] = Number(next);
    }
    patches.set(id, patch);
  }
  for (const entry of entries) await tx.insert('audit_ledger', entry);
  for (const [id, patch] of patches) await tx.update('wallets', id, patch);
}
