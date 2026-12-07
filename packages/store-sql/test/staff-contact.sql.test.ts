/**
 * POST /users/{id}/staff-contact on the SQL store (#281): what is really stored, retry-safe failures (503 BUSY, nothing written), and two runners at once.
 * (On PGlite the calls run one after the other and must end in an allowed result; the real race is the test:sql job against Postgres.)
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi, type ApiResponse } from '../../api/src/index.js';
import { SROOT, SU, sworld } from '../../api/test/contract/staffContactContract.js';
import { body } from '../../api/test/helpers.js';
import { SqlApiStore, type SqlClient, type SqlExecutor } from '../src/index.js';
import { openTestDb, type TestDb } from './db.js';
import { sqlFixture } from './sqlFixture.js';

let db: TestDb;
beforeAll(async () => { db = await openTestDb(); }, 120_000);
afterAll(async () => { await db?.close(); });
const make: Parameters<typeof sworld>[0] = (seed) => sqlFixture(db, seed);
const header = (r: ApiResponse, name: string): string | undefined => Object.entries(r.headers).find(([k]) => k.toLowerCase() === name)?.[1] as string | undefined;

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

const contactRows = async () => db.client.query(`SELECT "id", "kind", "customerId", "userId", "name", "email", "slackUserId", "emailVerifiedAt", "emailVerifiedVia", "slackVerifiedAt", "active" FROM "Contact" WHERE "userId" = $1`, [SU.gina.id]);

describe('the stored Contact', () => {
  it('kind INTERNAL, customerId NULL, name and lower-case e-mail of the User, linked, active, e-mail verified via sso, Slack not verified', async () => {
    const w = await sworld(make);
    try {
      await db.client.query(`UPDATE "User" SET "email" = 'Gina.G@MSP.example' WHERE "id" = $1`, [SU.gina.id]);
      const r = await w.call(SROOT, 'POST', `/users/${SU.gina.id}/staff-contact`, { body: { slackUserId: 'U01ABCDEF' } });
      expect(r.status).toBe(201);
      const rows = await contactRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: body(r).contactId, kind: 'INTERNAL', customerId: null, userId: SU.gina.id, name: 'Gina Google', email: 'gina.g@msp.example', slackUserId: 'U01ABCDEF', emailVerifiedVia: 'sso', slackVerifiedAt: null, active: true });
      expect(rows[0]!.emailVerifiedAt).not.toBeNull();
    } finally { await w.fx.close(); }
  });

  it('an unverified one has no emailVerifiedAt and no via', async () => {
    const w = await sworld(make);
    try {
      expect((await w.call(SROOT, 'POST', `/users/${SU.nogoogle.id}/staff-contact`, { body: {} })).status).toBe(201);
      const [c] = await db.client.query(`SELECT "emailVerifiedAt", "emailVerifiedVia" FROM "Contact" WHERE "userId" = $1`, [SU.nogoogle.id]);
      expect([c!.emailVerifiedAt, c!.emailVerifiedVia]).toEqual([null, null]);
    } finally { await w.fx.close(); }
  });

  it('the e-mail match is case-insensitive in SQL too: an INTERNAL Contact stored in capitals blocks; a CUSTOMER one does not', async () => {
    const w = await sworld(make);
    try {
      const [c] = await db.client.query(`SELECT "email" FROM "Contact" WHERE "id" = 'ct_dora_old'`);
      expect(c!.email).toBe('Dora@MSP.example');
      expect((await w.call(SROOT, 'POST', `/users/${SU.dup.id}/staff-contact`, { body: {} })).status).toBe(409);
      expect((await w.call(SROOT, 'POST', `/users/${SU.both.id}/staff-contact`, { body: {} })).status).toBe(201);
    } finally { await w.fx.close(); }
  });
});

describe('retry-safe failures are 503 BUSY with Retry-After: 1 and write nothing', () => {
  const LOCK_USER = /FROM "User" WHERE "id" = \$1 FOR UPDATE/;
  const EMAIL_LOCK = /pg_advisory_xact_lock/;
  const INSERT = /INSERT INTO "Contact"/;
  const AUDIT = /INSERT INTO "AuditLog"/;
  const attempt = async (code: string, when: RegExp, constraint?: string) => {
    const w = await sworld(make);
    try {
      const counts = async () => ({ contacts: Number((await db.client.query(`SELECT count(*)::int AS n FROM "Contact"`))[0]!.n), audits: (await w.fx.audits()).filter((a) => a.action === 'user.contact.create_link').length });
      const before = await counts();
      const api = createApi({ repo: new SqlApiStore(failing(db.client, code, when, constraint)), now: () => w.sim.now });
      const r = await api.handle({ method: 'POST', path: `/users/${SU.gina.id}/staff-contact`, auth: SROOT, body: {}, requestId: 'req_busy' });
      expect(await counts()).toEqual(before);
      expect(await contactRows()).toHaveLength(0);
      return r;
    } finally { await w.fx.close(); }
  };
  it.each([
    ['40P01', LOCK_USER], ['40001', LOCK_USER], ['55P03', LOCK_USER], ['57014', LOCK_USER],
    ['40P01', EMAIL_LOCK], ['55P03', EMAIL_LOCK],
    ['40P01', INSERT], ['40001', INSERT], ['55P03', INSERT], ['57014', INSERT],
    ['40001', AUDIT], ['57014', AUDIT],
  ] as const)('%s at %s', async (code, when) => {
    const r = await attempt(code, when);
    expect([r.status, body(r).error.code, header(r, 'retry-after')]).toEqual([503, 'BUSY', '1']);
  });

  it('23505 on the User link index is 409 ALREADY_LINKED; on the Slack index 409 ALREADY_EXISTS (field slackUserId); another unique violation is a 500', async () => {
    const a = await attempt('23505', INSERT, 'Contact_userId_key');
    expect([a.status, body(a).error.code]).toEqual([409, 'ALREADY_LINKED']);
    const b = await attempt('23505', INSERT, 'Contact_slackUserId_key');
    expect([b.status, body(b).error.code, body(b).error.details.field]).toEqual([409, 'ALREADY_EXISTS', 'slackUserId']);
    expect((await attempt('23505', INSERT, 'Some_other_key')).status).toBe(500);
  });
  it('an unrelated error is a 500 and nothing is written', async () => {
    expect((await attempt('22P02', INSERT)).status).toBe(500);
  });
});

describe('two runners at the same time', () => {
  it('one User: exactly one 201 and one 409 ALREADY_LINKED; one Contact', async () => {
    for (let i = 0; i < 5; i++) {
      const w = await sworld(make);
      try {
        const other = createApi({ repo: w.fx.secondRunner(), now: () => w.sim.now });
        const [a, b] = await Promise.all([
          w.call(SROOT, 'POST', `/users/${SU.gina.id}/staff-contact`, { body: {} }),
          other.handle({ method: 'POST', path: `/users/${SU.gina.id}/staff-contact`, auth: { ...SROOT, userId: 'usr_admin2' }, body: {}, requestId: `req_s_${i}` }),
        ]);
        expect([a.status, b.status].sort(), JSON.stringify([a.body, b.body])).toEqual([201, 409]);
        expect(body(a.status === 409 ? a : b).error.code).toBe('ALREADY_LINKED');
        expect(await contactRows()).toHaveLength(1);
      } finally { await w.fx.close(); }
    }
  }, 120_000);

  it('two Users, one Slack id: exactly one 201, the other 409 ALREADY_EXISTS on slackUserId (never a 5xx)', async () => {
    for (let i = 0; i < 5; i++) {
      const w = await sworld(make);
      try {
        const other = createApi({ repo: w.fx.secondRunner(), now: () => w.sim.now });
        const [a, b] = await Promise.all([
          w.call(SROOT, 'POST', `/users/${SU.gina.id}/staff-contact`, { body: { slackUserId: 'U0RACE001' } }),
          other.handle({ method: 'POST', path: `/users/${SU.slacky.id}/staff-contact`, auth: SROOT, body: { slackUserId: 'U0RACE001' }, requestId: `req_r_${i}` }),
        ]);
        expect([a.status, b.status].sort(), JSON.stringify([a.body, b.body])).toEqual([201, 409]);
        expect(body(a.status === 409 ? a : b).error.details.field).toBe('slackUserId');
      } finally { await w.fx.close(); }
    }
  }, 120_000);
});
