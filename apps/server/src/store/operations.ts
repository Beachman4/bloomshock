import { StoreError } from './errors.js';
import type { FindOptions } from './index.js';
import { definition } from './tables/index.js';
import type { Key, Row, TableName } from './tables/index.js';

export type Data = Record<string, unknown>;

export function asData(object: object): Data {
  return { ...object };
}

export function entries(table: TableName, value: object): [string, unknown][] {
  const items = Object.entries(value);
  const columns = definition(table).columns;
  for (const [name, field] of items) {
    if (!Object.hasOwn(columns, name) || field === undefined) throw new StoreError('constraint');
  }
  return items;
}

export function keyData<K extends TableName>(table: K, key: Key<K>): Data {
  const { key: fields } = definition(table);
  const data = typeof key === 'object' && key !== null ? asData(key) : { [fields[0]!]: key };
  if (Object.keys(data).length !== fields.length || fields.some(field => !Object.hasOwn(data, field) || data[field] == null)) {
    throw new StoreError('constraint');
  }
  return data;
}

export function ordering<K extends TableName>(table: K, options: FindOptions<K>): readonly (readonly [string, 'asc' | 'desc'])[] {
  const definitionEntry = definition(table);
  const order = options.orderBy ?? [];
  for (const [column, direction] of order) {
    if (!Object.hasOwn(definitionEntry.columns, column) || (direction !== 'asc' && direction !== 'desc')) {
      throw new StoreError('constraint');
    }
  }
  const tieBreakers = definitionEntry.key.filter(key => !order.some(([field]) => field === key));
  if (options.limit !== undefined && (!Number.isSafeInteger(options.limit) || options.limit < 0)) {
    throw new StoreError('constraint');
  }
  if (options.offset !== undefined && (!Number.isSafeInteger(options.offset) || options.offset < 0)) {
    throw new StoreError('constraint');
  }
  return [...order, ...tieBreakers.map(key => [key, 'asc'] as const)];
}

export function assertPatch(table: TableName, patch: object): void {
  const spec = definition(table);
  if (spec.appendOnly || entries(table, patch).some(([key]) => spec.key.includes(key) || spec.columns[key]?.type === 'q')) {
    throw new StoreError('constraint');
  }
  if (table === 'referrals' && Object.keys(patch).some(key => ['inviter_id', 'bound_at', 'invitee_device_hash'].includes(key))) {
    throw new StoreError('constraint');
  }
  if ((table === 'plants' || table === 'seed_inventory') && Object.hasOwn(patch, 'provenance')) {
    throw new StoreError('constraint');
  }
}

export function decode<K extends TableName>(table: K, data: Data): Row<K> {
  const row: Data = { ...data };
  for (const [key, column] of Object.entries(definition(table).columns)) {
    if (column.type !== 'n' && column.type !== 'z' && column.type !== 'q') continue;
    const value = row[key];
    if (value === null) continue;
    if (typeof value !== 'number' && typeof value !== 'bigint' && !(typeof value === 'string' && /^-?\d+$/.test(value))) {
      throw new StoreError('constraint');
    }
    const number = Number(value);
    if (!Number.isSafeInteger(number) || (column.type !== 'z' && number < 0)) throw new StoreError('constraint');
    row[key] = number;
  }
  // Column names and database types are defined by the registry and SQL migration.
  return row as unknown as Row<K>;
}
