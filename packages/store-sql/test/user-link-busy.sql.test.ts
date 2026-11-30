/**
 * PATCH /users/{id} { contactId } on the SQL store: retry-safe failures (deadlock, serialization, lock timeout, statement timeout) are
 * 503 BUSY with Retry-After: 1 and wrote nothing (the transaction is really rolled back); an unrelated error stays a 500.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi, type ApiResponse } from '../../api/src/index.js';
import { ROOT, lworld } from '../../api/test/contract/userContactLinkContract.js';
import { body } from '../../api/test/helpers.js';
import { SqlApiStore, type SqlClient, type SqlExecutor } from '../src/index.js';
import { openTestDb, type TestDb } from './db.js';
import { sqlFixture } from './sqlFixture.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });
const make: Parameters<typeof lworld>[0] = (seed) => sqlFixture(db, seed);
const header = (r: ApiResponse, name: string): string | undefined => Object.entries(r.headers).find(([k]) => k.toLowerCase() === name)?.[1] as string | undefined;

/** A client whose transactions fail with a Postgres error code at the first statement matching `when` (earlier statements really ran, then roll back). */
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

// usr_linked is linked to ct_a; moving it to ct_free first unlinks ct_a (UPDATE ... "userId" = NULL), then links ct_free: the later statements fail after earlier ones ran.
const UNLINK_OLD = /UPDATE "Contact" SET "userId" = NULL/;
const LINK_NEW = /UPDATE "Contact" SET "userId" = \$1/;
const LOCK_CONTACT = /FROM "Contact" WHERE "id" = \$1 FOR UPDATE/;

describe('PATCH /users/{id} { contactId }: retry-safe failures are BUSY', () => {
  const attempt = async (code: string, when: RegExp, constraint?: string) => {
    const w = await lworld(make);
    try {
      const audits = async () => (await w.fx.audits()).filter((a) => a.action === 'user.contact.link' || a.action === 'user.contact.unlink').length;
      const before = { a: await w.fx.contactUserId!('ct_a'), free: await w.fx.contactUserId!('ct_free'), audits: await audits() };
      expect(before).toEqual({ a: 'usr_linked', free: null, audits: 0 });
      const api = createApi({ repo: new SqlApiStore(failing(db.client, code, when, constraint)), now: () => w.sim.now });
      const r = await api.handle({ method: 'PATCH', path: '/users/usr_linked', auth: ROOT, body: { contactId: 'ct_free' }, requestId: 'req_busy' });
      expect({ a: await w.fx.contactUserId!('ct_a'), free: await w.fx.contactUserId!('ct_free'), audits: await audits() }).toEqual(before);
      return r;
    } finally { await w.fx.close(); }
  };

  it.each([
    ['40P01', LOCK_CONTACT], ['40001', LOCK_CONTACT], ['55P03', LOCK_CONTACT], ['57014', LOCK_CONTACT],
    ['40P01', LINK_NEW], ['40001', LINK_NEW], ['55P03', LINK_NEW], ['57014', LINK_NEW],
    ['40P01', UNLINK_OLD], ['40001', UNLINK_OLD], ['55P03', UNLINK_OLD], ['57014', UNLINK_OLD],
  ] as const)('%s at %s is 503 BUSY with Retry-After: 1 and nothing is written', async (code, when) => {
    const r = await attempt(code, when);
    expect([r.status, body(r).error.code, header(r, 'retry-after')]).toEqual([503, 'BUSY', '1']);
  });

  it('an unrelated error (23503 on another constraint) is a 500, nothing is written', async () => {
    expect((await attempt('23503', LINK_NEW, 'Some_other_fkey')).status).toBe(500);
  });
  // The template/responder race constraints are retry-safe for template writes only; a User link never touches them, so a 23503 there is a real fault.
  it.each(['ResponderTemplateMember_contactId_fkey', 'Responder_contactId_fkey'])('a 23503 on %s is a 500, not BUSY, and nothing is written', async (constraint) => {
    const r = await attempt('23503', LINK_NEW, constraint);
    expect([r.status, header(r, 'retry-after')]).toEqual([500, undefined]);
  });
  it('any other error code is a 500', async () => {
    expect((await attempt('22P02', LINK_NEW)).status).toBe(500);
  });
});
