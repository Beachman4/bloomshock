import { selectStormRack, STORM_RACK, utcDay } from '@bloomshock/engine';
import { HttpError } from '../errors.js';
import type { AppDeps } from '../runtime.js';
import type { AccountsRow, Reader, StormRacksRow, Transaction } from '../store/index.js';
import { checkJar, firstFrontActive, type JarInput } from './first-front.js';
import { presenceSince, wasOnline } from './presence.js';
import { ensureWeatherEpoch, weatherEpochMs } from './weather.js';

export type RackInput = JarInput & { day: number; rackNumber: number };

function rackView(row: StormRacksRow) {
  return {
    day: row.day, rackNumber: row.rack_number, handRevision: row.hand_revision,
    jars: row.jars.slice(row.hand_revision),
  };
}

export async function availableRacks(tx: Reader, accountId: string, now: number) {
  const rows = await tx.find('storm_racks', { account_id: accountId, day: utcDay(now) }, {
    orderBy: [['rack_number', 'asc']],
  });
  return rows.filter(row => row.hand_revision < row.jars.length).map(rackView);
}

/** The account lock protects both this reservation and the replay cursor. Include
 * missed weather even when the player left the garden empty or still growing. */
export async function reserveStormRack(tx: Transaction, deps: AppDeps, account: AccountsRow, now: number,
  first: number, last: number): Promise<ReadonlySet<number>> {
  const none = new Set<number>();
  if (last - first + 1 < STORM_RACK.minJars) return none;
  const tutorial = await tx.get('ftue_entitlements', account.id);
  if (!tutorial) return none;
  // First Front owns the jar UI. Leave missed epochs to ordinary weather until the player can see any new rack.
  if (firstFrontActive(await tx.get('first_front', account.id), now)) return none;
  const start = Math.max(first, Math.floor(tutorial.claimed_at / weatherEpochMs) + 1);
  if (last - start + 1 < STORM_RACK.minJars) return none;
  const key = { account_id: account.id, day: utcDay(now) };
  const racks = await tx.find('storm_racks', key);
  // Further pages of the same absence cannot award another rack.
  if (racks.length >= STORM_RACK.racksPerUtcDay || racks.some(row => row.created_at >= start * weatherEpochMs)) return none;
  const intervals = await presenceSince(tx, account.id, start * weatherEpochMs);
  const missed = [];
  for (let id = start; id <= last && missed.length < STORM_RACK.maxJars; id++) {
    if (wasOnline(account, intervals, id * weatherEpochMs)) continue;
    const { weather, wind } = await ensureWeatherEpoch(tx, deps, id);
    if (weather !== 'clear') missed.push({ id, storm: { weather, wind } });
  }
  const selected = selectStormRack(missed, now - account.created_at, racks.length);
  if (!selected) return none;
  await tx.insert('storm_racks', {
    ...key, rack_number: racks.length + 1, created_at: now, epoch_ids: selected.epochIds, jars: selected.jars,
  });
  return new Set(selected.epochIds);
}

export async function drawStormRack(tx: Transaction, accountId: string, input: RackInput, now: number) {
  const key = { account_id: accountId, day: input.day, rack_number: input.rackNumber };
  const row = await tx.get('storm_racks', key, { forUpdate: true });
  if (!row || row.day !== utcDay(now)) throw new HttpError(409, 'RACK_UNAVAILABLE', 'That rack is unavailable.');
  const revision = row.hand_revision;
  checkJar(input, revision, row.jars.length - revision);
  // Move the chosen pair to the consumed prefix. Keep the audit history and
  // the relative order of all remaining jars, including duplicate weather.
  function consume<T>(source: readonly T[]) {
    const copy = [...source];
    const selected = copy.splice(revision + input.jarIndex, 1)[0]!;
    copy.splice(revision, 0, selected);
    return copy;
  }
  const jars = consume(row.jars);
  const epoch_ids = consume(row.epoch_ids);
  const updated = await tx.update('storm_racks', key, { jars, epoch_ids, hand_revision: revision + 1 });
  return {
    weather: jars[revision]!, provenance: 'ordinary' as const, identity: ['storm_rack', row.day, row.rack_number, revision],
    view: { stormRack: rackView(updated) },
  };
}
