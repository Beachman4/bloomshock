import { coreTables } from './core.js';
import { gardenTables } from './garden.js';
import { launchTables } from './launch.js';
import { socialTables } from './social.js';
import { competitionTables } from './competition.js';
import { competitiveModeTables } from './competitive-modes.js';
import { commerceTables } from './commerce.js';
import { replayExportTables } from './replay-exports.js';
import type { Definition } from './definition.js';

export type { Json, OAuthProvider } from './definition.js';
export * from './core.js';
export * from './garden.js';
export * from './launch.js';
export * from './social.js';
export * from './competition.js';
export * from './competitive-modes.js';
export * from './commerce.js';

export * from './replay-exports.js';

export const tables = { ...coreTables, ...gardenTables, ...launchTables, ...socialTables, ...competitionTables, ...competitiveModeTables, ...commerceTables, ...replayExportTables };
export type TableName = keyof typeof tables;
type Table<K extends TableName> = typeof tables[K];
export type Row<K extends TableName> = NonNullable<Table<K>['row']>;
type KeyColumn<K extends TableName> = Extract<Table<K>['key'][number], keyof Row<K>>;
export type KeyFields<K extends TableName> = Pick<Row<K>, KeyColumn<K>>;
export type Key<K extends TableName> = Table<K>['key'] extends readonly [infer C extends keyof Row<K>]
  ? Row<K>[C] | KeyFields<K> : KeyFields<K>;
type Defaulted<K extends TableName> = {
  [C in keyof Table<K>['columns']]: Table<K>['columns'][C] extends
    { nullable: true } | { default: unknown } | { type: 'q' } ? C : never;
}[keyof Table<K>['columns']] & keyof Row<K>;

export type InsertRow<K extends TableName> = Omit<Row<K>, Defaulted<K>> & Partial<Pick<Row<K>, Defaulted<K>>>;
export type RowPatch<K extends TableName> = Partial<Omit<Row<K>, KeyColumn<K>>>;

export function definition(table: TableName): Definition {
  if (!Object.hasOwn(tables, table)) throw new Error('Unknown table');
  return tables[table];
}
