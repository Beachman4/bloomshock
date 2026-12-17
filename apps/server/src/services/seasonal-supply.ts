import type { AppDeps } from '../runtime.js';
import type { AuctionTreasuryRow, SeasonsRow, Transaction } from '../store/index.js';

const pageSize = 500;

/** Call with the Treasury row locked. Queue rows survive backdating and concurrent commits. */
export async function catchUpSeasonalSupply(tx: Transaction, season: SeasonsRow, treasury: AuctionTreasuryRow,
  now: number, pageLimit = Infinity) {
  let issued = 0;
  for (let page = 0; page < pageLimit; page++) {
    const pending = await tx.find('pending_suncoin_issuance', {}, {
      gt: { created_at: season.starts_at - 1 }, lte: { created_at: season.resets_at - 1 },
      orderBy: [['created_at', 'asc'], ['ledger_id', 'asc']], limit: pageSize,
    });
    for (const row of pending) {
      issued += row.amount;
      await tx.delete('pending_suncoin_issuance', row.ledger_id);
    }
    if (pending.length < pageSize) break;
  }
  if (issued === 0) return treasury;
  return tx.update('auction_treasury', season.id, {
    seasonal_supply: treasury.seasonal_supply + issued, updated_at: now,
  });
}

export async function sweepSeasonalSupply(deps: AppDeps) {
  const now = deps.clock.now();
  const seasons = await deps.store.read(tx => tx.find('seasons', {}, { lte: { starts_at: now } }));
  for (const season of seasons) {
    await deps.store.transaction(async tx => {
      const treasury = await tx.get('auction_treasury', season.id, { forUpdate: true });
      if (treasury) await catchUpSeasonalSupply(tx, season, treasury, now, 1);
    });
  }
}
