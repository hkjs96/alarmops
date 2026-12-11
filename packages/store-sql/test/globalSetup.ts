/**
 * Runs once in the main vitest process, only with TEST_DATABASE_URL (PGlite: nothing happens).
 * - setup: a run id; every test file creates its database as `t_<run id>_<random>` (test/db.ts).
 * - teardown: drops every database of this run, after all files have finished. Doing it per file would force a
 *   checkpoint (DROP DATABASE) while other files run under the store's statement/lock limits. It also removes the
 *   databases of files whose setup failed halfway (CREATE DATABASE done, migration not).
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL || '';
const perDb = process.env.TEST_PG_POOLER !== 'transaction';

export function setup(): void {
  if (!url || !perDb) return;
  process.env.TEST_RUN_ID = randomBytes(4).toString('hex'); // inherited by the forks started after this
}

export async function teardown(): Promise<void> {
  const id = process.env.TEST_RUN_ID;
  if (!url || !perDb || !id) return;
  // Cleanup only: a failure here must not turn a green run red (vitest would exit 1 with "Startup Error"). No names or URLs in the warning.
  const c = new pg.Client({ connectionString: url });
  try {
    await c.connect();
    const rows = (await c.query(`SELECT datname FROM pg_database WHERE datname LIKE $1`, [`t\\_${id}\\_%`])).rows as { datname: string }[];
    for (const r of rows) await c.query(`DROP DATABASE IF EXISTS "${r.datname}" WITH (FORCE)`);
  } catch (e) {
    const err = e as { code?: string; message?: string };
    console.warn(`test databases of this run were not dropped (${err.code ?? 'no code'}: ${err.message ?? 'unknown'})`);
  } finally { await c.end().catch(() => undefined); }
}
