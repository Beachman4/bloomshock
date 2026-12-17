import { GACHA, HATCH_PROB_TABLE_VERSION, hatchRoster } from '@bloomshock/engine';
import { describe, expect, it } from 'vitest';
import { applyPostings, walletAccount } from '../src/services/wallet.js';
import type { WalletPosting } from '../src/services/wallet.js';
import { createHarness } from './support.js';

const price = GACHA.dewdropsPerPull;
const maxCopies = GACHA.fusionCopies[4];

for (const store of ['memory', 'pglite'] as const) describe('Hatchery on ' + store, () => {
  it('retargets within the batch and refunds unused mixed-ledger funding exactly once', async () => {
    const h = await createHarness({ store, overrides: { random: () => 0 } });
    try {
      const guest = await h.guest();
      const now = h.clock.now();
      const account = walletAccount(guest.accountId);
      const mythics = hatchRoster('launch').filter(id => id.startsWith('pet_m_'));
      const target = mythics[0]!;
      const next = mythics[1]!;
      const promo = price + price / 4;
      const purchased = price * 3;
      await h.store.transaction(async tx => {
        const grant: WalletPosting[] = [
          { account, currency: 'hatch_ticket', delta: 1 }, { account: 'system:test', currency: 'hatch_ticket', delta: -1 },
          { account, currency: 'dewdrops', subledger: 'promo', delta: promo },
          { account: 'system:test', currency: 'dewdrops', subledger: 'promo', delta: -promo },
          { account, currency: 'dewdrops', subledger: 'purchased', delta: purchased },
          { account: 'system:test', currency: 'dewdrops', subledger: 'purchased', delta: -purchased },
        ];
        await applyPostings(tx, { txId: 'gacha-funds', nowMs: now, reason: 'test' }, grant);
        for (const [index, id] of mythics.entries()) {
          await tx.insert('pets', { account_id: guest.accountId, rarity: 'mythic', pet_id: id,
            copies: index < 2 ? maxCopies - 1 : maxCopies, acquired_at: now });
        }
        await tx.insert('pity', { account_id: guest.accountId, c: 79, updated_at: now });
      });

      const disclosure = await h.authed(guest, { method: 'GET', url: '/v1/gacha/disclosures?target=' + target });
      expect(disclosure.statusCode, disclosure.body).toBe(200);
      expect(disclosure.json()).toMatchObject({
        rarityOdds: { mythic: 1 }, c: 79, n: 80, pullsToGuarantee: 1, target,
        localizedPrice: expect.any(String), refund: 'original_funding', pityCarriesOver: true,
      });
      const input = { target, count: 4, probTableVersion: HATCH_PROB_TABLE_VERSION, rosterVersion: 'launch' };
      const pull = (payload: object, key = 'batch-1') => h.authed(guest, {
        method: 'POST', url: '/v1/gacha/pull', payload, headers: { 'idempotency-key': key },
      });
      const result = await pull(input);
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).toMatchObject({ c: 0, bannerLocked: true,
        pulls: [
          { petId: target, stars: 5, funding: { tickets: 1, promo: 0, purchased: 0 } },
          { petId: next, stars: 5, funding: { tickets: 0, promo: price, purchased: 0 } },
          { refunded: true, funding: { tickets: 0, promo: price / 4, purchased: 3 * price / 4 } },
          { refunded: true, funding: { tickets: 0, promo: 0, purchased: price } },
        ], balances: { tickets: 0, promo: price / 4, purchased, dust: 0, essence: 0 },
      });
      const replay = await pull(input);
      expect(replay.statusCode, replay.body).toBe(200);
      expect(replay.json()).toEqual(result.json());
      expect((await pull({ ...input, count: 3 })).json()).toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } });
      expect((await pull(input, 'batch-2')).json()).toMatchObject({ error: { code: 'HATCH_LOCKED' } });
      const persisted = await h.store.read(tx => tx.find('hatch_receipts', { account_id: guest.accountId }));
      expect(persisted).toHaveLength(1);
      const ledger = await h.store.read(tx => tx.find('audit_ledger', { tx_id: persisted[0]!.tx_id, account_id: guest.accountId }));
      expect(ledger.filter(row => row.subledger === 'purchased').reduce((sum, row) => sum + row.delta, 0)).toBe(0);
      expect(ledger.filter(row => row.subledger === 'promo').reduce((sum, row) => sum + row.delta, 0)).toBe(-price);
    } finally { await h.close(); }
  }, 30_000);
});
