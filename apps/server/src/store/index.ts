import type { AccountsRow, ChampionshipSeasonRow, InsertRow, Key, PlantsRow, Row, RowPatch, TableName } from './tables/index.js';
export * from './tables/index.js';
export { StoreError } from './errors.js';
export type { StoreErrorCode } from './errors.js';

export interface LockOptions {
  readonly forUpdate?: boolean;
}

export interface FindOptions<K extends TableName> extends LockOptions {
  readonly orderBy?: readonly (readonly [keyof Row<K> & string, 'asc' | 'desc'])[];
  readonly limit?: number;
  readonly offset?: number;
  readonly in?: { readonly [C in keyof Row<K> as Row<K>[C] extends string | null ? C : never]?: readonly string[] };
  readonly gt?: Partial<Row<K>>;
  readonly lte?: Partial<Row<K>>;
}

export interface Reader {
  accountByHandle(handle: string): Promise<AccountsRow | undefined>;
  get<K extends TableName>(table: K, key: Key<K>, options?: LockOptions): Promise<Row<K> | undefined>;
  find<K extends TableName>(table: K, where?: Partial<Row<K>>, options?: FindOptions<K>): Promise<Row<K>[]>;
  championshipRank(seasonId: string, score: number): Promise<number>;
  championshipStandings(seasonId: string, limit: number, offset: number): Promise<ChampionshipSeasonRow[]>;
  raidBeaconCandidates(pivot: string, limit: number): Promise<PlantsRow[]>;
}

export interface Transaction extends Reader {
  insert<K extends TableName>(table: K, row: InsertRow<K>): Promise<Row<K>>;
  insertIfAbsent<K extends TableName>(table: K, row: InsertRow<K>): Promise<Row<K> | undefined>;
  update<K extends TableName>(table: K, key: Key<K>, patch: RowPatch<K>): Promise<Row<K>>;
  delete<K extends TableName>(table: K, key: Key<K>): Promise<boolean>;
  redactDeletedAccountHistory(accountId: string): Promise<void>;
}

export interface Store {
  readonly kind: 'memory' | 'postgres';
  transaction<T>(fn: (tx: Transaction) => Promise<T>): Promise<T>;
  read<T>(fn: (reader: Reader) => Promise<T>): Promise<T>;
  health(): Promise<void>;
}

export { MemoryStore } from './memory.js';
export { PostgresStore } from './postgres.js';
export type { ClientSource, SqlClient } from './postgres.js';
