import { canonicalArtIdV1 } from '@bloomshock/engine';
import type { SpeciesArtId, StrikeWeather } from '@bloomshock/engine';
import type { AccountsRow, PlantsRow, Reader, Transaction } from '../store/index.js';

type Family = 'Signature' | 'Stormline' | 'Perfect' | 'Disaster';
type Recipe = readonly [id: string, family: Family, art: SpeciesArtId, ...sequence: StrikeWeather[]];

// Frozen launch predicates. IDs are permanent even if display names or artwork change.
const recipes: readonly Recipe[] = [
  ['b4f0c9b3b9ec91b8', 'Signature', 'brinewick', 'rain', 'lightning'],
  ['0f28a97bb67893d8', 'Signature', 'gutter_umbel', 'rain', 'frost'],
  ['4c6612e855519f12', 'Signature', 'rainspoon', 'frost', 'blood_moon'],
  ['ac3c9a7c42b2ec9e', 'Signature', 'sootlace_crozier', 'lightning', 'blood_moon'],
  ['dba063bbf8bb7fab', 'Signature', 'blackglass_thistle', 'rain', 'frost'],
  ['3dc12bac41599580', 'Signature', 'stormvein_orchid', 'rain', 'lightning'],
  ['899129f581b6e4aa', 'Signature', 'undertow_bell', 'blood_moon', 'aurora'],
  ['591ee2d6ddd56293', 'Signature', 'ferric_lantern', 'lightning', 'blood_moon'],
  ['6c1af09ff24dd972', 'Signature', 'red_maw', 'frost', 'blood_moon'],
  ['37c2ccd98604ad6b', 'Signature', 'fulmen_coil', 'rain', 'lightning'],
  ['5fbd1971d4055274', 'Signature', 'night_sail', 'blood_moon', 'aurora'],
  ['10ad5a176e4d27d0', 'Signature', 'pearlstorm', 'rain', 'frost'],
  ['077981f846446093', 'Stormline', 'brinewick', 'rain', 'lightning', 'blood_moon'],
  ['729d766a88fef8a5', 'Stormline', 'gutter_umbel', 'rain', 'frost', 'blood_moon'],
  ['a050368b27444c68', 'Stormline', 'rainspoon', 'frost', 'blood_moon', 'aurora'],
  ['e6dba39bf761eea5', 'Stormline', 'sootlace_crozier', 'lightning', 'blood_moon', 'aurora'],
  ['05ca37debbf24e04', 'Stormline', 'blackglass_thistle', 'aurora', 'rain', 'frost'],
  ['24c6a07b3b28fae8', 'Stormline', 'stormvein_orchid', 'blood_moon', 'rain', 'lightning'],
  ['0ca370ef3787f77f', 'Stormline', 'undertow_bell', 'rain', 'blood_moon', 'aurora'],
  ['5fa4b6c7ea3fa4fa', 'Stormline', 'ferric_lantern', 'frost', 'lightning', 'blood_moon'],
  ['d4b57a5760942803', 'Stormline', 'red_maw', 'lightning', 'frost', 'blood_moon'],
  ['686a47ffe74f0e64', 'Stormline', 'fulmen_coil', 'aurora', 'rain', 'lightning'],
  ['67c49cee427d184a', 'Stormline', 'night_sail', 'frost', 'blood_moon', 'aurora'],
  ['801b47c842dfee45', 'Stormline', 'starfruit_titan', 'rain', 'lightning', 'blood_moon'],
  ['8d8bfcb5954dc631', 'Perfect', 'brinewick', 'rain', 'lightning', 'blood_moon', 'aurora', 'frost'],
  ['c19f35ae4a8da191', 'Perfect', 'gutter_umbel', 'rain', 'frost', 'blood_moon', 'aurora', 'lightning'],
  ['926e46aab9c961e7', 'Perfect', 'blackglass_thistle', 'lightning', 'rain', 'frost', 'blood_moon', 'aurora'],
  ['12185e23ff520354', 'Perfect', 'stormvein_orchid', 'frost', 'rain', 'lightning', 'blood_moon', 'aurora'],
  ['f6be75aec9134510', 'Perfect', 'ferric_lantern', 'rain', 'lightning', 'blood_moon', 'aurora', 'frost'],
  ['989fbebcbf5fb729', 'Perfect', 'red_maw', 'rain', 'frost', 'blood_moon', 'aurora', 'lightning'],
  ['a25a37606d11e7d3', 'Perfect', 'pearlstorm', 'rain', 'frost', 'blood_moon', 'aurora', 'lightning'],
  ['dc52442924f6585a', 'Perfect', 'starfruit_titan', 'rain', 'lightning', 'blood_moon', 'aurora', 'frost'],
  ['311e23b0b3bc05cf', 'Disaster', 'brinewick', 'rain', 'lightning', 'frost'],
  ['3eaceb9d85feeed3', 'Disaster', 'rainspoon', 'aurora', 'frost', 'lightning'],
  ['7f5b64d8f26b0b06', 'Disaster', 'sootlace_crozier', 'blood_moon', 'lightning', 'rain'],
  ['0034a0a26ecc55b7', 'Disaster', 'undertow_bell', 'blood_moon', 'aurora', 'rain'],
  ['27773ba2b0570249', 'Disaster', 'ferric_lantern', 'lightning', 'blood_moon', 'frost'],
  ['4f96db6163745cd5', 'Disaster', 'red_maw', 'frost', 'blood_moon', 'lightning'],
  ['c47218909152596e', 'Disaster', 'fulmen_coil', 'rain', 'lightning', 'aurora'],
  ['985feaf1b15771f0', 'Disaster', 'night_sail', 'blood_moon', 'aurora', 'lightning'],
];
export const recipeIds = recipes.map(([id]) => id);

type Discovery = { account_id: string; plant_id: string; discovered_at: number };
type Batch = Map<string, Map<string, Discovery>>;
const pending = new WeakMap<Transaction, Batch>();

export function eligibleDiscoveryAccount(account: AccountsRow) {
  return !account.internal_test && !/^(internal|test)(?:$|[-_:])/i.test(account.cohort_id) &&
    account.deleted_at === null && account.ejected_at === null;
}

export function eligibleSpecimen(account: AccountsRow, row: PlantsRow) {
  return eligibleDiscoveryAccount(account) && row.account_id === account.id &&
    (row.kind === 'flora' || row.kind === 'titan') && !/^(ftue|tutorial|fixture)_/.test(row.species_id) &&
    !row.exhibition_only && row.provenance !== 'experiment';
}

// Only player harvests call this path. Automatic season settlement never enters it.
export function collectDiscovery(tx: Transaction, account: AccountsRow, row: PlantsRow, at: number,
  outcome: 'accepted' | 'harvest' | 'shattered' | 'intercepted', failedWeather?: StrikeWeather) {
  if (outcome === 'intercepted' || !eligibleSpecimen(account, row)) return;
  if (outcome === 'shattered' && (!failedWeather || row.state !== 'SHATTER' || row.glass_shell)) return;
  const sequence = outcome === 'shattered' && failedWeather ? [...row.strikes, failedWeather] : row.strikes;
  const art = canonicalArtIdV1(row.species_id, row.rarity);
  for (const [id, family, species, ...pattern] of recipes) {
    if (art !== species || sequence.length !== pattern.length || !pattern.every((w, i) => sequence[i] === w)) continue;
    if (outcome !== (family === 'Perfect' ? 'harvest' : family === 'Disaster' ? 'shattered' : 'accepted')) continue;
    const key = row.provenance === 'first_front' ? 'founding' : id;
    const batch = pending.get(tx) ?? new Map<string, Map<string, Discovery>>();
    const matches = batch.get(key) ?? new Map<string, Discovery>();
    if (!matches.has(account.id)) matches.set(account.id, { account_id: account.id, plant_id: row.id, discovered_at: at });
    batch.set(key, matches);
    pending.set(tx, batch);
  }
}

function serialLabel(serial: number) {
  return '#' + String(serial).padStart(4, '0');
}

// Runs once after all domain writes, before the shared outbox sequence lock.
export async function flushDiscoveries(tx: Transaction) {
  const batch = pending.get(tx);
  if (!batch) return [];
  pending.delete(tx);
  const events = [];
  for (const { account_id, discovered_at } of batch.get('founding')?.values() ?? []) {
    if (await tx.insertIfAbsent('founding_discoveries', { account_id, discovered_at })) {
      events.push({ at: discovered_at, event: { accountId: account_id, topic: 'garden.founding-discovery', payload: { badge: 'founding_discovery' } } });
    }
  }
  batch.delete('founding');
  for (const recipe_id of [...batch.keys()].sort()) {
    const counter = await tx.get('recipe_counters', recipe_id, { forUpdate: true });
    if (!counter) throw new Error('Missing launch recipe counter');
    let serial = counter.last_serial;
    for (const match of batch.get(recipe_id)!.values()) {
      const accountId = match.account_id;
      if (await tx.get('recipe_discoveries', { account_id: accountId, recipe_id })) continue;
      await tx.insert('recipe_discoveries', { ...match, recipe_id, serial: ++serial });
      events.push({ at: match.discovered_at, event: { accountId, topic: 'garden.discovery',
        payload: { recipeId: recipe_id, serial, label: serialLabel(serial), plantId: match.plant_id } } });
    }
    if (serial !== counter.last_serial) await tx.update('recipe_counters', recipe_id, { last_serial: serial });
  }
  return events;
}

export async function almanac(tx: Reader, account: AccountsRow) {
  const account_id = account.id;
  const earned = await tx.find('recipe_discoveries', { account_id }, { orderBy: [['discovered_at', 'desc']] });
  const owned = new Set(earned.map(row => row.recipe_id));
  const hints = [];
  for (const row of await tx.find('plants', { account_id, state: 'GROWING' })) {
    if (row.provenance !== 'ordinary' || !eligibleSpecimen(account, row) || row.strikes.length === 0) continue;
    const art = canonicalArtIdV1(row.species_id, row.rarity);
    const near = recipes.find(([id, family, species, ...pattern]) => !owned.has(id) && species === art &&
      family !== 'Disaster' && pattern.length === row.strikes.length + 1 && row.strikes.every((w, i) => pattern[i] === w));
    if (near) hints.push({ plantId: row.id, family: near[1], remainingStrikes: 1 });
    if (hints.length === 3) break;
  }
  return { foundingDiscovery: !!await tx.get('founding_discoveries', account_id), hints,
    discoveries: earned.map(row => ({ recipeId: row.recipe_id, serial: row.serial, label: serialLabel(row.serial),
      family: recipes.find(([id]) => id === row.recipe_id)?.[1], discoveredAtMs: row.discovered_at })) };
}
