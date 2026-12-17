import pg from 'pg';
import { migrate } from './migrate.js';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required to migrate');
const pool = new pg.Pool({ connectionString });
try {
  const applied = await migrate(pool);
  for (const file of applied) process.stdout.write('Applied ' + file + '\n');
  if (!applied.length) process.stdout.write('Schema is current\n');
} finally {
  await pool.end();
}
