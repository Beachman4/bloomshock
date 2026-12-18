import { flushEvents } from '../deferred-events.js';
import { discardPostHog, flushPostHog, posthogForStore } from '../services/posthog.js';
import type { PostHogClient } from '../services/posthog.js';
import { StoreError } from './errors.js';
import type { FindOptions, LockOptions, Reader, Store, Transaction } from './index.js';
import { definition } from './tables/index.js';
import type { InsertRow, Key, Row, RowPatch, TableName } from './tables/index.js';
import { assertPatch, decode, entries, keyData, ordering } from './operations.js';

export interface SqlClient {
  query(sql: string, parameters?: unknown[]): Promise<{ rows: readonly Record<string, unknown>[] }>;
  exec?(sql: string): Promise<unknown>;
  release(destroy?: boolean): void | Promise<void>;
}

export interface ClientSource {
  connect(): Promise<SqlClient>;
}

function quote(identifier: string): string {
  return '"' + identifier.replaceAll('"', '""') + '"';
}

function codeOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') return error.code;
  return undefined;
}

function normalize(error: unknown): unknown {
  const code = codeOf(error);
  if (code === '23505') return new StoreError('unique', { cause: error });
  if (code === '23503') return new StoreError('foreign_key', { cause: error });
  if (code === '23514' || code === '23502' || code?.startsWith('22')) return new StoreError('constraint', { cause: error });
  return error;
}

class Query {
  readonly params: unknown[] = [];

  constructor(readonly table: TableName) {}

  value(column: string, value: unknown): string {
    const spec = definition(this.table).columns[column];
    this.params.push(spec?.type === 'j' && value !== null ? JSON.stringify(value) : value);
    return '$' + this.params.length;
  }

  conditions(value: object, operator: '=' | '>' | '<='): string[] {
    return entries(this.table, value).map(([column, field]) => {
      const name = quote(column);
      if (field === null && operator === '=') return name + ' IS NULL';
      const collate = operator !== '=' && definition(this.table).columns[column]?.type === 's' ? ' COLLATE "C"' : '';
      return name + collate + ' ' + operator + ' ' + this.value(column, field);
    });
  }
}

class PostgresTransaction implements Transaction {
  private pending = Promise.resolve();

  constructor(private readonly client: SqlClient, private readonly writable: boolean) {}

  async accountByHandle(handle: string) {
    const { rows: [row] } = await this.query('SELECT * FROM accounts WHERE lower(handle) = lower($1)', [handle]);
    return row && decode('accounts', row);
  }

  async championshipRank(seasonId: string, score: number) {
    const { rows: [row] } = await this.query(
      'SELECT count(*) + 1 AS rank FROM championship_seasons AS s JOIN accounts AS a ON a.id = s.account_id ' +
      'WHERE s.season_id = $1 AND s.score > $2 AND a.ejected_at IS NULL AND a.deleted_at IS NULL', [seasonId, score],
    );
    const rank = Number(row?.rank);
    if (!Number.isSafeInteger(rank) || rank < 1) throw new StoreError('constraint');
    return rank;
  }

  async championshipStandings(seasonId: string, limit: number, offset: number) {
    const { rows } = await this.query(
      'SELECT s.* FROM championship_seasons AS s JOIN accounts AS a ON a.id = s.account_id ' +
      'WHERE s.season_id = $1 AND a.ejected_at IS NULL AND a.deleted_at IS NULL ' +
      'ORDER BY s.score DESC, s.account_id COLLATE "C" LIMIT $2 OFFSET $3', [seasonId, limit, offset],
    );
    return rows.map(row => decode('championship_seasons', row));
  }

  async raidBeaconCandidates(pivot: string, limit: number) {
    const key = 'md5(id) COLLATE "C"';
    const order = ' ORDER BY ' + key + ', id COLLATE "C" LIMIT $2';
    const query = "SELECT * FROM plants WHERE state = 'GROWING' AND provenance = 'ordinary' " +
      "AND kind IN ('flora','titan') AND cardinality(strikes) >= 2 AND ";
    const leading = await this.query(query + key + ' >= $1' + order, [pivot, limit]);
    if (leading.rows.length === limit) return leading.rows.map(row => decode('plants', row));
    const wrapped = await this.query(query + key + ' < $1' + order, [pivot, limit - leading.rows.length]);
    return [...leading.rows, ...wrapped.rows].map(row => decode('plants', row));
  }

  private write(): void {
    if (!this.writable) throw new StoreError('read_only');
  }

  private query(sql: string, parameters: unknown[]) {
    // Callers can compose row operations with Promise.all, but a pg client runs one query at a time.
    const result = this.pending.then(() => this.client.query(sql, parameters));
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }

  drain() { return this.pending; }

  private async rows<K extends TableName>(table: K, query: Query, sql: string): Promise<Row<K>[]> {
    const result = await this.query(sql, query.params);
    return result.rows.map(row => decode(table, row));
  }

  async get<K extends TableName>(table: K, key: Key<K>, options: LockOptions = {}): Promise<Row<K> | undefined> {
    const query = new Query(table);
    const filter = query.conditions(keyData(table, key), '=').join(' AND ');
    if (options.forUpdate) this.write();
    const rows = await this.rows(table, query,
      'SELECT * FROM ' + quote(table) + ' WHERE ' + filter + (options.forUpdate ? ' FOR UPDATE' : ''));
    return rows[0];
  }

  async find<K extends TableName>(table: K, where: Partial<Row<K>> = {}, options: FindOptions<K> = {}): Promise<Row<K>[]> {
    const query = new Query(table);
    const conditions = [
      ...query.conditions(where, '='),
      ...entries(table, options.in ?? {}).map(([column, values]) =>
        quote(column) + ' = ANY(' + query.value(column, values) + ')'),
      ...query.conditions(options.gt ?? {}, '>'),
      ...query.conditions(options.lte ?? {}, '<='),
    ];
    const sort = ordering(table, options).map(([column, direction]) => {
      const field = quote(column);
      const collate = definition(table).columns[column]?.type === 's' ? ' COLLATE "C"' : '';
      return field + collate + ' ' + direction;
    });
    if (options.forUpdate) this.write();
    let sql = 'SELECT * FROM ' + quote(table);
    if (conditions.length) sql += ' WHERE ' + conditions.join(' AND ');
    sql += ' ORDER BY ' + sort.join(', ');
    if (options.limit !== undefined) sql += ' LIMIT ' + query.value('', options.limit);
    if (options.offset !== undefined) sql += ' OFFSET ' + query.value('', options.offset);
    if (options.forUpdate) sql += ' FOR UPDATE';
    return this.rows(table, query, sql);
  }

  private async add<K extends TableName>(table: K, row: InsertRow<K>, ignore: boolean): Promise<Row<K> | undefined> {
    this.write();
    const query = new Query(table);
    const input = entries(table, row).filter(([column]) => definition(table).columns[column]?.type !== 'q');
    let sql = 'INSERT INTO ' + quote(table);
    if (input.length) {
      sql += ' (' + input.map(([column]) => quote(column)).join(', ') + ') VALUES (' +
        input.map(([column, field]) => query.value(column, field)).join(', ') + ')';
    } else {
      sql += ' DEFAULT VALUES';
    }
    if (ignore) sql += ' ON CONFLICT DO NOTHING';
    return (await this.rows(table, query, sql + ' RETURNING *'))[0];
  }

  async insert<K extends TableName>(table: K, row: InsertRow<K>): Promise<Row<K>> {
    const result = await this.add(table, row, false);
    if (!result) throw new StoreError('constraint');
    return result;
  }

  insertIfAbsent<K extends TableName>(table: K, row: InsertRow<K>): Promise<Row<K> | undefined> {
    return this.add(table, row, true);
  }

  async update<K extends TableName>(table: K, key: Key<K>, patch: RowPatch<K>): Promise<Row<K>> {
    this.write();
    assertPatch(table, patch);
    const query = new Query(table);
    const assignments = entries(table, patch).map(([column, value]) => quote(column) + ' = ' + query.value(column, value));
    const filter = query.conditions(keyData(table, key), '=').join(' AND ');
    const row = assignments.length
      ? (await this.rows(table, query, 'UPDATE ' + quote(table) + ' SET ' + assignments.join(', ') + ' WHERE ' + filter + ' RETURNING *'))[0]
      : await this.get(table, key, { forUpdate: true });
    if (!row) throw new StoreError('missing');
    return row;
  }

  async delete<K extends TableName>(table: K, key: Key<K>): Promise<boolean> {
    this.write();
    if (definition(table).appendOnly || table === 'referrals') throw new StoreError('constraint');
    const query = new Query(table);
    const filter = query.conditions(keyData(table, key), '=').join(' AND ');
    const result = await this.query('DELETE FROM ' + quote(table) + ' WHERE ' + filter + ' RETURNING 1', query.params);
    return result.rows.length > 0;
  }

  async redactDeletedAccountHistory(accountId: string): Promise<void> {
    this.write();
    if ((await this.get('accounts', accountId, { forUpdate: true }))?.purged_at == null) throw new StoreError('constraint');
    await this.query('DELETE FROM dare_tallies USING challenge_records WHERE dare_tallies.code = challenge_records.code AND account_id = $1', [accountId]);
    await this.query('DELETE FROM dare_choices USING challenge_records WHERE dare_choices.code = challenge_records.code AND account_id = $1', [accountId]);
    await this.query('DELETE FROM challenge_records WHERE account_id = $1', [accountId]);
    await this.query('DELETE FROM ftue_entitlements WHERE account_id = $1', [accountId]);
    await this.query('DELETE FROM recipe_discoveries WHERE account_id = $1', [accountId]);
    await this.query('UPDATE referrals SET invitee_device_hash = NULL WHERE invitee_id = $1', [accountId]);
  }
}

export class PostgresStore implements Store {
  readonly kind = 'postgres';

  constructor(
    private readonly source: ClientSource,
    private readonly maxRetries = 3,
    private readonly posthog?: PostHogClient,
  ) {}

  private async run<T>(write: boolean, fn: (tx: Transaction) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const client = await this.source.connect();
      const tx = new PostgresTransaction(client, write);
      let destroy = false;
      try {
        await client.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const value = await fn(tx);
        await flushEvents(tx);
        await tx.drain();
        await client.query('COMMIT');
        flushPostHog(tx, this.posthog ?? posthogForStore(this));
        return value;
      } catch (error) {
        discardPostHog(tx);
        await tx.drain();
        try {
          await client.query('ROLLBACK');
        } catch {
          destroy = true;
        }
        const code = codeOf(error);
        if (attempt >= this.maxRetries || (code !== '40001' && code !== '40P01')) throw normalize(error);
      } finally {
        await client.release(destroy);
      }
    }
  }

  transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.run(true, fn);
  }

  read<T>(fn: (reader: Reader) => Promise<T>): Promise<T> {
    return this.run(false, fn);
  }

  async health(): Promise<void> {
    const client = await this.source.connect();
    try {
      await client.query('SELECT 1');
    } finally {
      await client.release();
    }
  }
}
