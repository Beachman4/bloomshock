import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { ClientSource, SqlClient } from './postgres.js';

const migrationDirectory = new URL('../../migrations/', import.meta.url);
const migrationLock = 1_127_731_605;

export async function migrate(source: ClientSource, directory = migrationDirectory): Promise<readonly string[]> {
  const files = (await readdir(directory)).filter(file => /^\d+_[a-z0-9_]+\.sql$/.test(file)).sort();
  const migrations = await Promise.all(files.map(async file => {
    const sql = await readFile(new URL(file, directory), 'utf8');
    return { file, sql, checksum: createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex') };
  }));
  const client = await source.connect();
  let destroy = false;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [migrationLock]);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, checksum text NOT NULL)');
    const { rows } = await client.query('SELECT version, checksum FROM schema_migrations');
    const applied = new Map(rows.map(row => [row.version, row.checksum]));
    const installed: string[] = [];
    for (const { file, sql, checksum } of migrations) {
      if (applied.has(file)) {
        if (applied.get(file) !== checksum) throw new Error('Applied migration has changed: ' + file);
        continue;
      }
      await executeMigration(client, sql);
      await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [file, checksum]);
      installed.push(file);
    }
    await client.query('COMMIT');
    return installed;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      destroy = true;
    }
    throw error;
  } finally {
    await client.release(destroy);
  }
}

async function executeMigration(client: SqlClient, sql: string): Promise<void> {
  if (client.exec) await client.exec(sql);
  else await client.query(sql);
}
