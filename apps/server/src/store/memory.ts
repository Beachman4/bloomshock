import { createHash } from 'node:crypto';
import { FIRST_FRONT, STORM_RACK } from '@bloomshock/engine';
import { recipeIds } from '../services/discoveries.js';
import { flushEvents } from '../deferred-events.js';
import { discardPostHog, flushPostHog, posthogForStore } from '../services/posthog.js';
import type { PostHogClient } from '../services/posthog.js';
import { StoreError } from './errors.js';
import type { FindOptions, LockOptions, Reader, Store, Transaction } from './index.js';
import { asData, assertPatch, decode, entries, keyData, ordering } from './operations.js';
import type { Data } from './operations.js';
import { enumValues } from './tables/definition.js';
import type { Column, UniqueRule } from './tables/definition.js';
import { definition, tables } from './tables/index.js';
import type { InsertRow, Key, Row, RowPatch, TableName } from './tables/index.js';

type Rows = Map<string, Data>;
type Database = Map<TableName, Rows>;
const names = Object.keys(tables) as TableName[];

function primaryKey(table: TableName, row: Data): string {
  return JSON.stringify(definition(table).key.map(key => row[key]));
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return Buffer.compare(Buffer.from(String(a)), Buffer.from(String(b)));
}

function matching(row: Data, where: [string, unknown][], test: (a: unknown, b: unknown) => boolean): boolean {
  return where.every(([column, value]) => test(row[column], value));
}

function isValid(column: Column, value: unknown): boolean {
  if (value === null) return !!column.nullable;
  switch (column.type) {
    case 'n':
    case 'q':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    case 'z':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'i':
      return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
    case 's':
      return typeof value === 'string';
    case 'b':
      return typeof value === 'boolean';
    case 'f':
      return typeof value === 'number' && Number.isFinite(value);
    case 'j':
      return value !== undefined;
    case 'ints':
      return Array.isArray(value) && value.every(item => typeof item === 'number' && Number.isInteger(item));
    case 'strikes':
      return Array.isArray(value) && value.every(item => enumValues.strike_weather.some(weather => weather === item));
    default:
      return enumValues[column.type].some(member => member === value);
  }
}

// Partial uniqueness predicates use the same restricted syntax as the registry declarations.
function inScope(row: Data, rule: UniqueRule): boolean {
  if (!rule.where) return true;
  return rule.where.split(' AND ').every(clause => {
    const [column, operator, ...tail] = clause.split(' ');
    const value = row[column!];
    if (operator === undefined) return value === true;
    if (operator === 'IS') return value === null;
    if (operator === '=') return tail.join(' ') === "'" + String(value) + "'";
    if (operator === 'IN') return tail.join(' ').slice(1, -1).split(', ').includes("'" + String(value) + "'");
    throw new Error('Unsupported unique-index predicate: ' + clause);
  });
}

function sharesUnique(row: Data, other: Data, rule: UniqueRule): boolean {
  return inScope(row, rule) && inScope(other, rule) && rule.columns.every(column => {
    const value = row[column];
    const otherValue = other[column];
    if (value === null || otherValue === null) return false;
    return rule.lowercase ? String(value).toLowerCase() === String(otherValue).toLowerCase() : same(value, otherValue);
  });
}

function range(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && value >= min && value <= max;
}

function jsonObject(value: unknown): value is Data {
  if (value === null || typeof value !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function adAttemptChecks(row: Data): boolean {
  const { status, reward_payload, created_at, client_completed_at, ssv_transaction_id,
    ssv_verified_at, ssv_receipt, granted_at, player_notified_at } = row;
  const completed = client_completed_at !== null;
  const verified = ssv_verified_at !== null;
  if (!jsonObject(reward_payload) || (verified !== (ssv_transaction_id !== null)) ||
      (verified ? !jsonObject(ssv_receipt) : ssv_receipt !== null) ||
      (granted_at !== null) !== (status === 'granted' || status === 'compensated')) return false;
  if ((completed && compare(client_completed_at, created_at) < 0) ||
      (verified && compare(ssv_verified_at, created_at) < 0) ||
      (granted_at !== null && compare(granted_at, ssv_verified_at) < 0) ||
      (player_notified_at !== null && (status !== 'compensated' || compare(player_notified_at, granted_at) < 0))) return false;
  switch (status) {
    case 'started': return !completed && !verified;
    case 'client_completed': return completed;
    case 'ssv_verified': return !completed && verified;
    case 'granted': return completed && verified && compare(granted_at, client_completed_at) >= 0;
    case 'compensated': return verified;
    default: return true;
  }
}

/** Half-Moon carries one of 4 split orientations; Ghost and ordinary rows carry none. */
function geneShape(row: Data): boolean {
  const pattern = row.gene_pattern ?? null;
  return row.gene === 'half_moon' ? pattern !== null && range(pattern, 0, 3) : pattern === null;
}

function domainChecks(table: TableName, row: Data): boolean {
  if ((table === 'plants' || table === 'seed_inventory') && row.provenance === 'first_front' &&
      !(row.bound && row.no_fracture_drop && row.rarity === 'common' && row.kind === 'flora')) return false;
  switch (table) {
    case 'first_front':
      return Number(row.expires_at) - Number(row.started_at) === FIRST_FRONT.expiryMs &&
        compare(row.next_jar_at, row.started_at) >= 0 && compare(row.completed_at, row.started_at) >= 0 &&
        Array.isArray(row.deck) && row.deck.length === FIRST_FRONT.deck.length &&
        range(row.draw_index, FIRST_FRONT.handSize, row.deck.length) &&
        Array.isArray(row.hand) && row.hand.length <= FIRST_FRONT.handSize &&
        row.hand.length === Number(row.draw_index) - Number(row.hand_revision);
    case 'storm_racks':
      return range(row.rack_number, 1, STORM_RACK.racksPerUtcDay) && row.day === Math.floor(Number(row.created_at) / 86_400_000) &&
        Array.isArray(row.jars) && range(row.jars.length, STORM_RACK.minJars, STORM_RACK.maxJars) &&
        Array.isArray(row.epoch_ids) && row.epoch_ids.length === row.jars.length && range(row.hand_revision, 0, row.jars.length);
    case 'recipe_discoveries':
      return Number(row.serial) > 0;
    case 'dare_choices':
      return row.choice === 'harvest' || row.choice === 'hold';
    case 'dare_tallies':
      return Number(row.survived_count) <= Number(row.held_count);
    case 'challenge_records': {
      const { preview, committed_result: result } = row;
      if (row.version !== 1 || !jsonObject(preview) || !jsonObject(result)) return false;
      if (preview.kind === 'ghost') return Object.keys(preview).length === 2 && 'archivedDay' in preview &&
        'score' in result && 'replayId' in result;
      const extra = Object.keys(preview).filter(key => !['kind', 'artId', 'bankSuncoins', 'shatterPercent', 'weather'].includes(key));
      return preview.kind === 'hold' && extra.every(key => key === 'gene' || key === 'genePattern') && 'artId' in preview &&
        'bankSuncoins' in preview && 'shatterPercent' in preview && 'weather' in preview &&
        'outcome' in result && 'netSuncoins' in result;
    }
    case 'seed_inventory':
      return geneShape(row) && (row.weight_floor_grams === null || range(row.weight_floor_grams, 1, 4_500_000));
    case 'championship_attempts':
      return range(row.attempt_number, 1, 12) && range(row.score, 0, Number.MAX_VALUE);
    case 'championship_seasons':
      return range(row.score, 0, Number.MAX_VALUE) && (row.final_rank === null || range(row.final_rank, 1, Number.MAX_SAFE_INTEGER));
    case 'guild_cup_attempts':
      return range(row.attempt_number, 1, 3);
    case 'guild_cup_seasons':
      return (row.final_rank === null || range(row.final_rank, 1, Number.MAX_SAFE_INTEGER)) &&
        (row.final_member_count === null || range(row.final_member_count, 1, Number.MAX_SAFE_INTEGER));
    case 'account_deletion_requests':
      if (row.status === 'received') return row.email !== null && row.verified_at === null && row.resolved_at === null &&
        row.resolution === null && [row.account_id, row.handle].some(value => typeof value === 'string' && value.trim().length > 0);
      if (row.status === 'verified') return row.account_id !== null && row.verified_at !== null && row.resolved_at === null && row.resolution === null;
      return [row.email, row.account_id, row.handle, row.reason].every(value => value === null) &&
        row.resolved_at !== null && row.resolution !== null;
    case 'ad_reward_attempts':
      return adAttemptChecks(row);
    case 'accounts':
      return range(row.quiet_start_minute, 0, 1439) && range(row.quiet_duration_minutes, 0, 510) &&
        range(row.utc_offset_minutes, -840, 840) && range(row.quiet_offset_minutes, -840, 840) && range(row.shield_charges, 0, 2) &&
        (row.handle === null || /^[A-Za-z0-9_]{3,20}$/.test(String(row.handle)));
    case 'oauth_identities':
      return typeof row.provider_sub === 'string' && row.provider_sub.trim().length > 0;
    case 'quiet_hours_history':
      return range(row.quiet_start_minute, 0, 1439) && range(row.quiet_duration_minutes, 0, 510) &&
        range(row.quiet_offset_minutes, -840, 840);
    case 'beds':
      return range(row.number, 1, 16);
    case 'sos_ledger':
      return range(row.day_slot, 1, 2) && row.day === Math.floor(Number(row.extended_at) / 86_400_000);
    case 'rows':
      return range(row.capacity, 5, 8);
    case 'herbarium_entries':
      return geneShape(row) && range(row.weight_grams, 1, 4_500_000) && range(row.storms_survived, 0, 5) && range(row.peak_shatter_pp, 0, 100);
    case 'daily_gene_rolls':
      return range(row.rolls, 0, 8);
    case 'specimen_serials':
      return Number(row.last_serial) > 0;
    case 'plants':
      return geneShape(row) && (row.gene === null) === (row.gene_source === null) && range(row.peak_shatter_pp, 0, 100) &&
        range(row.checks_used, 0, 6) && range(row.good_reactions, 0, 3) &&
        range(row.weight_grams, 1, 4_500_000) && Array.isArray(row.strikes) && row.strikes.length <= 5 &&
        compare(row.ready_at, row.planted_at) >= 0 && (row.kind === 'copper_reed') === (row.redirect !== null);
    case 'trophies':
      return geneShape(row) && (row.gene === null) === (row.gene_source === null) && range(row.peak_shatter_pp, 0, 100) &&
        range(row.storms_survived, 0, 5) && (row.serial === null || Number(row.serial) > 0) &&
        (row.weight_grams === null || range(row.weight_grams, 1, 4_500_000)) &&
        (row.provenance !== 'heirloom' || (row.tradeable === false && row.ladder_eligible === false));
    case 'audit_ledger':
      return (row.currency === 'dewdrops') === (row.subledger !== null);
    case 'idempotency_keys':
      return (row.status_code === null) === (row.response === null);
    case 'referrals':
      return row.invitee_id !== row.inviter_id;
    case 'reports':
      return Number(row.due_at) - Number(row.created_at) === 86_400_000;
    default:
      return true;
  }
}

class MemoryTransaction implements Transaction {
  async accountByHandle(handle: string) {
    const normalized = handle.toLowerCase();
    for (const row of this.rows('accounts').values()) {
      if (typeof row.handle === 'string' && row.handle.toLowerCase() === normalized) {
        return decode('accounts', structuredClone(row));
      }
    }
    return undefined;
  }

  async championshipRank(seasonId: string, score: number) {
    let rank = 1;
    for (const row of this.rows('championship_seasons').values()) {
      if (row.season_id === seasonId && Number(row.score) > score && this.isActiveAccount(row.account_id)) rank++;
    }
    return rank;
  }

  async championshipStandings(seasonId: string, limit: number, offset: number) {
    const rows = await this.find('championship_seasons', { season_id: seasonId }, {
      orderBy: [['score', 'desc'], ['account_id', 'asc']],
    });
    return rows.filter(row => this.isActiveAccount(row.account_id)).slice(offset, offset + limit);
  }

  private isActiveAccount(id: unknown) {
    const account = this.rows('accounts').get(JSON.stringify([id]));
    return account?.ejected_at === null && account.deleted_at === null;
  }

  async raidBeaconCandidates(pivot: string, limit: number) {
    const rows = await this.find('plants', { state: 'GROWING', provenance: 'ordinary' });
    return rows.filter(row => (row.kind === 'flora' || row.kind === 'titan') && row.strikes.length >= 2)
      .map(row => ({ row, key: createHash('md5').update(row.id).digest('hex') }))
      .sort((a, b) => Number(a.key < pivot) - Number(b.key < pivot) || compare(a.key, b.key) || compare(a.row.id, b.row.id))
      .slice(0, limit).map(({ row }) => row);
  }

  constructor(private readonly database: Database, private readonly writable: boolean,
    private readonly nextSequence: (table: TableName) => number) {}

  private write(): void {
    if (!this.writable) throw new StoreError('read_only');
  }

  private rows(table: TableName): Rows {
    return this.database.get(table)!;
  }

  async get<K extends TableName>(table: K, key: Key<K>, options: LockOptions = {}): Promise<Row<K> | undefined> {
    if (options.forUpdate) this.write();
    const row = this.rows(table).get(primaryKey(table, keyData(table, key)));
    return row && decode(table, structuredClone(row));
  }

  async find<K extends TableName>(table: K, where: Partial<Row<K>> = {}, options: FindOptions<K> = {}): Promise<Row<K>[]> {
    if (options.forUpdate) this.write();
    const equals = entries(table, where);
    const inSets = entries(table, options.in ?? {}).map(([column, values]) => {
      if (!Array.isArray(values)) throw new StoreError('constraint');
      return { column, values: new Set<unknown>(values) };
    });
    const gt = entries(table, options.gt ?? {});
    const lte = entries(table, options.lte ?? {});
    const ordered = ordering(table, options);
    const rows = [...this.rows(table).values()].filter(row =>
      matching(row, equals, same) &&
      inSets.every(({ column, values }) => values.has(row[column])) &&
      matching(row, gt, (a, b) => a != null && b != null && compare(a, b) > 0) &&
      matching(row, lte, (a, b) => a != null && b != null && compare(a, b) <= 0));
    rows.sort((a, b) => {
      for (const [field, direction] of ordered) {
        const diff = compare(a[field], b[field]);
        if (diff) return direction === 'asc' ? diff : -diff;
      }
      return 0;
    });
    const offset = options.offset ?? 0;
    return rows.slice(offset, offset + (options.limit ?? rows.length)).map(row => decode(table, structuredClone(row)));
  }

  private validateValues(table: TableName, row: Data): void {
    for (const [name, column] of Object.entries(definition(table).columns)) {
      if (!isValid(column, row[name])) throw new StoreError('constraint');
    }
    if (!domainChecks(table, row)) throw new StoreError('constraint');
  }

  private validateReferences(table: TableName, row: Data): void {
    const spec = definition(table);
    for (const [name, column] of Object.entries(spec.columns)) {
      const value = row[name];
      if (column.reference && value !== null) {
        const [target, field] = column.reference;
        if (target === table && same(row[field], value)) continue;
        const targetRows = this.rows(target as TableName);
        if (!targetRows.has(JSON.stringify([value]))) throw new StoreError('foreign_key');
      }
    }
    if (table === 'storm_racks') {
      const account = this.rows('accounts').get(JSON.stringify([row.account_id]))!;
      if (Number(row.created_at) - Number(account.created_at) < 86_400_000 &&
          Array.isArray(row.jars) && row.jars.length > STORM_RACK.dayZeroMaxJars) throw new StoreError('constraint');
    }
    if (table === 'recipe_discoveries') {
      const plant = this.rows('plants').get(JSON.stringify([row.plant_id]));
      const account = this.rows('accounts').get(JSON.stringify([row.account_id]));
      if (plant?.account_id !== row.account_id || plant?.provenance !== 'ordinary' || !account || account.internal_test ||
          account.deleted_at !== null || account.ejected_at !== null || /^(internal|test)(?:$|[-_:])/i.test(String(account.cohort_id))) {
        throw new StoreError('foreign_key');
      }
      if (this.rows('retired_recipe_serials').has(JSON.stringify([row.recipe_id, row.serial]))) throw new StoreError('unique');
    }
    if (table === 'sos_ledger' && this.rows('raids').get(JSON.stringify([row.raid_id]))?.defender_id !== row.defender_id) {
      throw new StoreError('foreign_key');
    }
  }

  private conflicts(table: TableName, id: string, row: Data, updating: boolean): boolean {
    const rows = this.rows(table);
    if (!updating && rows.has(id)) return true;
    return !!definition(table).unique?.some(rule => {
      for (const [otherId, other] of rows) {
        if (otherId !== id && sharesUnique(row, other, rule)) return true;
      }
      return false;
    });
  }

  private add<K extends TableName>(table: K, input: InsertRow<K>, ignore: boolean): Row<K> | undefined {
    this.write();
    entries(table, input);
    const row = asData(input);
    for (const [key, column] of Object.entries(definition(table).columns)) {
      if (column.type === 'q') row[key] = this.nextSequence(table);
      else if (!Object.hasOwn(row, key)) row[key] = column.default ?? (column.nullable ? null : undefined);
    }
    const id = primaryKey(table, row);
    this.validateValues(table, row);
    if (this.conflicts(table, id, row, false)) {
      if (ignore) return undefined;
      throw new StoreError('unique');
    }
    this.validateReferences(table, row);
    this.rows(table).set(id, structuredClone(row));
    if (table === 'audit_ledger' && row.currency === 'suncoins' && typeof row.delta === 'number' && row.delta < 0 &&
        typeof row.account === 'string' && /^(issuance|plant-gross|npc-raid-pool):/.test(row.account)) {
      const posting = decode('audit_ledger', row);
      this.add('pending_suncoin_issuance', { ledger_id: posting.id, created_at: posting.created_at, amount: -posting.delta }, false);
    }
    return decode(table, structuredClone(row));
  }

  async insert<K extends TableName>(table: K, row: InsertRow<K>): Promise<Row<K>> {
    return this.add(table, row, false)!;
  }

  async insertIfAbsent<K extends TableName>(table: K, row: InsertRow<K>): Promise<Row<K> | undefined> {
    return this.add(table, row, true);
  }

  async update<K extends TableName>(table: K, key: Key<K>, patch: RowPatch<K>): Promise<Row<K>> {
    this.write();
    assertPatch(table, patch);
    const id = primaryKey(table, keyData(table, key));
    const current = this.rows(table).get(id);
    if (!current) throw new StoreError('missing');
    const row = { ...current, ...patch };
    this.validateValues(table, row);
    if (this.conflicts(table, id, row, true)) throw new StoreError('unique');
    this.validateReferences(table, row);
    this.rows(table).set(id, structuredClone(row));
    return decode(table, structuredClone(row));
  }

  async delete<K extends TableName>(table: K, key: Key<K>): Promise<boolean> {
    this.write();
    if (definition(table).appendOnly || table === 'referrals') throw new StoreError('constraint');
    const id = primaryKey(table, keyData(table, key));
    const row = this.rows(table).get(id);
    if (!row) return false;
    for (const [other, rows] of this.database) {
      for (const [field, column] of Object.entries(definition(other).columns)) {
        if (column.reference?.[0] !== table) continue;
        for (const [otherId, value] of rows) {
          if ((other !== table || id !== otherId) && same(value[field], row[column.reference[1]])) {
            throw new StoreError('foreign_key');
          }
        }
      }
    }
    return this.rows(table).delete(id);
  }

  async redactDeletedAccountHistory(accountId: string): Promise<void> {
    this.write();
    if ((await this.get('accounts', accountId, { forUpdate: true }))?.purged_at == null) throw new StoreError('constraint');
    for (const challenge of await this.find('challenge_records', { account_id: accountId })) {
      await this.delete('dare_tallies', challenge.code);
      for (const { code, recipient_hash } of await this.find('dare_choices', { code: challenge.code })) {
        this.rows('dare_choices').delete(primaryKey('dare_choices', { code, recipient_hash }));
      }
      this.rows('challenge_records').delete(primaryKey('challenge_records', { code: challenge.code }));
    }
    this.rows('ftue_entitlements').delete(primaryKey('ftue_entitlements', { account_id: accountId }));
    for (const { account_id, recipe_id, serial } of await this.find('recipe_discoveries', { account_id: accountId })) {
      await this.insert('retired_recipe_serials', { recipe_id, serial });
      this.rows('recipe_discoveries').delete(primaryKey('recipe_discoveries', { account_id, recipe_id }));
    }
    const referral = this.rows('referrals').get(primaryKey('referrals', { invitee_id: accountId }));
    if (referral) referral.invitee_device_hash = null;
  }
}

export class MemoryStore implements Store {
  readonly kind = 'memory';
  private data: Database = new Map(names.map(table => [table, new Map()]));
  private sequences = new Map<TableName, number>();
  private queue = Promise.resolve();

  constructor(private readonly posthog?: PostHogClient) {
    for (const recipe_id of recipeIds) {
      const row = { recipe_id, last_serial: 0 };
      this.data.get('recipe_counters')!.set(primaryKey('recipe_counters', row), row);
    }
  }

  transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    const execution = this.queue.then(async () => {
      const pending = structuredClone(this.data);
      const sequences = new Map(this.sequences);
      const tx = new MemoryTransaction(pending, true, table => {
        const next = (sequences.get(table) ?? 0) + 1;
        sequences.set(table, next);
        return next;
      });
      try {
        const result = await fn(tx);
        await flushEvents(tx);
        this.data = pending;
        this.sequences = sequences;
        flushPostHog(tx, this.posthog ?? posthogForStore(this));
        return result;
      } catch (error) {
        discardPostHog(tx);
        throw error;
      }
    });
    this.queue = execution.then(() => undefined, () => undefined);
    return execution;
  }

  read<T>(fn: (reader: Reader) => Promise<T>): Promise<T> {
    return fn(new MemoryTransaction(this.data, false, () => { throw new StoreError('read_only'); }));
  }

  async health(): Promise<void> {}
}
