/**
 * Migration 0012 (#328, D-68): the bus allow-list state of a CloudAccount.
 *  - the five new columns have the types the criteria name (information_schema);
 *  - applied on top of a database that is at 0011, the backfill sets disabled = true only on the accounts of customers whose
 *    offboarding step ACCOUNTS_DISABLED is DONE, nothing else changes, and every bus column is NULL.
 * Expected values come from the criteria, not from the migration text.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDb, TEST_DATABASE_URL, TEST_DB_PREFIX, type TestDb } from './db.js';

const MIGRATIONS_DIR = new URL('../../../db/prisma/migrations/', import.meta.url);
const NAMES = readdirSync(MIGRATIONS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const sqlOf = (name: string): string => readFileSync(new URL(`${name}/migration.sql`, MIGRATIONS_DIR), 'utf8');
const BUS_COLUMNS = ['busAllowedAt', 'busRemovedAt', 'busLastFailedAt', 'busFailAuditedAt', 'busLastCode'] as const;

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });

describe('CloudAccount bus columns of migration 0012', () => {
  it('exists as a migration directly after 0011', () => {
    const i = NAMES.findIndex((n) => n.startsWith('0012_'));
    expect(i).toBeGreaterThan(0);
    expect(NAMES[i - 1]!.startsWith('0011_')).toBe(true);
  });

  it.each(['busAllowedAt', 'busRemovedAt', 'busLastFailedAt', 'busFailAuditedAt'])(
    '%s is timestamp with time zone, precision 3, nullable, no default', async (col) => {
      const rows = await db.client.query(
        `SELECT data_type, datetime_precision, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'CloudAccount' AND column_name = $1`, [col]);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ data_type: 'timestamp with time zone', datetime_precision: 3, is_nullable: 'YES', column_default: null });
    });

  it('busLastCode is character varying(40), nullable, no default', async () => {
    const rows = await db.client.query(
      `SELECT data_type, character_maximum_length, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'CloudAccount' AND column_name = 'busLastCode'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ data_type: 'character varying', character_maximum_length: 40, is_nullable: 'YES', column_default: null });
  });

  it('no other bus column exists on CloudAccount', async () => {
    const rows = await db.client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'CloudAccount' AND column_name ILIKE 'bus%' ORDER BY 1`);
    expect(rows.map((r) => r.column_name)).toEqual([...BUS_COLUMNS].sort());
  });
});

// ---------------------------------------------------------------------------------------------------- 0011 -> 0012
interface Raw { exec(sql: string): Promise<void>; query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>; close(): Promise<void>; }

async function openRaw(): Promise<Raw> {
  if (TEST_DATABASE_URL) {
    const base = new URL(TEST_DATABASE_URL);
    const name = `${TEST_DB_PREFIX}bus_${randomBytes(4).toString('hex')}`; // dropped by test/globalSetup.ts at the end of the run
    const root = new pg.Client({ connectionString: base.toString() });
    await root.connect();
    try { await root.query(`CREATE DATABASE "${name}"`); } finally { await root.end(); }
    const own = new URL(TEST_DATABASE_URL);
    own.pathname = `/${name}`;
    const c = new pg.Client({ connectionString: own.toString() });
    await c.connect();
    await c.query('CREATE EXTENSION IF NOT EXISTS "citext" WITH SCHEMA public');
    return {
      exec: async (sql) => { await c.query(sql); },
      query: async (sql, params) => (await c.query(sql, params as unknown[])).rows,
      close: async () => { await c.end(); },
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const { citext } = await import('@electric-sql/pglite/contrib/citext');
  const p = new PGlite({ extensions: { citext } });
  return {
    exec: async (sql) => { await p.exec(sql); },
    query: async (sql, params) => (await p.query(sql, params as unknown[])).rows as Record<string, unknown>[],
    close: async () => { await p.close(); },
  };
}

describe('migration 0012 on a database that is at 0011', () => {
  let raw: Raw;
  const accountRow = async (id: string) => (await raw.query(
    `SELECT to_jsonb(a) - 'busAllowedAt' - 'busRemovedAt' - 'busLastFailedAt' - 'busFailAuditedAt' - 'busLastCode' AS j FROM "CloudAccount" a WHERE id = $1`, [id]))[0]!.j as Record<string, unknown>;
  let before: Record<string, Record<string, unknown>>;
  const ACCOUNTS: Record<string, { customer: string; disabled?: boolean }> = {
    acc_done_1: { customer: 'cus_done' }, acc_done_2: { customer: 'cus_done' }, acc_done_off: { customer: 'cus_done', disabled: true },
    acc_pending: { customer: 'cus_pending' }, acc_manual: { customer: 'cus_manual' }, acc_other_step: { customer: 'cus_other_step' },
    acc_no_offboarding: { customer: 'cus_active' }, acc_no_offboarding_off: { customer: 'cus_active', disabled: true },
  };

  beforeAll(async () => {
    raw = await openRaw();
    const upTo0011 = NAMES.filter((n) => n < '0012');
    expect(upTo0011.at(-1)?.startsWith('0011_')).toBe(true);
    for (const n of upTo0011) await raw.exec(sqlOf(n));
    const status = { cus_done: 'TERMINATED', cus_pending: 'TERMINATED', cus_manual: 'TERMINATED', cus_other_step: 'TERMINATED', cus_active: 'ACTIVE' } as const;
    for (const [id, st] of Object.entries(status)) {
      await raw.query(`INSERT INTO "Customer"("id", "name", "slug", "status", "updatedAt") VALUES ($1, $1, $3, $2::"CustomerStatus", now())`, [id, st, id.replace(/_/g, '-')]);
    }
    const steps: Record<string, unknown> = {
      cus_done: { PAGING_STOPPED: { state: 'DONE' }, ACCOUNTS_DISABLED: { state: 'DONE' } },
      cus_pending: { ACCOUNTS_DISABLED: { state: 'PENDING' } },
      cus_manual: { ACCOUNTS_DISABLED: { state: 'MANUAL' } },
      cus_other_step: { PAGING_STOPPED: { state: 'DONE' }, ALARMS_DELETED: { state: 'DONE' }, BUS_ALLOWLIST_REMOVED: { state: 'DONE' }, ACCOUNTS_DISABLED: { state: 'PENDING' } },
    };
    for (const [cus, s] of Object.entries(steps)) {
      await raw.query(`INSERT INTO "CustomerOffboarding"("id", "customerId", "startedByUserId", "reason", "steps") VALUES ($1, $2, 'u', 'test', $3::jsonb)`, [`ob_${cus}`, cus, JSON.stringify(s)]);
    }
    let n = 0;
    for (const [id, a] of Object.entries(ACCOUNTS)) {
      n += 1;
      await raw.query(
        `INSERT INTO "CloudAccount"("id", "customerId", "awsAccountId", "externalId", "readerRoleArn", "eventForwarderRoleArn", "disabled", "updatedAt")
         VALUES ($1, $2, $3, $4, 'arn:aws:iam::123456789012:role/r', 'arn:aws:iam::123456789012:role/e', $5, '2026-12-01T00:00:00Z')`,
        [id, a.customer, String(700000000000 + n), `ext-${id}`, a.disabled ?? false]);
    }
    before = {};
    for (const id of Object.keys(ACCOUNTS)) before[id] = await accountRow(id);
    // 0012 itself (and nothing later: this test is about 0012)
    const m0012 = NAMES.find((x) => x.startsWith('0012_'));
    expect(m0012).toBeDefined();
    await raw.exec(sqlOf(m0012!));
  }, 120_000);
  afterAll(async () => { await raw?.close(); });

  it('sets disabled = true on every account of a customer whose ACCOUNTS_DISABLED step is DONE', async () => {
    for (const id of ['acc_done_1', 'acc_done_2', 'acc_done_off']) expect((await accountRow(id)).disabled, id).toBe(true);
  });

  it('leaves the accounts of every other customer exactly as they were', async () => {
    for (const id of ['acc_pending', 'acc_manual', 'acc_other_step', 'acc_no_offboarding', 'acc_no_offboarding_off']) {
      expect(await accountRow(id), id).toEqual(before[id]);
    }
    expect((await accountRow('acc_no_offboarding_off')).disabled).toBe(true);   // was disabled by a person: still is
    expect((await accountRow('acc_pending')).disabled).toBe(false);
  });

  it('changes nothing but disabled (and updatedAt) on the accounts it did touch', async () => {
    for (const id of ['acc_done_1', 'acc_done_2']) {
      const after = await accountRow(id);
      const { disabled: _d1, updatedAt: _u1, ...restAfter } = after;
      const { disabled: _d0, updatedAt: _u0, ...restBefore } = before[id]!;
      expect(restAfter, id).toEqual(restBefore);
    }
  });

  it('every account has NULL in all five bus columns', async () => {
    const rows = await raw.query(`SELECT id, "busAllowedAt", "busRemovedAt", "busLastFailedAt", "busFailAuditedAt", "busLastCode" FROM "CloudAccount" ORDER BY id`);
    expect(rows).toHaveLength(Object.keys(ACCOUNTS).length);
    for (const r of rows) expect(BUS_COLUMNS.map((c) => r[c]), String(r.id)).toEqual([null, null, null, null, null]);
  });
});
