import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { config } from './config.ts';

pg.types.setTypeParser(1082, (v) => v);           // date: keep "2027-01-31"
pg.types.setTypeParser(20, (v) => Number(v));      // bigint: sen and ids stay far below the safe limit
export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
pool.on('error', (e) => console.error('database connection lost:', e.message));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export interface Db { query(sql: string, values?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }> }

export const all = async (sql: string, values: unknown[] = [], db: Db = pool) => (await db.query(sql, values)).rows;
export const one = async (sql: string, values: unknown[] = [], db: Db = pool): Promise<Row | undefined> => (await db.query(sql, values)).rows[0];

export async function transaction<T>(work: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch((x: Error) => { broken = x; });
    throw e;
  } finally { client.release(broken); }
}

export async function migrate() {
  await transaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(4200)');
    await db.query('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY)');
    const done = new Set((await all('SELECT name FROM migrations', [], db)).map((r) => r.name));
    const dir = new URL('../sql/', import.meta.url);
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await db.query(readFileSync(new URL(name, dir), 'utf8'));
      await db.query('INSERT INTO migrations VALUES ($1)', [name]);
    }
  });
}
