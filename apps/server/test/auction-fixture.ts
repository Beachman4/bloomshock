import type { AppDeps } from '../src/runtime.js';
import type { Guest } from './support.js';

export function earnedTrophy(deps: AppDeps, seller: Guest) {
  return deps.store.transaction(tx => tx.insert('trophies', {
    id: deps.ids.next(), account_id: seller.accountId, species_id: 'sp_epic_01', appraisal: 2_500,
    provenance: 'earned', created_at: deps.clock.now(),
  }));
}

