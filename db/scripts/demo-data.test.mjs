// Tests of db/scripts/demo-data.mjs (the dev demo data: seed / remove / runCli). `npm test -w @alarmops/db` runs them.
// Written from the acceptance criteria, before the implementation: every expected value comes from the criteria
// (names, counts, codes, messages), never from what the implementation returns.
//
// The module contract these tests assume (the implementation must offer it):
//   import { seed, remove, runCli, DemoDataError } from './demo-data.mjs'
//   seed(client, { now: Date, linkEmail?: string, log?, errLog? })
//        -> { ok, code: 'SEEDED' | <name conflict code>, inserted: { <table>: n }, request: 'CREATED'|'KEPT'|'REFRESHED', link?: 'LINKED'|'NO_USER'|'NOT_INTERNAL'|'USER_HAS_OTHER_CONTACT' }
//   remove(client, { log?, errLog? }) -> { ok, code: 'REMOVED', deleted: { <table>: n } } | { ok: false, code: 'BLOCKED', blockers: [{ table, column?, count }] }
//   runCli({ env, connect, log, errLog }) -> exit code (0 ok, 1 blocked, 2 bad input, 3 DemoDataError / connection failure)
//        env: DEMO_ACTION, DEMO_CONFIRM, DEMO_LINK_EMAIL (optional), DIRECT_URL. connect(url) -> client (a PGlite-like: query(text, params) -> { rows }).
//   DemoDataError has .code ('DB_ERROR' when a statement fails; the transaction is rolled back).
// `client` is a PGlite instance (or something with the same query / exec / transaction methods).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { badSeedPhones } from './seed-phones.mjs';
import { seed, remove, runCli, DemoDataError } from './demo-data.mjs';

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

async function seeded(opts = {}) {
  const db = await openDb();
  const r = await seed(db, { now: NOW, ...opts });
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

/** members[(shift number) mod N] — the criteria's definition of who holds the rotation at `at`. */
function holderAt(rot, members, at) {
  const len = rot.cadence === 'DAILY' ? 86400_000 : 7 * 86400_000;
  const idx = Math.floor((at.getTime() - new Date(rot.anchorAt).getTime()) / len);
  const sorted = [...members].sort((a, b) => a.order - b.order || (a.contactId < b.contactId ? -1 : 1));
  const n = sorted.length;
  return sorted[((idx % n) + n) % n].contactId;
}
async function coverRow(db) {
  const [ov] = await q(db, `SELECT * FROM "Override" WHERE "id" = 'demo_ov_cover_1'`);
  assert.ok(ov, 'demo_ov_cover_1 exists');
  const [rot] = await q(db, `SELECT * FROM "Rotation" WHERE "id" = $1`, [ov.rotationId]);
  const members = await q(db, `SELECT "contactId", "order" FROM "RotationMember" WHERE "rotationId" = $1`, [ov.rotationId]);
  return { ov, rot, members };
}
function assertCoverRule(c, now) {
  const { ov, rot, members } = c;
  assert.ok(members.length >= 2, 'at least two members, so that the cover has someone to come from');
  assert.equal(ov.kind, 'COVER');
  assert.equal(ov.status, 'PENDING');
  assert.equal(ov.pairId, null);
  const holder = holderAt(rot, members, new Date(ov.startAt));
  assert.equal(ov.fromContactId, holder, 'fromContactId holds that shift');
  assert.equal(holderAt(rot, members, new Date(new Date(ov.endAt).getTime() - 1)), holder, 'and holds the whole interval');
  assert.notEqual(ov.contactId, ov.fromContactId);
  assert.ok(new Date(ov.startAt).getTime() > now.getTime(), 'startAt is in the future');
  assert.equal(new Date(ov.requestedAt).getTime(), now.getTime());
  assert.equal(new Date(ov.expiresAt).getTime(), Math.min(new Date(ov.startAt).getTime(), new Date(ov.requestedAt).getTime() + 48 * H));
}

// ───────────────────────────── seed ─────────────────────────────

test('seed on an empty DB: SEEDED with the demo contacts, rotation, members and the cover request', async () => {
  const db = await openDb();
  const r = await seed(db, { now: NOW, ...capture() });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'SEEDED');

  const contacts = await q(db, `SELECT * FROM "Contact"`);
  assert.equal(contacts.length, 4);
  for (const c of contacts) {
    assert.ok(c.id.startsWith('demo_'), c.id);
    assert.equal(c.kind, 'INTERNAL');
    assert.equal(c.customerId, null);
    assert.ok(c.name.includes('(demo)'), c.name);
    assert.ok(typeof c.email === 'string' && c.email.endsWith('@example.com'), String(c.email));
    assert.match(c.phone ?? '', /^\+8210000000\d{2}$/);
  }
  const rots = await q(db, `SELECT * FROM "Rotation"`);
  assert.equal(rots.length, 1);
  assert.ok(rots[0].id.startsWith('demo_'));
  assert.equal(rots[0].scope, 'MSP');
  assert.equal(rots[0].cadence, 'DAILY');
  assert.equal(rots[0].handoverMin, 540);
  assert.equal(rots[0].timezone, 'Asia/Seoul');
  const members = await q(db, `SELECT * FROM "RotationMember"`);
  assert.ok(members.length >= 2);
  for (const m of members) {
    assert.equal(m.rotationId, rots[0].id);
    assert.ok(contacts.some((c) => c.id === m.contactId), 'members are demo contacts');
  }
  const ovs = await q(db, `SELECT * FROM "Override"`);
  assert.equal(ovs.length, 1);
  assert.equal(ovs[0].id, 'demo_ov_cover_1');
  assert.equal(ovs[0].kind, 'COVER');
  assert.equal(ovs[0].status, 'PENDING');
  assert.equal(ovs[0].pairId, null);
  assert.equal(ovs[0].rotationId, rots[0].id);
});

test('the cover request: fromContactId is the holder of that shift, differs from contactId, expiresAt = min(startAt, requestedAt + 48h), startAt > now', async () => {
  const db = await seeded();
  assertCoverRule(await coverRow(db), NOW);
});

test('seed twice with the same now: nothing inserted, request KEPT, whole DB dump identical', async () => {
  const db = await seeded();
  const before = await dump(db);
  const r = await seed(db, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'SEEDED');
  assert.ok(r.inserted && Object.keys(r.inserted).length > 0);
  assert.ok(Object.values(r.inserted).every((n) => n === 0), JSON.stringify(r.inserted));
  assert.equal(r.request, 'KEPT');
  assert.deepEqual(await dump(db), before);
});

test('an ACCEPTED cover request is refreshed into a new PENDING one; every other row stays', async () => {
  const db = await seeded();
  await outsiders(db);
  await q(db, `UPDATE "Override" SET "status" = 'ACCEPTED', "respondedAt" = $1 WHERE "id" = 'demo_ov_cover_1'`, [NOW]);
  const before = await dump(db);
  const r = await seed(db, { now: NOW });
  assert.equal(r.request, 'REFRESHED');
  const after = await dump(db);
  for (const t of Object.keys(before)) if (t !== 'Override') assert.deepEqual(after[t], before[t], t);
  assert.ok(after.Override.some((j) => JSON.parse(j).id === 'ov_other'));
  assert.deepEqual(after.Override.filter((j) => JSON.parse(j).id !== 'demo_ov_cover_1'), before.Override.filter((j) => JSON.parse(j).id !== 'demo_ov_cover_1'));
  assertCoverRule(await coverRow(db), NOW);
  const [ov] = await q(db, `SELECT * FROM "Override" WHERE "id" = 'demo_ov_cover_1'`);
  assert.equal(ov.respondedAt, null);
});

test('a cover request that has expired (now past expiresAt) is refreshed with the new now', async () => {
  const db = await seeded();
  await outsiders(db);
  const [old] = await q(db, `SELECT * FROM "Override" WHERE "id" = 'demo_ov_cover_1'`);
  const later = new Date(new Date(old.expiresAt).getTime() + H);
  const before = await dump(db);
  const r = await seed(db, { now: later });
  assert.equal(r.request, 'REFRESHED');
  const after = await dump(db);
  for (const t of Object.keys(before)) if (t !== 'Override') assert.deepEqual(after[t], before[t], t);
  assert.deepEqual(after.Override.filter((j) => JSON.parse(j).id !== 'demo_ov_cover_1'), before.Override.filter((j) => JSON.parse(j).id !== 'demo_ov_cover_1'));
  assertCoverRule(await coverRow(db), later);
});

// ───────────────────────────── link ─────────────────────────────

test('linkEmail of an INTERNAL User without a Contact: LINKED, demo_ct_4.userId = that User, the request goes to demo_ct_4', async () => {
  const db = await openDb();
  await q(db, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin', now())`, [USER_ID]);
  const r = await seed(db, { now: NOW, linkEmail: LINK_EMAIL, ...capture() });
  assert.equal(r.code, 'SEEDED');
  assert.equal(r.link, 'LINKED');
  const linked = await q(db, `SELECT "id" FROM "Contact" WHERE "userId" IS NOT NULL`);
  assert.deepEqual(linked, [{ id: 'demo_ct_4' }]);
  assert.equal((await q(db, `SELECT "userId" FROM "Contact" WHERE "id" = 'demo_ct_4'`))[0].userId, USER_ID);
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "RotationMember" WHERE "contactId" = 'demo_ct_4'`))[0].n, 1);
  const c = await coverRow(db);
  assert.equal(c.ov.contactId, 'demo_ct_4');
  assertCoverRule(c, NOW);
});

test('linkEmail of a User that already has a non-demo Contact: USER_HAS_OTHER_CONTACT, nothing relinked, message logged', async () => {
  const db = await openDb();
  await q(db, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin', now())`, [USER_ID]);
  await q(db, `INSERT INTO "Contact"("id","kind","userId","name","email","updatedAt") VALUES ('ct_real','INTERNAL',$1,'Real Person','real@corp.example', now())`, [USER_ID]);
  const [realBefore] = await q(db, `SELECT to_jsonb(c)::text AS j FROM "Contact" c WHERE "id" = 'ct_real'`);
  const out = capture();
  const r = await seed(db, { now: NOW, linkEmail: LINK_EMAIL, ...out });
  assert.equal(r.link, 'USER_HAS_OTHER_CONTACT');
  assert.deepEqual(await q(db, `SELECT "id" FROM "Contact" WHERE "userId" IS NOT NULL`), [{ id: 'ct_real' }]);
  assert.deepEqual((await q(db, `SELECT to_jsonb(c)::text AS j FROM "Contact" c WHERE "id" = 'ct_real'`))[0], realBefore);
  assert.ok(out.text().includes('이 계정은 이미 다른 연락처에 연결돼 있어 연결을 바꾸지 않았습니다'), out.text());
});

test('linkEmail without a matching User: NO_USER, no Contact is linked, message logged; a customer User: NOT_INTERNAL', async () => {
  const db = await openDb();
  const out = capture();
  const r = await seed(db, { now: NOW, linkEmail: LINK_EMAIL, ...out });
  assert.equal(r.link, 'NO_USER');
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "Contact" WHERE "userId" IS NOT NULL`))[0].n, 0);
  assert.ok(out.text().includes('먼저 그 계정으로 한 번 로그인하세요'), out.text());

  const db2 = await openDb();
  await q(db2, `INSERT INTO "Customer"("id","name","slug","updatedAt") VALUES ('cus_x','Customer X','customer-x', now())`);
  await q(db2, `INSERT INTO "User"("id","email","name","customerId","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin','cus_x', now())`, [USER_ID]);
  const r2 = await seed(db2, { now: NOW, linkEmail: LINK_EMAIL, ...capture() });
  assert.equal(r2.link, 'NOT_INTERNAL');
  assert.equal((await q(db2, `SELECT count(*)::int AS n FROM "Contact" WHERE "userId" IS NOT NULL`))[0].n, 0);
});

test('no output and no return value carries the link e-mail (any case), the DIRECT_URL value or the User id', async () => {
  const out = capture();
  const returns = [];
  const db = await openDb();
  await q(db, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin', now())`, [USER_ID]);
  returns.push(await seed(db, { now: NOW, linkEmail: LINK_EMAIL, ...out }));
  returns.push(await seed(db, { now: NOW, linkEmail: LINK_EMAIL, ...out }));
  returns.push(await remove(db, { ...out }));
  const db2 = await openDb();
  returns.push(await seed(db2, { now: NOW, linkEmail: 'nobody@corp.example', ...out }));
  const db3 = await openDb();
  await q(db3, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin', now())`, [USER_ID]);
  await q(db3, `INSERT INTO "Contact"("id","kind","userId","name","updatedAt") VALUES ('ct_real','INTERNAL',$1,'Real', now())`, [USER_ID]);
  returns.push(await seed(db3, { now: NOW, linkEmail: LINK_EMAIL, ...out }));
  for (const action of ['seed', 'remove']) {
    const d = await openDb();
    await q(d, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin', now())`, [USER_ID]);
    const cli = capture();
    const code = await runCli({ env: { DEMO_ACTION: action, DEMO_CONFIRM: action, DEMO_LINK_EMAIL: LINK_EMAIL, DIRECT_URL }, connect: async () => keepOpen(d), log: cli.log, errLog: cli.errLog });
    returns.push({ code });
    out.lines.push(...cli.lines);
  }
  const hay = (out.text() + '\n' + JSON.stringify(returns)).toLowerCase();
  for (const secret of [LINK_EMAIL, 'dev.admin@corp.example', DIRECT_URL, 'pw-s3cr3t-probe', 'db.leakprobe.example', USER_ID]) {
    assert.ok(!hay.includes(secret.toLowerCase()), `leaked: ${secret}`);
  }
});

// ───────────────────────────── remove ─────────────────────────────

test('remove on seeded data: REMOVED, the demo rows are gone, the linked User row is untouched', async () => {
  const db = await openDb();
  await q(db, `INSERT INTO "User"("id","email","name","updatedAt") VALUES ($1,'dev.admin@corp.example','Dev Admin', now())`, [USER_ID]);
  assert.equal((await seed(db, { now: NOW, linkEmail: LINK_EMAIL })).link, 'LINKED');
  const [userBefore] = await q(db, `SELECT to_jsonb(u)::text AS j FROM "User" u WHERE "id" = $1`, [USER_ID]);
  const r = await remove(db, { ...capture() });
  assert.deepEqual({ ok: r.ok, code: r.code }, { ok: true, code: 'REMOVED' });
  for (const t of ['Contact', 'Rotation', 'Override', 'RotationMember', 'RotationPin']) {
    assert.equal((await q(db, `SELECT count(*)::int AS n FROM "${t}"`))[0].n, 0, t);
  }
  assert.deepEqual((await q(db, `SELECT to_jsonb(u)::text AS j FROM "User" u WHERE "id" = $1`, [USER_ID]))[0], userBefore);
});

test('remove leaves everything outside the demo range as it was, including look-alike ids (LIKE underscore trap)', async () => {
  const db = await seeded();
  await outsiders(db);
  await demoDependents(db);
  const before = await dumpOutside(db);
  const r = await remove(db, { ...capture() });
  assert.equal(r.code, 'REMOVED');
  assert.deepEqual(await dumpOutside(db), before);
  const ids = (await q(db, `SELECT "id" FROM "Contact" ORDER BY "id"`)).map((x) => x.id);
  assert.deepEqual(ids, ['ct_user', 'demo-1', 'demoX1']);
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "ContactScope" WHERE "contactId" LIKE 'demo\\_%'`))[0].n, 0);
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "ChannelVerification"`))[0].n, 0);
  assert.deepEqual((await q(db, `SELECT "id" FROM "Rotation" ORDER BY "id"`)).map((x) => x.id), ['demoXrot', 'rot_other']);
});

test('remove on a DB without demo data: REMOVED, every deleted count 0, dump unchanged', async () => {
  const db = await openDb();
  await outsiders(db);
  const before = await dump(db);
  const r = await remove(db, { ...capture() });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'REMOVED');
  assert.ok(r.deleted && Object.keys(r.deleted).length > 0);
  assert.ok(Object.values(r.deleted).every((n) => n === 0), JSON.stringify(r.deleted));
  assert.deepEqual(await dump(db), before);
});

test('rows the console put into the demo rotation (Override, RotationPin with a non-demo id and a user Contact) are removed; the user Contact stays', async () => {
  const db = await seeded();
  await outsiders(db);
  await q(db, `INSERT INTO "Override"("id","rotationId","contactId","startAt","endAt","createdBy","kind","status") VALUES ('ov_console','demo_rot_1','ct_user','2026-12-03T00:00:00Z','2026-12-04T00:00:00Z','u_plain','COVER','ACCEPTED')`);
  await q(db, `INSERT INTO "RotationPin"("id","rotationId","contactId","startAt","endAt") VALUES ('pin_console','demo_rot_1','ct_user','2026-12-05T00:00:00Z','2026-12-06T00:00:00Z')`);
  const before = await dumpOutside(db);
  const r = await remove(db, { ...capture() });
  assert.equal(r.code, 'REMOVED');
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "Override" WHERE "id" = 'ov_console'`))[0].n, 0);
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "RotationPin"`))[0].n, 0);
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "Contact" WHERE "id" = 'ct_user'`))[0].n, 1);
  assert.deepEqual(await dumpOutside(db), before);
});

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
for (const c of BLOCKERS) {
  test(`remove is BLOCKED and changes nothing when a row outside the demo range uses demo data: ${c.name}`, async () => {
    const db = await blockedDb(c);
    const before = await dump(db);
    const out = capture();
    const r = await remove(db, { ...out });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'BLOCKED');
    const hit = (r.blockers ?? []).find((b) => b.table === c.table && (c.column === undefined || b.column === c.column) && (c.count === undefined || b.count === c.count));
    assert.ok(hit, JSON.stringify(r.blockers));
    assert.deepEqual(await dump(db), before);
  });
}

// ───────────────────────────── seed refusals and rollback ─────────────────────────────

test('a non-demo MSP rotation with the demo rotation\'s name: seed refuses with a name-conflict code and changes nothing', async () => {
  const probe = await seeded();
  const [{ name }] = await q(probe, `SELECT "name" FROM "Rotation"`);
  const db = await openDb();
  await q(db, `INSERT INTO "Rotation"("id","scope","name","cadence","handoverDow","handoverMin","anchorAt") VALUES ('rot_mine','MSP',$1,'WEEKLY',1,0,'2026-11-01T00:00:00Z')`, [name]);
  const before = await dump(db);
  const r = await seed(db, { now: NOW, ...capture() });
  assert.equal(r.ok, false);
  assert.match(String(r.code), /NAME/i);
  assert.notEqual(r.code, 'DB_ERROR');
  assert.deepEqual(await dump(db), before);
});

async function countStatements(prepare, action) {
  const db = await openDb();
  await prepare(db);
  const { client, state } = wrapFailing(db);
  await action(client);
  assert.ok(state.n > 1, 'the action issues several data statements');
  return state.n;
}

test('seed that fails on its last statement throws DemoDataError DB_ERROR and rolls everything back', async () => {
  const last = await countStatements(async () => {}, (c) => seed(c, { now: NOW }));
  const db = await openDb();
  const before = await dump(db);
  const { client } = wrapFailing(db, last);
  await assert.rejects(() => seed(client, { now: NOW, ...capture() }), (e) => e instanceof DemoDataError && e.code === 'DB_ERROR');
  assert.deepEqual(await dump(db), before);
});

test('remove that fails on its last statement throws DemoDataError DB_ERROR and rolls everything back', async () => {
  const prepare = async (db) => { await seed(db, { now: NOW }); };
  const last = await countStatements(prepare, (c) => remove(c, {}));
  const db = await openDb();
  await prepare(db);
  const before = await dump(db);
  const { client } = wrapFailing(db, last);
  await assert.rejects(() => remove(client, { ...capture() }), (e) => e instanceof DemoDataError && e.code === 'DB_ERROR');
  assert.deepEqual(await dump(db), before);
});

// A failing SQL statement leaves Postgres in an aborted transaction, where COMMIT acts like ROLLBACK, so the two tests above
// cannot tell the two apart. These make seed throw from JavaScript (NO_SHIFT: no future shift is held by a demo person) after it
// has already written rows; only a real ROLLBACK leaves the DB as it was.
const demoCount = async (db, table, col = 'id') => (await q(db, `SELECT count(*)::int AS n FROM "${table}" WHERE "${col}" LIKE 'demo\\_%' ESCAPE '\\'`))[0].n;

test('seed with every future shift pinned to a non-demo Contact: DemoDataError NO_SHIFT after Contact / RotationMember inserts, all rolled back', async () => {
  const db = await openDb();
  await outsiders(db);
  // the demo rotation exists already (empty), and one non-demo person is pinned on it far beyond the seed's search window
  await q(db, `INSERT INTO "Rotation"("id","scope","name","cadence","handoverDow","handoverMin","anchorAt","timezone") VALUES ('demo_rot_1','MSP','데모 교대 (demo)','DAILY',0,540,'2026-11-01T00:00:00Z','Asia/Seoul')`);
  await q(db, `INSERT INTO "RotationPin"("id","rotationId","contactId","startAt","endAt") VALUES ('pin_block','demo_rot_1','ct_user','2026-11-01T00:00:00Z','2028-01-01T00:00:00Z')`);
  assert.equal(await demoCount(db, 'Contact'), 0);
  const before = await dump(db);
  await assert.rejects(() => seed(db, { now: NOW, ...capture() }), (e) => e instanceof DemoDataError && e.code === 'NO_SHIFT');
  assert.equal(await demoCount(db, 'Contact'), 0, 'the demo Contact inserts are rolled back');
  assert.equal(await demoCount(db, 'RotationMember', 'rotationId'), 0, 'the RotationMember inserts are rolled back');
  assert.equal(await demoCount(db, 'Override'), 0);
  assert.deepEqual(await dump(db), before);
});

test('seed with every demo person on leave to a non-demo replacement: DemoDataError NO_SHIFT after Rotation / RotationMember inserts, all rolled back', async () => {
  const db = await openDb();
  await outsiders(db);
  // the demo Contacts exist already (no rotation yet); each is on leave, replaced by a non-demo person, beyond the search window
  for (let i = 1; i <= 4; i++) {
    await q(db, `INSERT INTO "Contact"("id","kind","name","updatedAt") VALUES ($1,'INTERNAL',$2, now())`, [`demo_ct_${i}`, `demo ${i}`]);
    await q(db, `INSERT INTO "Leave"("id","contactId","replacementId","startDate","endDate","createdBy") VALUES ($1,$2,'ct_user','2026-11-01','2027-12-31','u')`, [`lv_block_${i}`, `demo_ct_${i}`]);
  }
  assert.equal(await demoCount(db, 'Rotation'), 0);
  const before = await dump(db);
  await assert.rejects(() => seed(db, { now: NOW, ...capture() }), (e) => e instanceof DemoDataError && e.code === 'NO_SHIFT');
  assert.equal(await demoCount(db, 'Rotation'), 0, 'the demo Rotation insert is rolled back');
  assert.equal(await demoCount(db, 'RotationMember', 'rotationId'), 0, 'the RotationMember inserts are rolled back');
  assert.equal(await demoCount(db, 'Override'), 0);
  assert.deepEqual(await dump(db), before);
});

// ───────────────────────────── runCli ─────────────────────────────

async function cli(env, db, { failAt, connectError } = {}) {
  const out = capture();
  let connects = 0;
  const code = await runCli({
    env: { DIRECT_URL, ...env }, log: out.log, errLog: out.errLog,
    connect: async () => { connects += 1; return db ? (failAt ? wrapFailing(db, failAt).client : keepOpen(db)) : (() => { throw new Error(connectError ?? 'connect refused'); })(); },
  });
  return { code, connects, text: out.text() };
}
function assertNoLeak(text) {
  const hay = text.toLowerCase();
  for (const secret of [DIRECT_URL, 'pw-s3cr3t-probe', 'db.leakprobe.example', 'svc_probe', LINK_EMAIL, 'dev.admin@corp.example', USER_ID]) {
    assert.ok(!hay.includes(secret.toLowerCase()), `leaked ${secret}: ${text}`);
  }
}
const MSG = {
  seeded: 'OK: 데모 데이터를 넣었습니다',
  removed: 'OK: 데모 데이터를 지웠습니다',
  blocked: 'BLOCKED: 데모 데이터가 다른 곳에서 쓰이고 있어 아무것도 지우지 않았습니다',
  input: 'ERROR: 입력이 맞지 않아 아무것도 바꾸지 않았습니다',
  db: 'ERROR: DB 작업이 실패해 되돌렸습니다',
};

test('runCli: seed and remove succeed with exit 0 and the fixed OK lines', async () => {
  const db = await openDb();
  const s = await cli({ DEMO_ACTION: 'seed', DEMO_CONFIRM: 'seed' }, db);
  assert.equal(s.code, 0);
  assert.ok(s.text.includes(MSG.seeded), s.text);
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "Contact"`))[0].n, 4);
  const r = await cli({ DEMO_ACTION: 'remove', DEMO_CONFIRM: 'remove' }, db);
  assert.equal(r.code, 0);
  assert.ok(r.text.includes(MSG.removed), r.text);
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "Contact"`))[0].n, 0);
});

test('runCli: BLOCKED is exit 1 with the BLOCKED line', async () => {
  const db = await blockedDb(BLOCKERS[0]);
  const r = await cli({ DEMO_ACTION: 'remove', DEMO_CONFIRM: 'remove' }, db);
  assert.equal(r.code, 1);
  assert.ok(r.text.includes(MSG.blocked), r.text);
});

test('runCli: wrong action, mismatching confirmation or a malformed e-mail is exit 2 and connect is never called', async () => {
  const db = await openDb();
  const cases = [
    { DEMO_ACTION: 'drop', DEMO_CONFIRM: 'drop' },
    { DEMO_ACTION: '', DEMO_CONFIRM: '' },
    { DEMO_ACTION: 'seed', DEMO_CONFIRM: 'remove' },
    { DEMO_ACTION: 'remove', DEMO_CONFIRM: 'seed' },
    { DEMO_ACTION: 'seed' },
    { DEMO_ACTION: 'seed', DEMO_CONFIRM: 'seed', DEMO_LINK_EMAIL: 'not-an-email' },
    { DEMO_ACTION: 'seed', DEMO_CONFIRM: 'seed', DEMO_LINK_EMAIL: 'a b@corp.example' },
  ];
  for (const env of cases) {
    const r = await cli(env, db);
    assert.equal(r.code, 2, JSON.stringify(env));
    assert.equal(r.connects, 0, JSON.stringify(env));
    assert.ok(r.text.includes(MSG.input), r.text);
    const hay = r.text.toLowerCase();
    assert.ok(!hay.includes(DIRECT_URL.toLowerCase()) && !hay.includes('pw-s3cr3t-probe') && !hay.includes('db.leakprobe.example'), `leaked DIRECT_URL: ${r.text}`);
    if (env.DEMO_LINK_EMAIL) {
      for (const part of [env.DEMO_LINK_EMAIL, 'not-an-email', 'a b@corp.example', 'b@corp.example', 'corp.example']) {
        if (env.DEMO_LINK_EMAIL.includes(part)) assert.ok(!hay.includes(part.toLowerCase()), `echoed input e-mail (${part}): ${r.text}`);
      }
    }
  }
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "Contact"`))[0].n, 0);
});

test('runCli: a DemoDataError (statement failure) and a connection failure are exit 3', async () => {
  const last = await countStatements(async () => {}, (c) => seed(c, { now: NOW }));
  const db = await openDb();
  const before = await dump(db);
  const e = await cli({ DEMO_ACTION: 'seed', DEMO_CONFIRM: 'seed', DEMO_LINK_EMAIL: LINK_EMAIL }, db, { failAt: last });
  assert.equal(e.code, 3);
  assert.ok(e.text.includes(MSG.db), e.text);
  assert.deepEqual(await dump(db), before);
  assertNoLeak(e.text);

  // A real pg error can carry the connection string, host and user; the CLI must not print it.
  const msgs = [`connect ECONNREFUSED ${DIRECT_URL}`, `getaddrinfo ENOTFOUND db.leakprobe.example (user svc_probe, password pw-s3cr3t-probe, ${LINK_EMAIL})`];
  for (const connectError of msgs) {
    const c = await cli({ DEMO_ACTION: 'seed', DEMO_CONFIRM: 'seed', DEMO_LINK_EMAIL: LINK_EMAIL }, null, { connectError });
    assert.equal(c.code, 3);
    assertNoLeak(c.text);
  }
});

test('the fixed messages are written word for word in docs/SETUP-SUPABASE.md', () => {
  const doc = read('docs/SETUP-SUPABASE.md');
  for (const m of Object.values(MSG)) assert.ok(doc.includes(m), `missing in SETUP-SUPABASE.md: ${m}`);
});

// ───────────────────────────── text checks ─────────────────────────────

test('demo-data.mjs: no dialable phone and every e-mail literal ends with @example.com', () => {
  const text = read('db/scripts/demo-data.mjs');
  assert.deepEqual(badSeedPhones(text), []);
  const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) ?? [];
  for (const e of emails) assert.ok(e.toLowerCase().endsWith('@example.com'), e);
});

/** Every section (heading to the next heading of the same or a higher level) with a line matching `re`, each once. */
function sectionsOf(md, re) {
  const lines = md.split('\n');
  const seen = new Set();
  const out = [];
  lines.forEach((l, i) => {
    if (!re.test(l)) return;
    let start = i;
    while (start >= 0 && !/^#{1,6}\s/.test(lines[start])) start -= 1;
    if (start < 0 || seen.has(start)) return;
    seen.add(start);
    const level = lines[start].match(/^#+/)[0].length;
    let end = lines.length;
    for (let j = start + 1; j < lines.length; j++) { const m = lines[j].match(/^(#{1,6})\s/); if (m && m[1].length <= level) { end = j; break; } }
    out.push(lines.slice(start, end).join('\n'));
  });
  return out;
}

test('docs: the new demo data section and GO-LIVE lines name Call order › Rotations, never On-call › Rotations', () => {
  const secs = sectionsOf(read('docs/SETUP-SUPABASE.md'), /dev-demo-data/);
  assert.ok(secs.length > 0, 'SETUP-SUPABASE.md has a section about the dev-demo-data workflow');
  // Whichever section mentions the workflow first, none of them may use the old menu name, and one must give the new path.
  for (const sec of secs) assert.ok(!sec.includes('On-call › Rotations'), sec.split('\n')[0]);
  assert.ok(secs.some((s) => s.includes('Call order › Rotations') && s.includes('/call-order/rotations')), 'no dev-demo-data section names Call order › Rotations and /call-order/rotations');
  const goLive = read('docs/GO-LIVE.md').split('\n').filter((l) => /dev-demo-data|demo-data/i.test(l));
  assert.ok(goLive.length > 0, 'GO-LIVE.md mentions the demo data workflow');
  for (const l of goLive) assert.ok(!l.includes('On-call › Rotations'), l);
  assert.ok(goLive.some((l) => l.includes('Call order › Rotations') && l.includes('/call-order/rotations')), 'no GO-LIVE demo-data line names Call order › Rotations and /call-order/rotations');
});

test('console nav: Call order has the child Rotations at /call-order/rotations', () => {
  const nav = read('apps/console/src/lib/nav.ts');
  const from = nav.indexOf('label: "Call order"');
  assert.ok(from >= 0);
  const rest = nav.slice(from);
  const next = rest.slice(1).search(/\bkey:\s*"/);
  const block = next < 0 ? rest : rest.slice(0, next + 1);
  assert.match(block, /label:\s*"Rotations",\s*href:\s*"\/call-order\/rotations"/);
});

test('workflow dev-demo-data.yml: manual only, dev environment, pinned runner, secrets only after the masking step', () => {
  const y = read('.github/workflows/dev-demo-data.yml');
  const lines = y.split('\n');
  const onAt = lines.findIndex((l) => /^on:/.test(l));
  assert.ok(onAt >= 0);
  let onEnd = lines.length;
  for (let i = onAt + 1; i < lines.length; i++) if (/^\S/.test(lines[i]) && !/^#/.test(lines[i])) { onEnd = i; break; }
  const on = lines.slice(onAt, onEnd).filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.match(on, /workflow_dispatch/);
  assert.doesNotMatch(on, /\b(push|pull_request|pull_request_target|schedule|workflow_run|repository_dispatch)\b/);
  assert.match(y, /^\s+environment:\s*dev\s*$/m);
  assert.match(y, /^\s+runs-on:\s*ubuntu-24\.04\s*$/m);
  assert.match(y, /^concurrency:\s*\n\s+group:\s*dev-db\s*\n\s+cancel-in-progress:\s*false\s*$/m);
  assert.match(y, /^permissions:\s*\n\s+contents:\s*read\s*$/m);
  assert.match(y, /uses:\s*actions\/checkout@v7\s*$/m);
  assert.match(y, /uses:\s*actions\/setup-node@v7\s*$/m);
  assert.ok(!y.includes('${{ inputs.link_email'));
  assert.doesNotMatch(y, /\$\{\{\s*inputs\.link_email/);

  const code = lines.filter((l) => !/^\s*#/.test(l));
  const stepsAt = code.findIndex((l) => /^\s+steps:\s*$/.test(l));
  assert.ok(stepsAt >= 0);
  assert.ok(!code.slice(0, stepsAt).join('\n').includes('secrets.'), 'no secret before the steps (job or workflow env)');
  const body = code.slice(stepsAt + 1);
  const indent = body.find((l) => /^\s*- /.test(l)).match(/^(\s*)- /)[1];
  const steps = [];
  for (const l of body) { if (l.startsWith(`${indent}- `)) steps.push([l]); else if (steps.length) steps[steps.length - 1].push(l); }
  const texts = steps.map((s) => s.join('\n'));
  const mask = texts.findIndex((t) => t.includes('mask-db-urls.mjs'));
  assert.ok(mask >= 0, 'a mask-db-urls.mjs step exists');
  texts.forEach((t, i) => { if (i !== mask && t.includes('secrets.')) assert.ok(i > mask, `step ${i} uses secrets before the masking step`); });
});

test('npm test -w @alarmops/db runs check.mjs, seed-phones.test.mjs and demo-data.test.mjs', () => {
  const script = JSON.parse(read('db/package.json')).scripts.test;
  for (const f of ['scripts/check.mjs', 'seed-phones.test.mjs', 'demo-data.test.mjs']) assert.ok(script.includes(f), `${f} in: ${script}`);
});
