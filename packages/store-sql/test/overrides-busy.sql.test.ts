/**
 * Cover and swap requests on the SQL store: retry-safe failures are 503 BUSY (Retry-After: 1) and wrote nothing, for the create
 * (an INSERT whose foreign key to a deleted contact fails, a deadlock, a serialization failure, a lock or statement timeout), and for
 * accept and decline (the row lock and the status update). Any other error is a 500. Runs on PGlite and on Postgres.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi, type ApiResponse, type AuthContext } from '../../api/src/index.js';
import { ADMIN } from '../../api/test/contract/rotationsContract.js';
import { JUNHO, OPER, coverBody, oworld, swapBody } from '../../api/test/contract/overridesContract.js';
import { body } from '../../api/test/helpers.js';
import { SqlApiStore, type SqlClient, type SqlExecutor } from '../src/index.js';
import { openTestDb, type TestDb } from './db.js';
import { sqlFixture } from './sqlFixture.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });

/** A client whose transactions fail with a Postgres error code at the first statement matching `when` (really rolled back). */
function failing(client: SqlClient, code: string, when: RegExp, constraint?: string): SqlClient {
  return {
    ...client,
    query: (t, p) => client.query(t, p),
    now: () => client.now(),
    transaction: (fn) => client.transaction((tx: SqlExecutor) => fn({
      query: (t, p) => { if (when.test(t)) throw Object.assign(new Error(`simulated ${code}`), { code, ...(constraint ? { constraint } : {}) }); return tx.query(t as never, p as never) as never; },
    })),
  } as SqlClient;
}
const make: Parameters<typeof oworld>[0] = (seed) => sqlFixture(db, seed);
const header = (r: ApiResponse, name: string): string | undefined => Object.entries(r.headers).find(([k]) => k.toLowerCase() === name)?.[1] as string | undefined;
const RETRYABLE = ['40P01', '40001', '55P03', '57014'] as const;

const INSERT_OVERRIDE = /INSERT INTO "Override"/;
const LOCK_OVERRIDE = /FROM "Override"[\s\S]*FOR UPDATE/;
const UPDATE_OVERRIDE = /UPDATE "Override"/;

describe('creating a request: retry-safe failures are BUSY and wrote nothing', () => {
  const attempt = async (kind: 'COVER' | 'SWAP', code: string, constraint?: string): Promise<ApiResponse> => {
    const w = await oworld(make);
    try {
      const before = JSON.stringify(await w.fx.rotationCounts!());
      const api = createApi({ repo: new SqlApiStore(failing(db.client, code, INSERT_OVERRIDE, constraint)), now: () => w.now });
      const r = await api.handle({ method: 'POST', path: '/rotations/rot_abc/overrides', auth: OPER, body: kind === 'COVER' ? coverBody() : swapBody(), requestId: 'req_busy' });
      expect(JSON.stringify(await w.fx.rotationCounts!())).toBe(before);
      return r;
    } finally { await w.fx.close(); }
  };

  it.each(['COVER', 'SWAP'] as const)('%s: 23503 on Override_contactId_fkey or Override_fromContactId_fkey (a contact deleted meanwhile) is 503 BUSY with Retry-After: 1', async (kind) => {
    for (const constraint of ['Override_contactId_fkey', 'Override_fromContactId_fkey']) {
      const r = await attempt(kind, '23503', constraint);
      expect([r.status, body(r).error.code, header(r, 'retry-after')], constraint).toEqual([503, 'BUSY', '1']);
    }
  });

  it.each(['COVER', 'SWAP'] as const)('%s: 40P01, 40001, 55P03 and 57014 are 503 BUSY with Retry-After: 1', async (kind) => {
    for (const code of RETRYABLE) {
      const r = await attempt(kind, code);
      expect([r.status, body(r).error.code, header(r, 'retry-after')], code).toEqual([503, 'BUSY', '1']);
    }
  });

  it.each([undefined, 'Override_rotationId_fkey', 'Override_pairId_fkey'])('%s: a 23503 on any other constraint (or none) is a 500, not BUSY', async (constraint) => {
    for (const kind of ['COVER', 'SWAP'] as const) expect((await attempt(kind, '23503', constraint)).status, `${kind} ${constraint}`).toBe(500);
  });
});

describe('answering a request: retry-safe failures are BUSY and wrote nothing', () => {
  type Pending = { w: Awaited<ReturnType<typeof oworld>>; id: string; recipient: AuthContext };
  const pending = async (kind: 'COVER' | 'SWAP'): Promise<Pending> => {
    const w = await oworld(make);
    const r = await w.call(OPER, 'POST', '/rotations/rot_abc/overrides', { body: kind === 'COVER' ? coverBody() : swapBody() });
    expect(r.status).toBe(201);
    return { w, id: body(r).id, recipient: JUNHO };
  };
  const state = async (w: Pending['w']) => JSON.stringify([await w.fx.rotationCounts!(), await w.fx.overrideRows!()]);

  const run = async (kind: 'COVER' | 'SWAP', verb: 'accept' | 'decline', code: string, when: RegExp): Promise<ApiResponse> => {
    const { w, id, recipient } = await pending(kind);
    try {
      const before = await state(w);
      const api = createApi({ repo: new SqlApiStore(failing(db.client, code, when)), now: () => w.now });
      const r = await api.handle({ method: 'POST', path: `/rotations/rot_abc/overrides/${id}/${verb}`, auth: recipient, body: verb === 'decline' ? { note: 'busy' } : undefined, requestId: 'req_busy' });
      expect(await state(w)).toBe(before); // status, startAt, respondedAt, respondedBy of the main and the pair row, and the AuditLog count
      const rows = await w.fx.overrideRows!();
      expect(rows.length).toBe(kind === 'SWAP' ? 2 : 1);
      for (const row of rows) {
        expect(row.status).toBe('PENDING');
        expect(row.respondedAt).toBeNull();
        expect(row.respondedBy).toBeNull();
      }
      return r;
    } finally { await w.fx.close(); }
  };

  for (const kind of ['COVER', 'SWAP'] as const) for (const verb of ['accept', 'decline'] as const) for (const [label, when] of [['row lock', LOCK_OVERRIDE], ['status update', UPDATE_OVERRIDE]] as const) {
    it(`${kind} ${verb}, ${label}: 40P01, 40001, 55P03 and 57014 are 503 BUSY with Retry-After: 1; the rows stay PENDING`, async () => {
      for (const code of RETRYABLE) {
        const r = await run(kind, verb, code, when);
        expect([r.status, body(r).error.code, header(r, 'retry-after')], code).toEqual([503, 'BUSY', '1']);
      }
    });
    it(`${kind} ${verb}, ${label}: 22P02 is a 500`, async () => {
      expect((await run(kind, verb, '22P02', when)).status).toBe(500);
    });
  }

  it('the same request succeeds on a client that does not fail (so the failures above are the simulated ones)', async () => {
    const { w, id } = await pending('COVER');
    try {
      expect((await w.call(ADMIN, 'POST', `/rotations/rot_abc/overrides/${id}/accept`, {})).status).toBe(200);
    } finally { await w.fx.close(); }
  });
});
