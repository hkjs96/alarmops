// Tests of the demo audit history in db/scripts/demo-data.mjs. The history is its own action (`seed-history`, export seedHistory), not part
// of `seed`: two demo Users (demo_usr_1, demo_usr_2), 60 contact.reveal / ContactRevealLog pairs and 60 user.contact.link / unlink AuditLog
// rows, so that Settings > Audit log (Contact reveals, Login <-> staff links) has something to list. `seed` itself writes none of it.
// `npm test -w @alarmops/db` runs them.
// Written from the acceptance criteria, before the implementation: every expected value comes from the criteria
// (counts, ids, shapes, windows, the chain rules), never from what the implementation returns.
// The helpers up to the "history tests" line are copied from demo-data.test.mjs (importing that file would run its tests a second time).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seed, seedHistory, remove, runCli, MESSAGES, DemoDataError } from './demo-data.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const read = (p) => fs.readFileSync(path.join(repo, p), 'utf8');

// ───────────────────────────── helpers ─────────────────────────────

const NOW = new Date('2026-11-30T03:00:00.000Z');
const H = 3600_000;
const LINK_EMAIL = 'Dev.Admin@Corp.Example';       // stored lower case on the User: the match must ignore case
const USER_ID = 'usr_leakprobe_7f3a';
const DIRECT_URL = 'postgresql://svc_probe:pw-s3cr3t-probe@db.leakprobe.example:5432/postgres';

async function openDb() {
  const { PGlite } = await import('@electric-sql/pglite');
  const { citext } = await import('@electric-sql/pglite/contrib/citext');
  const db = new PGlite({ extensions: { citext } });
  const dir = path.join(repo, 'db/prisma/migrations');
  for (const m of fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    await db.exec(fs.readFileSync(path.join(dir, m, 'migration.sql'), 'utf8'));
  }
  return db;
}
const q = async (db, text, params) => (await db.query(text, params)).rows;

/** Every row of every table as sorted JSON strings. Equal dumps = nothing changed anywhere. */
async function dump(db) {
  const tables = (await q(db, `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename`)).map((r) => r.tablename);
  const out = {};
  for (const t of tables) out[t] = (await q(db, `SELECT to_jsonb(x)::text AS j FROM "${t}" x`)).map((r) => r.j).sort();
  return out;
}
const startsDemo = (s) => typeof s === 'string' && s.startsWith('demo_');
/** Rows outside the demo range: id starts with demo_, belongs to a demo rotation, or belongs to a demo Contact (ContactScope, ChannelVerification). */
async function dumpOutside(db) {
  const all = await dump(db);
  const inDemo = {
    Contact: (r) => startsDemo(r.id),
    Rotation: (r) => startsDemo(r.id),
    RotationMember: (r) => startsDemo(r.rotationId),
    RotationPin: (r) => startsDemo(r.rotationId) || startsDemo(r.id),
    Override: (r) => startsDemo(r.rotationId) || startsDemo(r.id),
    ContactScope: (r) => startsDemo(r.contactId),
    ChannelVerification: (r) => startsDemo(r.contactId),
  };
  const out = {};
  for (const [t, rows] of Object.entries(all)) out[t] = inDemo[t] ? rows.filter((j) => !inDemo[t](JSON.parse(j))) : rows;
  return out;
}

function capture() {
  const lines = [];
  const f = (...a) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  return { log: f, errLog: f, lines, text: () => lines.join('\n') };
}

const CONTROL = /^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|SET\b)/i;
/**
 * The client wrapped so that the `failAt`-th data statement (control statements such as BEGIN / COMMIT / SET are not counted) is
 * replaced by a statement that fails in Postgres. failAt = Infinity only counts.
 */
function wrapFailing(db, failAt = Infinity) {
  const state = { n: 0 };
  const step = (t) => { if (CONTROL.test(t)) return t; state.n += 1; return state.n === failAt ? 'SELECT 1 FROM "no_such_table_demo_probe"' : t; };
  const wrap = (target) => ({
    query: (t, p) => target.query(step(t), p),
    exec: (t) => target.exec(step(t)),
    transaction: target.transaction ? (fn) => target.transaction((tx) => fn(wrap(tx))) : undefined,
    close: async () => {}, end: async () => {}, release: () => {},
  });
  return { client: wrap(db), state };
}
/** A client that passes everything through and ignores close / end, so the test can look at the DB afterwards. */
const keepOpen = (db) => wrapFailing(db).client;

/** seed only (the base demo data, no history). */
async function seededBase(opts = {}) {
  const db = await openDb();
  const r = await seed(db, { now: NOW, ...opts });
  assert.equal(r.code, 'SEEDED');
  return db;
}
/** seed, then seed-history. */
async function seeded(opts = {}) {
  const db = await seededBase(opts);
  const r = await seedHistory(db, { now: NOW, ...capture() });
  assert.equal(r.code, 'SEEDED');
  return db;
}

/** Rows that belong to nobody's demo: a User with its own Contact, look-alike ids, another rotation. */
async function outsiders(db) {
  await q(db, `INSERT INTO "Customer"("id","name","slug","updatedAt") VALUES ('cus_x','Customer X','customer-x', now())`);
  await q(db, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ('u_plain','plain@corp.example','Plain', now())`);
  await q(db, `INSERT INTO "Contact"("id","kind","userId","name","email","phone","updatedAt") VALUES
    ('ct_user','INTERNAL','u_plain','Plain','plain@corp.example',NULL, now()),
    ('demoX1','INTERNAL',NULL,'Look alike 1',NULL,NULL, now()),
    ('demo-1','INTERNAL',NULL,'Look alike 2',NULL,NULL, now())`);
  await q(db, `INSERT INTO "Rotation"("id","scope","name","cadence","handoverDow","handoverMin","anchorAt") VALUES
    ('rot_other','MSP','Other desk','DAILY',1,0,'2026-11-01T00:00:00Z'),
    ('demoXrot','MSP','Look alike rotation','WEEKLY',1,0,'2026-11-01T00:00:00Z')`);
  await q(db, `INSERT INTO "RotationMember"("rotationId","contactId","order") VALUES ('rot_other','ct_user',0), ('demoXrot','demoX1',0)`);
  await q(db, `INSERT INTO "Override"("id","rotationId","contactId","startAt","endAt","createdBy","kind") VALUES ('ov_other','rot_other','ct_user','2026-12-01T00:00:00Z','2026-12-02T00:00:00Z','u_plain','COVER')`);
  await q(db, `INSERT INTO "ContactScope"("id","customerId","contactId","scopeType","scopeId","role") VALUES ('cs_user','cus_x','ct_user','CUSTOMER','cus_x','NOTIFY')`);
  await q(db, `INSERT INTO "Responder"("customerId","contactId") VALUES ('cus_x','demoX1')`);
}
/** Rows that hang on the demo Contact / rotation and are removed with it. */
async function demoDependents(db) {
  await q(db, `INSERT INTO "ContactScope"("id","customerId","contactId","scopeType","scopeId","role") VALUES ('cs_demo','cus_x','demo_ct_1','CUSTOMER','cus_x','NOTIFY')`);
  await q(db, `INSERT INTO "ChannelVerification"("id","contactId","channel","tokenHash","sentAt","expiresAt","via") VALUES ('cv_demo','demo_ct_1','EMAIL','hash-demo-probe', now(), now() + interval '1 day', 'test')`);
}
async function incident(db) {
  await q(db, `INSERT INTO "Incident"("id","axis","title","severity","triggeredAt") VALUES ('inc_x','axis-x','t','SEV_3', now())`);
}
async function pagingConfig(db) {
  await q(db, `INSERT INTO "PagingConfig"("id","customerId","scopeType","scopeId","style","plan","updatedAt") VALUES ('pc_x','cus_x','CUSTOMER','cus_x','CUSTOM','STANDARD', now())`);
}

/** Each case: a row outside the demo range that points at demo data. remove must refuse and change nothing. */
const BLOCKERS = [
  { name: 'EscalationStep PERSON -> demo Contact', table: 'EscalationStep', count: 1,
    setup: async (db) => { await pagingConfig(db); await q(db, `INSERT INTO "EscalationStep"("id","pagingConfigId","index","atMin","targetType","targetId") VALUES ('es_x','pc_x',0,0,'PERSON','demo_ct_2')`); } },
  { name: 'EscalationStep ROTATION -> demo_rot_1', table: 'EscalationStep',
    setup: async (db) => { await pagingConfig(db); await q(db, `INSERT INTO "EscalationStep"("id","pagingConfigId","index","atMin","targetType","targetId") VALUES ('es_x','pc_x',0,0,'ROTATION','demo_rot_1')`); } },
  { name: 'NotificationJob.contactId', table: 'NotificationJob', column: 'contactId',
    setup: async (db) => { await incident(db); await q(db, `INSERT INTO "NotificationJob"("id","idempotencyKey","incidentId","purpose","channel","targetRef","nextAttemptAt","payload","dueAt","contactId") VALUES ('nj_x','k1','inc_x','INITIAL','EMAIL','t', now(), '{}', now(), 'demo_ct_1')`); } },
  { name: 'NotificationLog.contactId', table: 'NotificationLog', column: 'contactId',
    setup: async (db) => { await incident(db); await q(db, `INSERT INTO "NotificationLog"("id","incidentId","channel","status","targetSummary","targetKind","contactId") VALUES ('nl_x','inc_x','EMAIL','SENT','t','STAFF','demo_ct_1')`); } },
  { name: 'RemediationRequest.decidedBy', table: 'RemediationRequest', column: 'decidedBy',
    setup: async (db) => {
      await q(db, `INSERT INTO "CloudAccount"("id","customerId","awsAccountId","externalId","readerRoleArn","eventForwarderRoleArn","updatedAt") VALUES ('ca_x','cus_x','123456789012','ext-x','arn:aws:iam::123456789012:role/r','arn:aws:iam::123456789012:role/e', now())`);
      await q(db, `INSERT INTO "Resource"("id","customerId","cloudAccountId","region","resourceType","resourceArn","resourceKey","lastSeenAt","updatedAt") VALUES ('res_x','cus_x','ca_x','ap-northeast-2','ec2','arn:aws:ec2:x','i-1', now(), now())`);
      await q(db, `INSERT INTO "RemediationRequest"("id","customerId","cloudAccountId","resourceId","trigger","action","status","requestedAt","decidedBy","decidedAt") VALUES ('rr_x','cus_x','ca_x','res_x','{}','EC2_STOP','PENDING_APPROVAL', now(), NULL, NULL)`);
      // the insert guard (migration 0007) only admits an undecided request; the decision is a later UPDATE
      await q(db, `UPDATE "RemediationRequest" SET "status" = 'REJECTED', "decidedBy" = 'demo_ct_3', "decidedAt" = now(), "version" = 1 WHERE "id" = 'rr_x'`);
    } },
  { name: 'Assignment.contactId', table: 'Assignment', column: 'contactId',
    setup: async (db) => { await q(db, `INSERT INTO "Assignment"("id","customerId","scopeType","scopeId","contactId","order") VALUES ('as_x','cus_x','CUSTOMER','cus_x','demo_ct_1',0)`); } },
  { name: 'Responder', table: 'Responder',
    setup: async (db) => { await q(db, `INSERT INTO "Responder"("customerId","contactId") VALUES ('cus_x','demo_ct_1')`); } },
  { name: 'ResponderTemplateMember', table: 'ResponderTemplateMember',
    setup: async (db) => { await q(db, `INSERT INTO "ResponderTemplate"("id","name","updatedAt") VALUES ('rt_x','T', now())`); await q(db, `INSERT INTO "ResponderTemplateMember"("templateId","contactId") VALUES ('rt_x','demo_ct_1')`); } },
  { name: 'RotationMember of another rotation', table: 'RotationMember',
    setup: async (db) => { await q(db, `INSERT INTO "RotationMember"("rotationId","contactId","order") VALUES ('rot_other','demo_ct_1',5)`); } },
  { name: 'RotationPin of another rotation', table: 'RotationPin',
    setup: async (db) => { await q(db, `INSERT INTO "RotationPin"("id","rotationId","contactId","startAt","endAt") VALUES ('pin_x','rot_other','demo_ct_1','2026-12-05T00:00:00Z','2026-12-06T00:00:00Z')`); } },
  { name: 'Override.contactId of another rotation', table: 'Override',
    setup: async (db) => { await q(db, `INSERT INTO "Override"("id","rotationId","contactId","startAt","endAt","createdBy","kind") VALUES ('ov_x','rot_other','demo_ct_1','2026-12-05T00:00:00Z','2026-12-06T00:00:00Z','u','COVER')`); } },
  { name: 'Override.fromContactId of another rotation', table: 'Override',
    setup: async (db) => { await q(db, `INSERT INTO "Override"("id","rotationId","contactId","fromContactId","startAt","endAt","createdBy","kind") VALUES ('ov_x','rot_other','ct_user','demo_ct_1','2026-12-05T00:00:00Z','2026-12-06T00:00:00Z','u','COVER')`); } },
  { name: 'Leave.contactId', table: 'Leave',
    setup: async (db) => { await q(db, `INSERT INTO "Leave"("id","contactId","replacementId","startDate","endDate","createdBy") VALUES ('lv_x','demo_ct_1','ct_user','2026-12-01','2026-12-02','u')`); } },
  { name: 'Leave.replacementId', table: 'Leave',
    setup: async (db) => { await q(db, `INSERT INTO "Leave"("id","contactId","replacementId","startDate","endDate","createdBy") VALUES ('lv_x','ct_user','demo_ct_1','2026-12-01','2026-12-02','u')`); } },
];
async function blockedDb(c) {
  const db = await seeded();
  await outsiders(db);
  await c.setup(db);
  return db;
}
async function countStatements(prepare, action) {
  const db = await openDb();
  await prepare(db);
  const { client, state } = wrapFailing(db);
  await action(client);
  assert.ok(state.n > 1, 'the action issues several data statements');
  return state.n;
}

// ───────────────────────────── history tests ─────────────────────────────

const DAY = 24 * H;
const DEMO_USERS = ['demo_usr_1', 'demo_usr_2'];
const DEMO_CONTACTS = ['demo_ct_1', 'demo_ct_2', 'demo_ct_3'];
const D = (col) => `"${col}" LIKE 'demo\\_%' ESCAPE '\\'`;
const notD = (col) => `"${col}" NOT LIKE 'demo\\_%' ESCAPE '\\'`;
const ms = (v) => new Date(v).getTime();
const count = async (db, table, where = 'true') => (await q(db, `SELECT count(*)::int AS n FROM "${table}" WHERE ${where}`))[0].n;

const lkRows = (db) => q(db, `SELECT * FROM "AuditLog" WHERE "id" LIKE 'demo\\_aud\\_lk\\_%' ESCAPE '\\' ORDER BY "at", "id"`);
const rvAudits = (db) => q(db, `SELECT * FROM "AuditLog" WHERE "id" LIKE 'demo\\_aud\\_rv\\_%' ESCAPE '\\' ORDER BY "at", "id"`);
const crlRows = (db) => q(db, `SELECT * FROM "ContactRevealLog" WHERE "id" LIKE 'demo\\_crl\\_%' ESCAPE '\\' ORDER BY "at", "id"`);
const cid = (v) => (v === null || v === undefined ? null : v.contactId ?? null);

/** dumpOutside, with the three history tables restricted to ids that do not start with demo_. */
async function dumpOutsideAll(db) {
  const out = await dumpOutside(db);
  for (const t of ['AuditLog', 'ContactRevealLog', 'User']) out[t] = out[t].filter((j) => !startsDemo(JSON.parse(j).id));
  return out;
}

let cached;
/** One seeded DB shared by the read-only tests (seed is deterministic for a given now). */
async function shared() { return (cached ??= seeded()); }

test('seed alone writes no history: no User, ContactRevealLog or AuditLog row and no history key in inserted', async () => {
  const db = await openDb();
  const r = await seed(db, { now: NOW, ...capture() });
  assert.equal(r.code, 'SEEDED');
  assert.deepEqual(Object.keys(r.inserted).sort(), ['Contact', 'Override', 'Rotation', 'RotationMember']);
  for (const t of ['User', 'ContactRevealLog', 'AuditLog']) assert.equal(await count(db, t), 0, t);
});

test('seed-history after seed: SEEDED with inserted User 2, ContactRevealLog 60, AuditLog 120 and the demo_aud_lk_ / demo_aud_rv_ / demo_crl_ ids', async () => {
  const db = await seededBase();
  const r = await seedHistory(db, { now: NOW, ...capture() });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'SEEDED');
  assert.deepEqual(r.inserted, { User: 2, ContactRevealLog: 60, AuditLog: 120 });
  assert.equal((await lkRows(db)).length, 60);
  assert.equal((await rvAudits(db)).length, 60);
  assert.equal((await crlRows(db)).length, 60);
  assert.equal(await count(db, 'AuditLog'), 120);
  assert.equal(await count(db, 'ContactRevealLog'), 60);
  assert.equal(await count(db, 'User'), 2);
  const lk = await lkRows(db);
  assert.ok(lk.every((x) => x.action === 'user.contact.link' || x.action === 'user.contact.unlink'));
  assert.ok((await rvAudits(db)).every((x) => x.action === 'contact.reveal'));
});

test('seed-history without the demo base data is BLOCKED (NO_DEMO_BASE, MESSAGES.historyNeedsSeed) and changes nothing; so is a base missing one of demo_ct_1..3', async () => {
  const db = await openDb();
  const before = await dump(db);
  const out = capture();
  const r = await seedHistory(db, { now: NOW, ...out });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'NO_DEMO_BASE');
  assert.ok(out.text().includes(MESSAGES.historyNeedsSeed), out.text());
  assert.ok(MESSAGES.historyNeedsSeed.startsWith('BLOCKED:'));
  assert.deepEqual(await dump(db), before);

  const c = await cliRun({ DEMO_ACTION: 'seed-history', DEMO_CONFIRM: 'seed-history' }, db);
  assert.equal(c.code, 1, c.text);
  assert.ok(c.text.includes(MESSAGES.historyNeedsSeed), c.text);
  assert.ok(!c.text.includes(DB_ERROR_LINE), c.text);
  assert.deepEqual(await dump(db), before);

  for (const missing of DEMO_CONTACTS) {
    const d = await seededBase();
    await q(d, `DELETE FROM "RotationMember" WHERE "contactId" = $1`, [missing]);
    await q(d, `DELETE FROM "Contact" WHERE "id" = $1`, [missing]);
    const b = await dump(d);
    const x = await seedHistory(d, { now: NOW, ...capture() });
    assert.equal(x.code, 'NO_DEMO_BASE', missing);
    assert.deepEqual(await dump(d), b, missing);
  }
});

test('seed, seed-history, remove: no demo_ history row is left and the demo Users stay DISABLED', async () => {
  const db = await seeded();
  const r = await remove(db, { ...capture() });
  assert.equal(r.code, 'REMOVED');
  assert.equal(await count(db, 'AuditLog', D('id')), 0);
  assert.equal(await count(db, 'ContactRevealLog', D('id')), 0);
  assert.equal(await count(db, 'Contact', D('id')), 0);
  const users = await q(db, `SELECT "id", "status" FROM "User" ORDER BY "id"`);
  assert.deepEqual(users, [{ id: 'demo_usr_1', status: 'DISABLED' }, { id: 'demo_usr_2', status: 'DISABLED' }]);
});

test('every new AuditLog / ContactRevealLog / User row has a demo_ id; the only other row a seed writes is the aud_ link row of LINKED', async () => {
  const db = await seeded();
  for (const t of ['AuditLog', 'ContactRevealLog', 'User']) assert.equal(await count(db, t, notD('id')), 0, t);
  assert.equal(await count(db, 'AuditLog', D('id')), 120);
  assert.equal(await count(db, 'ContactRevealLog', D('id')), 60);
  assert.equal(await count(db, 'User', D('id')), 2);

  const db2 = await openDb();
  await q(db2, `INSERT INTO "User"("id","email","name","status","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin','ACTIVE', now())`, [USER_ID]);
  const r = await seed(db2, { now: NOW, linkEmail: LINK_EMAIL, ...capture() });
  assert.equal(r.link, 'LINKED');
  assert.equal((await seedHistory(db2, { now: NOW, ...capture() })).code, 'SEEDED');
  const extra = await q(db2, `SELECT * FROM "AuditLog" WHERE ${notD('id')}`);
  assert.equal(extra.length, 1);
  assert.ok(extra[0].id.startsWith('aud_'), extra[0].id);
  assert.equal(extra[0].action, 'user.contact.link');
  assert.equal(await count(db2, 'ContactRevealLog', notD('id')), 0);
  assert.deepEqual((await q(db2, `SELECT "id" FROM "User" WHERE ${notD('id')}`)).map((u) => u.id), [USER_ID]);
});

test('the demo Users are exactly demo_usr_1 and demo_usr_2: DISABLED, no customer, no googleSub, never signed in, @example.com with the demo-reviewer- prefix, (demo) in the name', async () => {
  const db = await shared();
  const users = await q(db, `SELECT * FROM "User" ORDER BY "id"`);
  assert.deepEqual(users.map((u) => u.id), DEMO_USERS);
  for (const u of users) {
    assert.equal(u.status, 'DISABLED');
    assert.equal(u.customerId, null);
    assert.equal(u.googleSub, null);
    assert.equal(u.lastLoginAt, null);
    assert.match(u.email, /^demo-reviewer-[12]@example\.com$/);
    assert.ok(u.name.includes('(demo)'), u.name);
  }
});

test('the 60 link rows: customerId NULL, targetType User, SYSTEM actor without id, target a demo User, before / after = { contactId } only, no @ in the row', async () => {
  const rows = await lkRows(await shared());
  assert.equal(rows.length, 60);
  for (const r of rows) {
    assert.equal(r.customerId, null);
    assert.equal(r.targetType, 'User');
    assert.equal(r.actorType, 'SYSTEM');
    assert.equal(r.actorId, null);
    assert.ok(DEMO_USERS.includes(r.targetId), r.targetId);
    for (const side of [r.before, r.after]) {
      assert.ok(side !== null && typeof side === 'object' && !Array.isArray(side), JSON.stringify(side));
      assert.deepEqual(Object.keys(side), ['contactId']);
      assert.ok(side.contactId === null || typeof side.contactId === 'string');
    }
    assert.ok(!JSON.stringify(r).includes('@'), r.id);
  }
});

test('chain 1: before.contactId differs from after.contactId; link rows have an after, unlink rows have a before and no after', async () => {
  const rows = await lkRows(await shared());
  assert.equal(rows.length, 60);
  for (const r of rows) {
    assert.notEqual(cid(r.before), cid(r.after), r.id);
    if (r.action === 'user.contact.link') assert.notEqual(cid(r.after), null, r.id);
    else {
      assert.equal(r.action, 'user.contact.unlink');
      assert.notEqual(cid(r.before), null, r.id);
      assert.equal(cid(r.after), null, r.id);
    }
  }
});

test('chain 2: per User by (at, id) the first before is null, each before is the previous after, and the last row is an unlink', async () => {
  const rows = await lkRows(await shared());
  for (const u of DEMO_USERS) {
    const mine = rows.filter((r) => r.targetId === u);
    assert.ok(mine.length > 0, `${u} has rows`);
    let prev = null;
    for (const r of mine) { assert.equal(cid(r.before), prev, `${u} ${r.id}`); prev = cid(r.after); }
    assert.equal(mine[mine.length - 1].action, 'user.contact.unlink', u);
  }
});

test('chain 3: replayed in time order the two Users never hold the same Contact at once; only demo_ct_1..3 appear', async () => {
  const rows = await lkRows(await shared());
  assert.equal(rows.length, 60);
  const cur = { demo_usr_1: null, demo_usr_2: null };
  const used = new Set();
  for (const r of rows) {
    assert.equal(cid(r.before), cur[r.targetId], r.id);
    cur[r.targetId] = cid(r.after);
    for (const c of [cid(r.before), cid(r.after)]) if (c !== null) used.add(c);
    if (cur.demo_usr_1 !== null) assert.notEqual(cur.demo_usr_1, cur.demo_usr_2, `both on ${cur.demo_usr_1} after ${r.id}`);
  }
  for (const c of used) assert.ok(DEMO_CONTACTS.includes(c), c);
  assert.ok(!used.has('demo_ct_4'));
});

test('reveal rows: demo_ct_1..3 with the Contact name, PHONE or EMAIL, no customer, nobody notified, reason with "demo data", EMERGENCY 20 and NORMAL 40', async () => {
  const db = await shared();
  const rows = await crlRows(db);
  assert.equal(rows.length, 60);
  const names = Object.fromEntries((await q(db, `SELECT "id", "name" FROM "Contact"`)).map((c) => [c.id, c.name]));
  for (const r of rows) {
    assert.ok(DEMO_CONTACTS.includes(r.contactId), r.contactId);
    assert.equal(r.contactName, names[r.contactId]);
    assert.ok(['PHONE', 'EMAIL'].includes(r.channel), r.channel);
    assert.equal(r.customerId, null);
    assert.deepEqual(r.notifiedContactIds, []);
    assert.ok(typeof r.reason === 'string' && r.reason.includes('demo data'), String(r.reason));
  }
  assert.equal(rows.filter((r) => r.mode === 'EMERGENCY').length, 20);
  assert.equal(rows.filter((r) => r.mode === 'NORMAL').length, 40);
});

test('reveal rows: actorUserId is demo_usr_1 or demo_usr_2 only, never a linked or other User', async () => {
  const db = await openDb();
  await q(db, `INSERT INTO "User"("id","email","name","status","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin','ACTIVE', now())`, [USER_ID]);
  const r = await seed(db, { now: NOW, linkEmail: LINK_EMAIL, ...capture() });
  assert.equal(r.link, 'LINKED');
  assert.equal((await seedHistory(db, { now: NOW, ...capture() })).code, 'SEEDED');
  const actors = (await q(db, `SELECT DISTINCT "actorUserId" FROM "ContactRevealLog"`)).map((x) => x.actorUserId);
  assert.ok(actors.length > 0);
  for (const a of actors) assert.ok(DEMO_USERS.includes(a), a);
  assert.ok(!actors.includes(USER_ID));
});

test('every reveal row has exactly one contact.reveal AuditLog pair with the same at, actor, target and after { revealLogId, mode }', async () => {
  const db = await shared();
  const crl = await crlRows(db);
  const audits = await rvAudits(db);
  assert.equal(crl.length, 60);
  assert.equal(audits.length, crl.length);
  for (const r of crl) {
    const pair = audits.filter((a) => a.after && a.after.revealLogId === r.id);
    assert.equal(pair.length, 1, r.id);
    const [a] = pair;
    assert.equal(a.action, 'contact.reveal');
    assert.equal(ms(a.at), ms(r.at));
    assert.equal(a.actorId, r.actorUserId);
    assert.equal(a.targetId, r.contactId);
    assert.equal(a.targetType, 'Contact');
    assert.equal(a.customerId, null);
    assert.deepEqual(a.after, { revealLogId: r.id, mode: r.mode });
  }
});

test('every demo row is within [now - 30 days, now]; the last 24 hours have EMERGENCY >= 2, NORMAL >= 2 and a link row; >= 50 reveals are older', async () => {
  const db = await shared();
  const lo = NOW.getTime() - 30 * DAY;
  const hi = NOW.getTime();
  const crl = await crlRows(db);
  const lk = await lkRows(db);
  const rv = await rvAudits(db);
  for (const r of [...crl, ...lk, ...rv]) assert.ok(ms(r.at) >= lo && ms(r.at) <= hi, `${r.id} ${new Date(r.at).toISOString()}`);
  const recent = (r) => ms(r.at) > hi - DAY;
  assert.ok(crl.filter((r) => recent(r) && r.mode === 'EMERGENCY').length >= 2);
  assert.ok(crl.filter((r) => recent(r) && r.mode === 'NORMAL').length >= 2);
  assert.ok(lk.filter(recent).length >= 1);
  assert.ok(crl.filter((r) => !recent(r)).length >= 50);
});

test('per author no 60 s window holds more than 30 reveals and no 3600 s window more than 10 EMERGENCY reveals (REVEAL_LIMITS)', async () => {
  const crl = await crlRows(await shared());
  assert.equal(crl.length, 60);
  const by = {};
  for (const r of crl) (by[r.actorUserId] ??= []).push(r);
  for (const [actor, rows] of Object.entries(by)) {
    for (const end of rows) {
      const t = ms(end.at);
      const inWin = (sec, only) => rows.filter((r) => ms(r.at) <= t && ms(r.at) > t - sec * 1000 && (!only || r.mode === only)).length;
      assert.ok(inWin(60) <= 30, `${actor} 60 s window ending ${end.id}`);
      assert.ok(inWin(3600, 'EMERGENCY') <= 10, `${actor} 3600 s EMERGENCY window ending ${end.id}`);
    }
  }
});

test('the app list queries read the rows: revealLog (customerIds null, limit 50) and userContactLinkLog (limit 50) give 50 rows and hasMore', async () => {
  const db = await shared();
  // The same SQL as SqlApiStore.revealLog / userContactLinkLog in packages/store-sql/src/apiRepo.ts (no filter, first page, LIMIT limit + 1).
  const limit = 50;
  const reveal = await q(db,
    `SELECT l."id", l."at", l."mode", l."channel", l."reason", l."actorUserId", l."actorRole", u."name" AS "actorName", l."contactId", l."contactName", l."notifiedContactIds",
            cu."id" AS "cid",
            COALESCE((SELECT jsonb_agg(jsonb_build_object('contactId', n."id", 'name', n."name") ORDER BY x.ord) FROM unnest(l."notifiedContactIds") WITH ORDINALITY AS x(id, ord) JOIN "Contact" n ON n."id" = x.id), '[]'::jsonb) AS "notified"
       FROM "ContactRevealLog" l JOIN "User" u ON u."id" = l."actorUserId" LEFT JOIN "Customer" cu ON cu."id" = l."customerId"
      ORDER BY l."at" DESC, l."id" DESC LIMIT $1`, [limit + 1]);
  assert.equal(reveal.slice(0, limit).length, 50);
  assert.equal(reveal.length > limit, true);
  assert.ok(reveal.slice(0, limit).every((r) => r.actorName && r.actorName.includes('(demo)')));
  const links = await q(db,
    `SELECT l."id", l."at", l."action", l."actorType", l."actorId", au."name" AS "actorName", l."targetId" AS "userId", tu."name" AS "userName",
            cb."name" AS "beforeName", ca."name" AS "afterName", l."before"->>'contactId' AS "beforeRef", l."after"->>'contactId' AS "afterRef"
       FROM "AuditLog" l LEFT JOIN "User" au ON au."id" = l."actorId" AND l."actorType" = 'USER' LEFT JOIN "User" tu ON tu."id" = l."targetId"
       LEFT JOIN "Contact" cb ON cb."id" = l."before"->>'contactId' LEFT JOIN "Contact" ca ON ca."id" = l."after"->>'contactId'
      WHERE l."customerId" IS NULL AND l."targetType" = 'User' AND l."action" = ANY($1::text[])
      ORDER BY l."at" DESC, l."id" DESC LIMIT $2`, [['user.contact.link', 'user.contact.unlink'], limit + 1]);
  assert.equal(links.slice(0, limit).length, 50);
  assert.equal(links.length > limit, true);
  assert.ok(links.slice(0, limit).every((r) => r.userName && r.userName.includes('(demo)')));
});

test('seed-history twice with the same now: every inserted count is 0 and the dump is identical; a later now keeps 120 / 60 / 2 demo rows', async () => {
  const db = await seeded();
  const before = await dump(db);
  const again = await seedHistory(db, { now: NOW, ...capture() });
  assert.equal(again.code, 'SEEDED');
  assert.deepEqual(again.inserted, { User: 0, ContactRevealLog: 0, AuditLog: 0 });
  assert.deepEqual(await dump(db), before);

  const later = await seedHistory(db, { now: new Date(NOW.getTime() + 3 * DAY), ...capture() });
  assert.equal(later.code, 'SEEDED');
  assert.equal(await count(db, 'AuditLog', D('id')), 120);
  assert.equal(await count(db, 'ContactRevealLog', D('id')), 60);
  assert.equal(await count(db, 'User', D('id')), 2);
});

// ───────────────────────────── refusals: USER_CONFLICT, DEMO_USER_ACTIVE ─────────────────────────────

async function cliRun(env, db) {
  const out = capture();
  const code = await runCli({ env: { DIRECT_URL, ...env }, log: out.log, errLog: out.errLog, connect: async () => keepOpen(db) });
  return { code, text: out.text() };
}
const DB_ERROR_LINE = 'ERROR: DB 작업이 실패해 되돌렸습니다';

test('USER_CONFLICT (same address): a non-demo User holding demo-reviewer-1@example.com makes seed-history return { ok: false, code: USER_CONFLICT }, log BLOCKED, change nothing', async () => {
  const db = await seededBase();
  await q(db, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ('u_squat','demo-reviewer-1@example.com','Squatter', now())`);
  const before = await dump(db);
  const out = capture();
  const r = await seedHistory(db, { now: NOW, ...out });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'USER_CONFLICT');
  assert.ok(out.text().includes('BLOCKED'), out.text());
  assert.deepEqual(await dump(db), before);
});

test('USER_CONFLICT (case only): DEMO-REVIEWER-1@EXAMPLE.COM on a non-demo User is USER_CONFLICT, not DB_ERROR; runCli exits 1 without a DB error line; nothing changes', async () => {
  const db = await seededBase();
  await q(db, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ('u_squat','DEMO-REVIEWER-1@EXAMPLE.COM','Squatter', now())`);
  const before = await dump(db);
  const r = await seedHistory(db, { now: NOW, ...capture() });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'USER_CONFLICT');
  assert.deepEqual(await dump(db), before);
  const c = await cliRun({ DEMO_ACTION: 'seed-history', DEMO_CONFIRM: 'seed-history' }, db);
  assert.equal(c.code, 1, c.text);
  assert.ok(!c.text.includes(DB_ERROR_LINE), c.text);
  assert.deepEqual(await dump(db), before);
});

const ACTIVATIONS = [
  { name: 'status ACTIVE', sql: `UPDATE "User" SET "status" = 'ACTIVE' WHERE "id" = 'demo_usr_1'` },
  { name: 'googleSub set', sql: `UPDATE "User" SET "googleSub" = 'sub-probe-1' WHERE "id" = 'demo_usr_1'` },
  { name: 'customerId set', sql: `UPDATE "User" SET "customerId" = 'cus_x' WHERE "id" = 'demo_usr_1'`, prep: `INSERT INTO "Customer"("id","name","slug","updatedAt") VALUES ('cus_x','Customer X','customer-x', now())` },
];
for (const a of ACTIVATIONS) {
  test(`DEMO_USER_ACTIVE: demo_usr_1 with ${a.name} makes seed-history refuse; runCli exits 1; nothing changes`, async () => {
    const db = await seeded();
    if (a.prep) await q(db, a.prep);
    await q(db, a.sql);
    const before = await dump(db);
    const r = await seedHistory(db, { now: NOW, ...capture() });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'DEMO_USER_ACTIVE');
    assert.deepEqual(await dump(db), before);
    const c = await cliRun({ DEMO_ACTION: 'seed-history', DEMO_CONFIRM: 'seed-history' }, db);
    assert.equal(c.code, 1, c.text);
    assert.deepEqual(await dump(db), before);
  });
}

test('DEMO_USER_ACTIVE: demo_usr_1 still DISABLED but with role ADMIN (not VIEWER) makes seed-history refuse; runCli exits 1; nothing changes', async () => {
  const db = await seeded();
  await q(db, `UPDATE "User" SET "role" = 'ADMIN' WHERE "id" = 'demo_usr_1'`);
  const before = await dump(db);
  const out = capture();
  const r = await seedHistory(db, { now: NOW, ...out });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'DEMO_USER_ACTIVE');
  assert.ok(out.text().includes('BLOCKED'), out.text());
  assert.deepEqual(await dump(db), before);
  const c = await cliRun({ DEMO_ACTION: 'seed-history', DEMO_CONFIRM: 'seed-history' }, db);
  assert.equal(c.code, 1, c.text);
  assert.deepEqual(await dump(db), before);
});

test('a statement of seed-history that fails (any position) is DemoDataError DB_ERROR and the whole dump, User / AuditLog / ContactRevealLog included, is as before', async () => {
  const base = async (db) => { await seed(db, { now: NOW, ...capture() }); };
  const last = await countStatements(base, (c) => seedHistory(c, { now: NOW }));
  const db = await openDb();
  await base(db);
  const before = await dump(db);
  const positions = new Set([1, 2, Math.floor(last / 4), Math.floor(last / 2), Math.floor((3 * last) / 4), last - 1, last].filter((n) => n >= 1));
  for (const n of positions) {
    const { client } = wrapFailing(db, n);
    await assert.rejects(() => seedHistory(client, { now: NOW, ...capture() }), (e) => e instanceof DemoDataError && e.code === 'DB_ERROR', `failAt ${n}`);
    assert.deepEqual(await dump(db), before, `failAt ${n}`);
  }
});

// ───────────────────────────── remove ─────────────────────────────

test('remove on seeded data is REMOVED: deleted ContactRevealLog 60 and AuditLog 120, no demo_ AuditLog / ContactRevealLog row is left', async () => {
  const db = await seeded();
  const r = await remove(db, { ...capture() });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'REMOVED');
  assert.equal(r.deleted.ContactRevealLog, 60);
  assert.equal(r.deleted.AuditLog, 120);
  assert.equal(await count(db, 'AuditLog', D('id')), 0);
  assert.equal(await count(db, 'ContactRevealLog', D('id')), 0);
});

test('remove keeps the demo Users byte for byte; seed and seed-history again is SEEDED with inserted User 0 and the history back', async () => {
  const db = await seeded();
  const users = async () => (await q(db, `SELECT to_jsonb(x)::text AS j FROM "User" x ORDER BY "id"`)).map((r) => r.j);
  const before = await users();
  assert.equal(before.length, 2);
  const r = await remove(db, { ...capture() });
  assert.equal(r.code, 'REMOVED');
  assert.deepEqual(await users(), before);
  assert.equal((await seed(db, { now: NOW, ...capture() })).code, 'SEEDED');
  const s = await seedHistory(db, { now: NOW, ...capture() });
  assert.equal(s.code, 'SEEDED');
  assert.deepEqual(s.inserted, { User: 0, ContactRevealLog: 60, AuditLog: 120 });
});

test('remove leaves AuditLog / ContactRevealLog rows whose id is not demo_, even when they point at demo Users or Contacts', async () => {
  const db = await seeded();
  await q(db, `INSERT INTO "AuditLog"("id","customerId","actorType","actorId","action","targetType","targetId","before","after")
               VALUES ('aud_keep_target', NULL, 'SYSTEM', NULL, 'user.contact.link', 'User', 'demo_usr_1', '{"contactId":null}', '{"contactId":"ct_elsewhere"}'),
                      ('aud_keep_actor', NULL, 'USER', 'demo_usr_2', 'contact.reveal', 'Contact', 'demo_ct_1', NULL, '{"revealLogId":"crl_keep","mode":"NORMAL"}')`);
  await q(db, `INSERT INTO "ContactRevealLog"("id","actorUserId","actorRole","contactId","contactName","channel","mode") VALUES ('crl_keep','demo_usr_1','ADMIN','demo_ct_1','x','EMAIL','NORMAL')`);
  const before = await dumpOutsideAll(db);
  const r = await remove(db, { ...capture() });
  assert.equal(r.code, 'REMOVED');
  assert.deepEqual(await dumpOutsideAll(db), before);
  assert.equal(await count(db, 'AuditLog', `"id" IN ('aud_keep_target','aud_keep_actor')`), 2);
  assert.equal(await count(db, 'ContactRevealLog', `"id" = 'crl_keep'`), 1);
});

test('remove with demo_usr_1 linked to demo_ct_1 is REMOVED and writes one aud_ unlink row for demo_usr_1; the User row it points at is still there', async () => {
  const db = await seeded();
  await q(db, `UPDATE "Contact" SET "userId" = 'demo_usr_1' WHERE "id" = 'demo_ct_1'`);
  const r = await remove(db, { ...capture() });
  assert.equal(r.code, 'REMOVED');
  const rows = await q(db, `SELECT a.*, u."name" AS "userName" FROM "AuditLog" a LEFT JOIN "User" u ON u."id" = a."targetId"
                             WHERE a."id" LIKE 'aud\\_%' ESCAPE '\\' AND a."action" = 'user.contact.unlink' AND a."targetId" = 'demo_usr_1'`);
  assert.equal(rows.length, 1);
  assert.notEqual(rows[0].userName, null);
  assert.deepEqual(rows[0].before, { contactId: 'demo_ct_1' });
  assert.deepEqual(rows[0].after, { contactId: null });
  assert.equal(await count(db, 'User', `"id" = 'demo_usr_1'`), 1);
});

for (const c of BLOCKERS) {
  test(`remove BLOCKED (${c.name}) changes nothing, including the demo AuditLog / ContactRevealLog / User rows`, async () => {
    const db = await seeded();
    await outsiders(db);
    await c.setup(db);
    assert.equal(await count(db, 'AuditLog', D('id')), 120);
    const before = await dump(db);
    const r = await remove(db, { ...capture() });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'BLOCKED');
    assert.deepEqual(await dump(db), before);
    assert.equal(await count(db, 'AuditLog', D('id')), 120);
    assert.equal(await count(db, 'ContactRevealLog', D('id')), 60);
    assert.equal(await count(db, 'User', D('id')), 2);
  });
}

// ───────────────────────────── output and link ─────────────────────────────

test('no output or return value of seed, seed-history, remove or runCli carries a demo User e-mail (any case), the link e-mail, the DIRECT_URL or the User id', async () => {
  const out = capture();
  const returns = [];
  const db = await openDb();
  await q(db, `INSERT INTO "User"("id","email","name","status","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin','ACTIVE', now())`, [USER_ID]);
  returns.push(await seed(db, { now: NOW, linkEmail: LINK_EMAIL, ...out }));
  returns.push(await seedHistory(db, { now: NOW, ...out }));
  returns.push(await seedHistory(db, { now: NOW, ...out }));
  returns.push(await seed(db, { now: NOW, linkEmail: 'DEMO-REVIEWER-1@EXAMPLE.COM', ...out }));
  returns.push(await remove(db, { ...out }));
  returns.push(await seedHistory(await openDb(), { now: NOW, ...out })); // BLOCKED: no base
  for (const email of ['demo-reviewer-1@example.com', 'DEMO-REVIEWER-1@EXAMPLE.COM']) {
    const d = await seededBase();
    await q(d, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ('u_squat',$1,'Squatter', now())`, [email]);
    returns.push(await seedHistory(d, { now: NOW, ...out }));
    const c = await cliRun({ DEMO_ACTION: 'seed-history', DEMO_CONFIRM: 'seed-history' }, d);
    returns.push({ code: c.code });
    out.lines.push(c.text);
  }
  const d2 = await seeded();
  await q(d2, `UPDATE "User" SET "status" = 'ACTIVE' WHERE "id" = 'demo_usr_1'`);
  returns.push(await seedHistory(d2, { now: NOW, ...out }));
  for (const action of ['seed', 'seed-history', 'remove']) {
    const d = await openDb();
    await q(d, `INSERT INTO "User"("id","email","name","status","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin','ACTIVE', now())`, [USER_ID]);
    if (action !== 'seed') await seed(d, { now: NOW, ...capture() });
    const c = await cliRun({ DEMO_ACTION: action, DEMO_CONFIRM: action, DEMO_LINK_EMAIL: LINK_EMAIL }, d);
    returns.push({ code: c.code });
    out.lines.push(c.text);
  }
  const hay = (out.text() + '\n' + JSON.stringify(returns)).toLowerCase();
  for (const secret of ['demo-reviewer-1@example.com', 'demo-reviewer-2@example.com', LINK_EMAIL, 'dev.admin@corp.example', DIRECT_URL, 'pw-s3cr3t-probe', 'db.leakprobe.example', USER_ID, 'demo_usr_1', 'demo_usr_2']) {
    assert.ok(!hay.includes(secret.toLowerCase()), `leaked: ${secret}`);
  }
});

test('runCli seed-history: DEMO_CONFIRM must be seed-history; DEMO_LINK_EMAIL is ignored (not validated, no link); output has counts only', async () => {
  const db = await seededBase();
  const before = await dump(db);
  for (const confirm of ['seed', 'remove', '', undefined]) {
    const c = await cliRun({ DEMO_ACTION: 'seed-history', DEMO_CONFIRM: confirm }, db);
    assert.equal(c.code, 2, String(confirm));
    assert.deepEqual(await dump(db), before);
  }
  const c = await cliRun({ DEMO_ACTION: 'seed-history', DEMO_CONFIRM: 'seed-history', DEMO_LINK_EMAIL: 'not an e-mail' }, db);
  assert.equal(c.code, 0, c.text);
  assert.ok(c.text.includes(MESSAGES.historySeeded), c.text);
  assert.ok(/User: 2/.test(c.text) && /ContactRevealLog: 60/.test(c.text) && /AuditLog: 120/.test(c.text), c.text);
  assert.equal(await count(db, 'Contact', `"userId" IS NOT NULL`), 0);
  const again = await cliRun({ DEMO_ACTION: 'seed-history', DEMO_CONFIRM: 'seed-history' }, db);
  assert.equal(again.code, 0, again.text);
  assert.ok(/User: 0/.test(again.text) && /ContactRevealLog: 0/.test(again.text) && /AuditLog: 0/.test(again.text), again.text);
});

test('runCli remove: a malformed DEMO_LINK_EMAIL is refused with exit 2 like main and nothing changes', async () => {
  const db = await seeded();
  const before = await dump(db);
  for (const bad of ['not an e-mail', '@x.example', 'a@@b.example']) {
    const c = await cliRun({ DEMO_ACTION: 'remove', DEMO_CONFIRM: 'remove', DEMO_LINK_EMAIL: bad }, db);
    assert.equal(c.code, 2, `${bad}: ${c.text}`);
    assert.deepEqual(await dump(db), before);
  }
});

test('linkEmail of a demo User e-mail: link is NOT_ACTIVE and demo_ct_4 stays unlinked; before seed-history the same e-mail is NO_USER', async () => {
  for (const email of ['demo-reviewer-1@example.com', 'Demo-Reviewer-2@Example.Com']) {
    const db = await seeded();
    const r = await seed(db, { now: NOW, linkEmail: email, ...capture() });
    assert.equal(r.code, 'SEEDED');
    assert.equal(r.link, 'NOT_ACTIVE');
    assert.equal((await q(db, `SELECT "userId" FROM "Contact" WHERE "id" = 'demo_ct_4'`))[0].userId, null);
  }
  const fresh = await openDb();
  const r = await seed(fresh, { now: NOW, linkEmail: 'demo-reviewer-1@example.com', ...capture() });
  assert.equal(r.link, 'NO_USER');
  assert.equal(await count(fresh, 'Contact', `"userId" IS NOT NULL`), 0);
});

test('npm test -w @alarmops/db runs demo-data.history.test.mjs too', () => {
  const script = JSON.parse(read('db/package.json')).scripts.test;
  assert.ok(script.includes('demo-data.history.test.mjs'), script);
});
