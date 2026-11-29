/**
 * Migration 0009 (cover and swap requests): the new Override columns are optional, the CHECKs and the unique pair id hold,
 * and the foreign keys cascade so that the retention purge never meets a 23503. The schema is every migration in order (db.ts).
 * Expected values come from the criteria, not from the migration text.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgCode } from '../src/index.js';
import { openTestDb, type TestDb } from './db.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });

const q = (text: string, params?: unknown[]) => db.client.query(text, params);
const fails = async (text: string, params?: unknown[]): Promise<{ code: string | undefined; constraint: string; message: string }> => {
  try { await q(text, params); } catch (e) {
    const x = e as { constraint?: string; message?: string };
    return { code: pgCode(e), constraint: x.constraint ?? '', message: x.message ?? '' };
  }
  throw new Error('the statement was expected to fail');
};
const named = (f: { constraint: string; message: string }, name: string): boolean => f.constraint === name || f.message.includes(name);

const T1 = '2026-11-12T00:00:00Z', T2 = '2026-11-13T00:00:00Z';

beforeEach(async () => {
  await db.reset();
  for (const id of ['ct_a', 'ct_b']) {
    await q(`INSERT INTO "Contact"("id", "kind", "customerId", "name", "active", "updatedAt") VALUES ($1, 'INTERNAL'::"ContactKind", NULL, $1, true, now())`, [id]);
  }
  await q(`INSERT INTO "Rotation"("id", "scope", "customerId", "name", "cadence", "handoverDow", "handoverMin", "anchorAt")
           VALUES ('rot_1', 'MSP'::"RotationScope", NULL, 'r', 'DAILY'::"Cadence", 1, 0, '2026-11-09T00:00:00Z'::timestamptz)`);
});

/** The old column list (what the fixtures and the 0008 code write). */
const oldInsert = (id: string, contactId = 'ct_a', start = T1, end = T2) => q(
  `INSERT INTO "Override"("id", "rotationId", "contactId", "startAt", "endAt", "createdBy", "kind", "status") VALUES ($1, 'rot_1', $2, $3::timestamptz, $4::timestamptz, 'seed', 'COVER', 'PENDING'::"OverrideStatus")`,
  [id, contactId, start, end]);
/** An insert that names the new columns. */
const newInsert = (id: string, o: { start?: string; end?: string; pairId?: string | null; from?: string | null } = {}) => q(
  `INSERT INTO "Override"("id", "rotationId", "contactId", "fromContactId", "pairId", "startAt", "endAt", "createdBy", "kind", "status", "requestedAt", "expiresAt")
   VALUES ($1, 'rot_1', 'ct_a', $2, $3, $4::timestamptz, $5::timestamptz, 'seed', 'COVER', 'PENDING'::"OverrideStatus", $4::timestamptz, $5::timestamptz)`,
  [id, o.from === undefined ? 'ct_b' : o.from, o.pairId ?? null, o.start ?? T1, o.end ?? T2]);

describe('Override columns of migration 0009', () => {
  it('an old-shape INSERT that uses none of the new columns succeeds, and fromContactId, expiresAt, pairId, respondedBy are NULL', async () => {
    await oldInsert('ov_old');
    const [r] = await q(`SELECT "fromContactId", "expiresAt", "pairId", "respondedBy" FROM "Override" WHERE "id" = 'ov_old'`);
    expect(r).toEqual({ fromContactId: null, expiresAt: null, pairId: null, respondedBy: null });
  });

  it('startAt >= endAt is 23514 Override_range_chk (equal and reversed)', async () => {
    const equal = await fails(`INSERT INTO "Override"("id", "rotationId", "contactId", "startAt", "endAt", "createdBy", "kind") VALUES ('ov_eq', 'rot_1', 'ct_a', $1::timestamptz, $1::timestamptz, 'seed', 'COVER')`, [T1]);
    expect(equal.code).toBe('23514');
    expect(named(equal, 'Override_range_chk')).toBe(true);
    const reversed = await oldInsert('ov_rev', 'ct_a', T2, T1).then(() => null, (e: unknown) => e as { constraint?: string; message?: string });
    expect(pgCode(reversed)).toBe('23514');
    expect(`${reversed?.constraint ?? ''} ${reversed?.message ?? ''}`).toContain('Override_range_chk');
    expect(await q(`SELECT count(*)::int AS n FROM "Override"`)).toEqual([{ n: 0 }]);
  });

  it('a pairId that is the row\'s own id is Override_pair_chk', async () => {
    const f = await fails(`INSERT INTO "Override"("id", "rotationId", "contactId", "pairId", "startAt", "endAt", "createdBy", "kind") VALUES ('ov_self', 'rot_1', 'ct_a', 'ov_self', $1::timestamptz, $2::timestamptz, 'seed', 'SWAP')`, [T1, T2]);
    expect(f.code).toBe('23514');
    expect(named(f, 'Override_pair_chk')).toBe(true);
  });

  it('deleting the main row deletes the row that points at it with pairId; a second row with the same pairId is Override_pairId_key', async () => {
    await newInsert('ov_main');
    await newInsert('ov_side', { pairId: 'ov_main', start: '2026-11-14T00:00:00Z', end: '2026-11-15T00:00:00Z' });
    const dup = await fails(`INSERT INTO "Override"("id", "rotationId", "contactId", "fromContactId", "pairId", "startAt", "endAt", "createdBy", "kind") VALUES ('ov_side2', 'rot_1', 'ct_a', 'ct_b', 'ov_main', '2026-11-16T00:00:00Z'::timestamptz, '2026-11-17T00:00:00Z'::timestamptz, 'seed', 'SWAP')`);
    expect(dup.code).toBe('23505');
    expect(named(dup, 'Override_pairId_key')).toBe(true);
    await q(`DELETE FROM "Override" WHERE "id" = 'ov_main'`);
    expect(await q(`SELECT count(*)::int AS n FROM "Override"`)).toEqual([{ n: 0 }]);
  });

  it('deleting the Contact that fromContactId points at deletes that Override row (ON DELETE CASCADE, no 23503)', async () => {
    await newInsert('ov_from', { from: 'ct_b' });
    await newInsert('ov_other', { from: 'ct_a', start: '2026-11-14T00:00:00Z', end: '2026-11-15T00:00:00Z' });
    await q(`DELETE FROM "Contact" WHERE "id" = 'ct_b'`).then(() => undefined, (e) => { throw new Error(`DELETE of the contact failed: ${(e as Error).message}`); });
    const rows = await q(`SELECT "id" FROM "Override" ORDER BY "id"`);
    expect(rows.map((r) => r.id)).toEqual(['ov_other']);
  });
});
