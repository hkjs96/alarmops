/**
 * A database for one test file.
 * - default: PGlite (Postgres as WASM, in-process, nothing to install);
 * - TEST_DATABASE_URL set: that server (CI: a postgres:16 service; later a Supabase branch). Every test file works in
 *   its own database and schema, created from the real migration and dropped at the end.
 * Either way the schema is every `db/prisma/migrations/<name>/migration.sql` in name order — what `prisma migrate deploy` applies.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { pgClient, pgliteClient, type SqlClient } from '../src/index.js';

/** `0001_init` alone: the hand-written constraints that tests look for in the text live there. */
export const MIGRATION = readFileSync(new URL('../../../db/prisma/migrations/0001_init/migration.sql', import.meta.url), 'utf8');
const MIGRATIONS_DIR = new URL('../../../db/prisma/migrations/', import.meta.url);
/** Every migration in name order (0001_init, 0002_rls, 0003_customer_status, …): what the test schemas are built from. */
export const ALL_MIGRATIONS: string[] = readdirSync(MIGRATIONS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  .map((m) => readFileSync(new URL(`${m}/migration.sql`, MIGRATIONS_DIR), 'utf8'));
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || '';
/** Name prefix of the per-file databases; test/globalSetup.ts drops `<prefix><run id>_*` after the run. */
export const TEST_DB_PREFIX = `t_${process.env.TEST_RUN_ID ?? 'x'}_`;
export const TEST_PG_POOLER: 'direct' | 'transaction' = process.env.TEST_PG_POOLER === 'transaction' ? 'transaction' : 'direct';

export interface TestDb {
  client: SqlClient;
  label: 'sql:pglite' | 'sql:postgres';
  /** Real concurrent transactions (a server with a pool). */
  concurrent: boolean;
  /** Connection string of this file's own database (server runs only; '' on PGlite). */
  url: string;
  /** Empty every table, restart sequences. */
  reset(): Promise<void>;
  close(): Promise<void>;
}

async function tablesOf(client: SqlClient, schema: string): Promise<string> {
  const rows = await client.query(`SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename <> '_prisma_migrations'`, [schema]);
  return rows.map((r) => `"${schema}"."${r.tablename}"`).join(', ');
}

export async function openTestDb(): Promise<TestDb> {
  if (TEST_DATABASE_URL) {
    // One DATABASE per test file (not only one schema): advisory locks are per database, and the store takes some with
    // fixed keys (outbox lane 'alarmops:outbox-claim'/'SMS', login domain, …). In one shared database a test that holds
    // the SMS lane lock (review-sql) made the claim of any other file fail with lock_timeout 55P03 (#322).
    // The databases are dropped once, after every file has finished (test/globalSetup.ts): a DROP DATABASE forces an
    // immediate checkpoint, which would stall the files still running under the store's 4.5 s / 3 s limits.
    // TEST_PG_POOLER=transaction: a transaction-mode pooler routes by the one database in the URL and cannot CREATE
    // DATABASE, so there the files share the URL's database and only the schema is per file (and dropped at close).
    const perDb = TEST_PG_POOLER !== 'transaction';
    const schema = `t_${randomBytes(6).toString('hex')}`;
    const base = new URL(TEST_DATABASE_URL);
    let url = base.toString();
    if (perDb) {
      const own = new URL(TEST_DATABASE_URL);
      own.pathname = `/${TEST_DB_PREFIX}${schema.slice(2)}`;
      url = own.toString();
      const root = new pg.Client({ connectionString: base.toString() });
      await root.connect();
      try { await root.query(`CREATE DATABASE "${decodeURIComponent(own.pathname.slice(1))}"`); } finally { await root.end(); }
    }
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    try {
      // citext lives in `public` of the database; without a database per file two files may race to create it.
      for (let i = 0; ; i++) {
        try { await admin.query('CREATE EXTENSION IF NOT EXISTS "citext" WITH SCHEMA public'); break; } catch (e) { if (i >= 5) throw e; await new Promise((r) => setTimeout(r, 100 * (i + 1))); }
      }
      await admin.query(`CREATE SCHEMA "${schema}"`);
      await admin.query(`SET search_path = "${schema}", public`);
      for (const m of ALL_MIGRATIONS) await admin.query(m);
    } finally {
      await admin.end();
    }
    // TEST_PG_POOLER=transaction runs every suite the way the store talks through a transaction-mode pooler:
    // no startup options, every single statement in its own short transaction (drivers/pg.ts).
    const client = pgClient({ connectionString: url, schema, max: 12, pooler: TEST_PG_POOLER });
    const tables = await tablesOf(client, schema);
    return {
      client, label: 'sql:postgres', concurrent: true, url,
      // Housekeeping, not the code under test: runs on its own connection, outside the store's production limits
      // (statement_timeout 4.5 s, lock_timeout 3 s, which a TRUNCATE of every table in a loaded CI database can exceed;
      // the lock waits of the tables add up inside one statement). Its own, generous limits (SET LOCAL: no startup
      // options, so it also works through a transaction pooler) still turn a leaked lock into an error, not a hang.
      reset: async () => {
        const a = new pg.Client({ connectionString: url });
        await a.connect();
        try {
          await a.query('BEGIN');
          await a.query(`SET LOCAL statement_timeout = '60s'`);
          await a.query(`SET LOCAL lock_timeout = '30s'`);
          await a.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
          await a.query('COMMIT');
        } finally { await a.end(); }
      },
      close: async () => {
        await client.close?.();
        if (perDb) return; // the database goes with the run (globalSetup teardown)
        const a = new pg.Client({ connectionString: url });
        await a.connect();
        try { await a.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await a.end(); }
      },
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const { citext } = await import('@electric-sql/pglite/contrib/citext');
  const db = new PGlite({ extensions: { citext } });
  for (const m of ALL_MIGRATIONS) await db.exec(m);
  const client = pgliteClient(db as never);
  const tables = await tablesOf(client, 'public');
  return {
    client, label: 'sql:pglite', concurrent: false, url: '',
    reset: async () => { await client.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`); },
    close: async () => { await client.close?.(); },
  };
}
