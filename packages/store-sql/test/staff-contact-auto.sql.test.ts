/**
 * Add user with a staff Contact (POST /users { staffContact }) and the first-sign-in confirmation on the SQL store (#281):
 * rollback of User + Contact + both audit rows on retry-safe failures, the stored row, and the sign-in / e-mail edit race.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApi, type ApiResponse } from '../../api/src/index.js';
import { SROOT, SU, sworld } from '../../api/test/contract/staffContactContract.js';
import { body } from '../../api/test/helpers.js';
import { SQL as MONITOR_SQL } from '../../../services/monitor/src/repo.js';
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

describe('Add user with a staff Contact', () => {
  const add = { email: 'new.hire@msp.example', name: 'Nina New', kind: 'INTERNAL', role: 'OPERATOR', staffContact: {} };
  const INSERT_USER = /INSERT INTO "User"/;
  const INSERT_CONTACT = /INSERT INTO "Contact"/;
  const AUDIT = /INSERT INTO "AuditLog"/;
  const LOCK = /pg_advisory_xact_lock/;
  const n = async (t: string) => Number((await db.client.query(`SELECT count(*)::int AS n FROM "${t}"`))[0]!.n);
  const counts = async () => ({ users: await n('User'), contacts: await n('Contact'), audits: await n('AuditLog') });
  const attempt = async (code: string, when: RegExp, constraint?: string) => {
    const w = await sworld(make);
    try {
      const before = await counts();
      const api = createApi({ repo: new SqlApiStore(failing(db.client, code, when, constraint)), now: () => w.sim.now });
      const r = await api.handle({ method: 'POST', path: '/users', auth: SROOT, body: add, requestId: 'req_add_busy' });
      expect(await counts()).toEqual(before); // User, Contact and both audit rows are rolled back together
      return r;
    } finally { await w.fx.close(); }
  };

  it.each([
    ['40P01', INSERT_USER], ['40001', INSERT_USER], ['55P03', INSERT_USER], ['57014', INSERT_USER],
    ['40P01', LOCK], ['55P03', LOCK],
    ['40P01', INSERT_CONTACT], ['40001', INSERT_CONTACT], ['55P03', INSERT_CONTACT], ['57014', INSERT_CONTACT],
    ['40001', AUDIT], ['57014', AUDIT],
  ] as const)('%s at %s is 503 BUSY with Retry-After: 1 and nothing is written', async (code, when) => {
    const r = await attempt(code, when);
    expect([r.status, body(r).error.code, header(r, 'retry-after')]).toEqual([503, 'BUSY', '1']);
  });

  it('23505 on the User e-mail is the User 409; on the Slack index the Slack 409; another unique violation a 500', async () => {
    const a = await attempt('23505', INSERT_CONTACT, 'User_email_key');
    expect([a.status, body(a).error.message]).toEqual([409, 'A user with this e-mail already exists.']);
    const b = await attempt('23505', INSERT_CONTACT, 'Contact_slackUserId_key');
    expect([b.status, body(b).error.details.field]).toEqual([409, 'slackUserId']);
    expect((await attempt('23505', INSERT_CONTACT, 'Some_other_key')).status).toBe(500);
  });

  it('the stored Contact: INTERNAL, customerId NULL, linked to the new User, lower-case e-mail, name of the User, not verified', async () => {
    const w = await sworld(make);
    try {
      const r = await w.call(SROOT, 'POST', '/users', { body: { ...add, email: 'New.Hire@MSP.example' } });
      expect(r.status).toBe(201);
      const [c] = await db.client.query(`SELECT "kind", "customerId", "userId", "name", "email", "emailVerifiedAt", "emailVerifiedVia", "active" FROM "Contact" WHERE "userId" = $1`, [body(r).id]);
      expect(c).toMatchObject({ kind: 'INTERNAL', customerId: null, userId: body(r).id, name: 'Nina New', email: 'new.hire@msp.example', emailVerifiedAt: null, emailVerifiedVia: null, active: true });
    } finally { await w.fx.close(); }
  });
});

describe('plain Add user (no staffContact): retry-safe failures are BUSY and nothing is written (PR #288 R3)', () => {
  const plain = { email: 'plain.hire@msp.example', name: 'Pat Plain', kind: 'INTERNAL', role: 'OPERATOR' };
  const n = async (t: string) => Number((await db.client.query(`SELECT count(*)::int AS n FROM "${t}"`))[0]!.n);
  it.each([
    ['40P01', /INSERT INTO "User"/], ['40001', /INSERT INTO "User"/], ['55P03', /INSERT INTO "User"/], ['57014', /INSERT INTO "User"/],
    ['40001', /INSERT INTO "AuditLog"/], ['57014', /INSERT INTO "AuditLog"/],
  ] as const)('%s at %s: 503 BUSY with Retry-After: 1, no User and no audit row', async (code, when) => {
    const w = await sworld(make);
    try {
      const before = { users: await n('User'), audits: await n('AuditLog') };
      const api = createApi({ repo: new SqlApiStore(failing(db.client, code, when)), now: () => w.sim.now });
      const r = await api.handle({ method: 'POST', path: '/users', auth: SROOT, body: plain, requestId: 'req_plain_busy' });
      expect([r.status, body(r).error.code, header(r, 'retry-after')]).toEqual([503, 'BUSY', '1']);
      expect({ users: await n('User'), audits: await n('AuditLog') }).toEqual(before);
    } finally { await w.fx.close(); }
  });
});

describe('Add user: the new ADMIN is a watcher fallback recipient before the first sign-in (PR #288 R1, D-44)', () => {
  it('an ACTIVE ADMIN made with a staff Contact is in the monitor `admins` and `contacts` queries, with an UNVERIFIED e-mail', async () => {
    const w = await sworld(make);
    try {
      const r = await w.call(SROOT, 'POST', '/users', { body: { email: 'new.admin@msp.example', name: 'Ada Admin', kind: 'INTERNAL', role: 'ADMIN', staffContact: {} } });
      expect(r.status).toBe(201);
      expect(body(r).status).toBe('ACTIVE'); // Add user never makes a PENDING user
      const admins = (await db.client.query(MONITOR_SQL.admins)).map((x) => x.id);
      expect(admins).toContain(body(r).id);
      const contacts = await db.client.query(MONITOR_SQL.contacts);
      expect(contacts.find((c) => c.userId === body(r).id)).toMatchObject({ email: 'new.admin@msp.example', emailVerifiedAt: null }); // used although unverified: the last safety net
    } finally { await w.fx.close(); }
  });
});

describe('the e-mail confirmation of the first sign-in never costs the sign-in (PR #288 R2)', () => {
  const CONFIRM = /UPDATE "Contact" SET "emailVerifiedAt" = \$2/;
  const LOOKUP = /FROM "Contact" WHERE "userId" = \$1 AND "kind" = 'INTERNAL'/;
  it.each([
    ['40P01', CONFIRM], ['40001', CONFIRM], ['55P03', CONFIRM], ['57014', CONFIRM], ['40P01', LOOKUP], ['57014', LOOKUP], ['22P02', CONFIRM],
  ] as const)('%s at %s: bindGoogleSub is still `bound`, the Google account stays bound, the Contact stays unverified, no contact.verify.sso row', async (code, when) => {
    const w = await sworld(make);
    try {
      const cid = body(await w.call(SROOT, 'POST', `/users/${SU.nogoogle.id}/staff-contact`, { body: {} })).contactId as string;
      const store = new SqlApiStore(failing(db.client, code, when));
      expect(await store.bindGoogleSub(SU.nogoogle.id, 'g-keep', w.sim.now)).toBe('bound');
      const [u] = await db.client.query(`SELECT "googleSub" FROM "User" WHERE "id" = $1`, [SU.nogoogle.id]);
      expect(u!.googleSub).toBe('g-keep');
      const [c] = await db.client.query(`SELECT "emailVerifiedAt", "emailVerifiedVia" FROM "Contact" WHERE "id" = $1`, [cid]);
      expect([c!.emailVerifiedAt, c!.emailVerifiedVia]).toEqual([null, null]);
      const audits = (await w.fx.audits()).filter((a) => a.targetId === SU.nogoogle.id || a.targetId === cid);
      expect(audits.map((a) => a.action)).toContain('user.google_bind');
      expect(audits.map((a) => a.action)).not.toContain('contact.verify.sso');
    } finally { await w.fx.close(); }
  });
});

/**
 * A client whose transaction REALLY aborts first: at the first statement for which `when` is true it sends `SELECT 1/0` (a real division_by_zero, so Postgres puts
 * the transaction in the aborted state: every later statement fails with "current transaction is aborted" until a ROLLBACK TO SAVEPOINT), then throws `code`.
 * `failing()` above throws in JS before anything is sent, which would pass without a SAVEPOINT too.
 */
function reallyAborting(client: SqlClient, code: string, when: (text: string, seen: string[]) => boolean): SqlClient {
  return {
    ...client,
    query: (t, p) => client.query(t, p),
    now: () => client.now(),
    transaction: (fn) => client.transaction((tx: SqlExecutor) => {
      const seen: string[] = [];
      return fn({
        query: async (t, p) => {
          const text = String(t);
          if (when(text, seen)) {
            seen.push(text);
            await tx.query('SELECT 1/0').catch(() => undefined);
            throw Object.assign(new Error(`simulated ${code} after a real abort`), { code });
          }
          seen.push(text);
          return tx.query(t as never, p as never) as never;
        },
      });
    }),
  } as SqlClient;
}

describe('the e-mail confirmation with a really aborted transaction (PR #288 re-review)', () => {
  const CONFIRM = (t: string) => /UPDATE "Contact" SET "emailVerifiedAt" = \$2/.test(t);
  const LOOKUP = (t: string) => /FROM "Contact" WHERE "userId" = \$1 AND "kind" = 'INTERNAL'/.test(t);
  /** the audit insert that comes AFTER the confirming UPDATE (the first AuditLog insert of the sign-in is user.google_bind) */
  const SSO_AUDIT = (t: string, seen: string[]) => /INSERT INTO "AuditLog"/.test(t) && seen.some(CONFIRM);
  const run = async (code: string, when: (t: string, seen: string[]) => boolean) => {
    const w = await sworld(make);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const cid = body(await w.call(SROOT, 'POST', `/users/${SU.nogoogle.id}/staff-contact`, { body: {} })).contactId as string;
      const store = new SqlApiStore(reallyAborting(db.client, code, when));
      expect(await store.bindGoogleSub(SU.nogoogle.id, 'g-secret-sub', w.sim.now)).toBe('bound');
      const [u] = await db.client.query(`SELECT "googleSub" FROM "User" WHERE "id" = $1`, [SU.nogoogle.id]);
      const [c] = await db.client.query(`SELECT "emailVerifiedAt", "emailVerifiedVia" FROM "Contact" WHERE "id" = $1`, [cid]);
      const actions = (await w.fx.audits()).filter((a) => a.targetId === SU.nogoogle.id || a.targetId === cid).map((a) => a.action);
      return { googleSub: u!.googleSub as string | null, verified: [c!.emailVerifiedAt, c!.emailVerifiedVia], actions, warns: warn.mock.calls.map((x) => x as unknown[]) };
    } finally { warn.mockRestore(); await w.fx.close(); }
  };

  it.each([['40P01', CONFIRM], ['40001', LOOKUP], ['57014', CONFIRM]] as const)('%s with the transaction aborted: bound, the Google account and its audit row stay, nothing is confirmed', async (code, when) => {
    const r = await run(code, when);
    expect(r.googleSub).toBe('g-secret-sub');
    expect(r.verified).toEqual([null, null]);
    expect(r.actions).toContain('user.google_bind');
    expect(r.actions).not.toContain('contact.verify.sso');
  });

  it('atomic: the UPDATE succeeded but the contact.verify.sso audit insert fails: the UPDATE is rolled back with it, the Contact stays unverified, the sign-in works', async () => {
    const r = await run('40001', SSO_AUDIT);
    expect(r.googleSub).toBe('g-secret-sub');
    expect(r.verified).toEqual([null, null]); // no "verified without an audit row"
    expect(r.actions).toContain('user.google_bind');
    expect(r.actions).not.toContain('contact.verify.sso');
  });

  it('a failure leaves one warning `user.google_bind.sso_confirm_failed` with the SQLSTATE only: no e-mail, name, sub, user or contact id, no message', async () => {
    const r = await run('40P01', CONFIRM);
    const mine = r.warns.filter((c) => c[0] === 'user.google_bind.sso_confirm_failed');
    expect(mine).toEqual([['user.google_bind.sso_confirm_failed', { code: '40P01' }]]);
    const text = JSON.stringify(r.warns);
    for (const leak of ['noah@msp.example', 'Noah', 'g-secret-sub', SU.nogoogle.id, 'simulated', 'division']) expect(text).not.toContain(leak);
  });

  it('an error without a SQLSTATE is logged with code unknown', async () => {
    const w = await sworld(make);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await w.call(SROOT, 'POST', `/users/${SU.nogoogle.id}/staff-contact`, { body: {} });
      const client = { ...db.client, query: (t: string, p: never) => db.client.query(t, p), now: () => db.client.now(), transaction: (fn: never) => db.client.transaction((tx: SqlExecutor) => (fn as (x: SqlExecutor) => Promise<unknown>)({ query: (t: string, p: never) => { if (CONFIRM(t)) throw new Error('boom with noah@msp.example'); return tx.query(t as never, p) as never; } })) } as unknown as SqlClient;
      expect(await new SqlApiStore(client).bindGoogleSub(SU.nogoogle.id, 'g-x', w.sim.now)).toBe('bound');
      expect(warn.mock.calls).toEqual([['user.google_bind.sso_confirm_failed', { code: 'unknown' }]]);
    } finally { warn.mockRestore(); await w.fx.close(); }
  });
});

describe('first sign-in confirmation races an admin e-mail edit', () => {
  it('never ends with a verified e-mail that differs from the login address', async () => {
    for (let i = 0; i < 8; i++) {
      const w = await sworld(make);
      try {
        const cid = body(await w.call(SROOT, 'POST', `/users/${SU.nogoogle.id}/staff-contact`, { body: {} })).contactId as string;
        const other = createApi({ repo: w.fx.secondRunner(), now: () => w.sim.now });
        const [bound, edit] = await Promise.all([
          w.fx.secondRunner().bindGoogleSub(SU.nogoogle.id, `g-race-${i}`, w.sim.now),
          other.handle({ method: 'PATCH', path: `/contacts/${cid}`, auth: SROOT, body: { email: 'edited@msp.example' }, requestId: `req_e_${i}` }),
        ]);
        expect(bound).toBe('bound');
        expect(edit.status).toBe(200);
        const [c] = await db.client.query(`SELECT "email", "emailVerifiedAt" FROM "Contact" WHERE "id" = $1`, [cid]);
        expect(c).toMatchObject({ email: 'edited@msp.example', emailVerifiedAt: null }); // the edit, in either order, leaves it unverified
      } finally { await w.fx.close(); }
    }
  }, 120_000);
});
