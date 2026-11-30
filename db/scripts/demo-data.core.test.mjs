// Tests of db/scripts/demo-data.mjs against the real app rules: the cover request that seed writes must be accepted by
// planOverrideAnswer (packages/api/src/overridesApi.ts, which uses core holdersBetween / onCallAt) when the demo rotation has pins,
// ACCEPTED Overrides and Leaves, and the request must go to the account that is linked now. `npm test -w @alarmops/db` runs it.
//
// The core and api packages are TypeScript, so they are loaded through tsx (a devDependency of this package).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { register } from 'tsx/esm/api';
import { seed } from './demo-data.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const NOW = new Date('2026-11-30T03:00:00.000Z');
const DAY = 86400_000;
const ROT = 'demo_rot_1';
const COVER = 'demo_ov_cover_1';

let planOverrideAnswer;
before(async () => {
  register();
  ({ planOverrideAnswer } = await import(pathToFileURL(path.join(repo, 'packages/api/src/overridesApi.ts')).href));
});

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
const quiet = { log: () => {} };
const d = (v) => (v == null ? v : new Date(v));
const kst = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);

/** What the app would answer when the person asked presses "accept" on the demo cover request at `now`. */
async function appAnswer(db, now) {
  const [rot] = await q(db, `SELECT * FROM "Rotation" WHERE "id" = $1`, [ROT]);
  const members = await q(db, `SELECT "contactId", "order" FROM "RotationMember" WHERE "rotationId" = $1`, [ROT]);
  const pins = (await q(db, `SELECT * FROM "RotationPin" WHERE "rotationId" = $1`, [ROT])).map((p) => ({ contactId: p.contactId, startAt: d(p.startAt), endAt: d(p.endAt) }));
  const ovRows = await q(db, `SELECT * FROM "Override" WHERE "rotationId" = $1`, [ROT]);
  const toOv = (o) => ({ id: o.id, rotationId: o.rotationId, contactId: o.contactId, fromContactId: o.fromContactId, startAt: d(o.startAt), endAt: d(o.endAt), status: o.status, kind: o.kind, expiresAt: d(o.expiresAt), pairId: o.pairId });
  const overrides = ovRows.map(toOv);
  const leaves = (await q(db, `SELECT "contactId", "replacementId", to_char("startDate",'YYYY-MM-DD') AS "startDate", to_char("endDate",'YYYY-MM-DD') AS "endDate", "cancelledAt" FROM "Leave"`)).map((l) => ({ ...l, cancelledAt: d(l.cancelledAt) }));
  const rotation = { id: rot.id, scope: rot.scope, customerId: rot.customerId, name: rot.name, cadence: rot.cadence, anchorAt: d(rot.anchorAt), members, pins };
  return planOverrideAnswer({ rotation, overrides, leaves }, overrides.find((o) => o.id === COVER), null, 'accept', now);
}
const cover = async (db) => (await q(db, `SELECT * FROM "Override" WHERE "id" = $1`, [COVER]))[0];
const person = async (db, id) => q(db, `INSERT INTO "User"("id","email","name","status","updatedAt") VALUES ($1,$2,'U','ACTIVE', now())`, [id, `${id}@corp.example`]);

test('the cover request of a fresh seed is accepted by the app rules', async () => {
  const db = await openDb();
  await seed(db, { now: NOW, ...quiet });
  assert.equal((await appAnswer(db, NOW)).kind, 'ACCEPT');
});

test('link_email added after a run without it: the same request is re-addressed to the linked account (REFRESHED)', async () => {
  const db = await openDb();
  await person(db, 'u_link');
  const first = await seed(db, { now: NOW, ...quiet });
  assert.equal(first.request, 'CREATED');
  assert.equal((await cover(db)).contactId, 'demo_ct_2');
  const second = await seed(db, { now: NOW, linkEmail: 'u_link@corp.example', ...quiet });
  assert.equal(second.link, 'LINKED');
  assert.equal(second.request, 'REFRESHED');
  const ov = await cover(db);
  assert.equal(ov.contactId, 'demo_ct_4');
  assert.notEqual(ov.fromContactId, 'demo_ct_4');
  assert.equal((await appAnswer(db, NOW)).kind, 'ACCEPT');
  const third = await seed(db, { now: NOW, linkEmail: 'u_link@corp.example', ...quiet });
  assert.equal(third.request, 'KEPT');
});

// R6 (#213 review): a real Contact is never pulled into the demo rotation; the request stays among the demo people.
test('the account turns out to have another Contact: the request stays with a demo Contact (demo_ct_2), not the real one', async () => {
  const db = await openDb();
  await person(db, 'u_other');
  await seed(db, { now: NOW, ...quiet });
  await q(db, `INSERT INTO "Contact"("id","kind","userId","name","updatedAt") VALUES ('ct_own','INTERNAL','u_other','Own', now())`);
  const r = await seed(db, { now: NOW, linkEmail: 'u_other@corp.example', ...quiet });
  assert.equal(r.link, 'USER_HAS_OTHER_CONTACT');
  assert.equal(r.request, 'KEPT');
  assert.equal((await cover(db)).contactId, 'demo_ct_2');
  assert.equal((await q(db, `SELECT count(*)::int AS n FROM "RotationMember" WHERE "contactId" = 'ct_own'`))[0].n, 0);
  assert.equal((await appAnswer(db, NOW)).kind, 'ACCEPT');
});

/** The demo cover row, then `mutate(ov, db)` adds console-made state on top of it, then seed again. The new request must be acceptable. */
async function reseedAfter(mutate) {
  const db = await openDb();
  await seed(db, { now: NOW, ...quiet });
  const before = await cover(db);
  await mutate(before, db);
  const r = await seed(db, { now: NOW, ...quiet });
  assert.equal(r.code, 'SEEDED');
  assert.equal(r.request, 'REFRESHED', 'the old request is no longer what a new one would be');
  const after = await cover(db);
  assert.equal(after.status, 'PENDING');
  assert.equal((await appAnswer(db, NOW)).kind, 'ACCEPT', JSON.stringify(after));
  return { db, before, after };
}

test('a RotationPin on the shift: the request names the real holder and the app accepts it', async () => {
  const { before, after } = await reseedAfter(async (ov, db) => {
    const other = ['demo_ct_1', 'demo_ct_2', 'demo_ct_3'].find((c) => c !== ov.fromContactId && c !== ov.contactId);
    await q(db, `INSERT INTO "RotationPin"("id","rotationId","contactId","startAt","endAt") VALUES ('pin_1',$1,$2,$3,$4)`, [ROT, other, ov.startAt, ov.endAt]);
  });
  assert.notEqual(`${after.fromContactId}|${after.startAt.toISOString()}`, `${before.fromContactId}|${before.startAt.toISOString()}`);
});

test('an ACCEPTED Override on the shift: a request that would overlap it is not made', async () => {
  const { db, after } = await reseedAfter(async (ov, db) => {
    const other = ['demo_ct_1', 'demo_ct_2', 'demo_ct_3'].find((c) => c !== ov.fromContactId && c !== ov.contactId);
    await q(db, `INSERT INTO "Override"("id","rotationId","contactId","fromContactId","startAt","endAt","createdBy","kind","status") VALUES ('ov_acc',$1,$2,$3,$4,$5,'u','COVER','ACCEPTED')`, [ROT, other, ov.fromContactId, ov.startAt, ov.endAt]);
  });
  const [acc] = await q(db, `SELECT * FROM "Override" WHERE "id" = 'ov_acc'`);
  assert.ok(new Date(after.endAt) <= new Date(acc.startAt) || new Date(after.startAt) >= new Date(acc.endAt), 'no overlap with the ACCEPTED Override');
});

test('a Leave of the holder: the request does not name someone who is on leave', async () => {
  const { before, after } = await reseedAfter(async (ov, db) => {
    const s = new Date(ov.startAt).getTime();
    const other = ['demo_ct_1', 'demo_ct_2', 'demo_ct_3'].find((c) => c !== ov.fromContactId && c !== ov.contactId);
    await q(db, `INSERT INTO "Leave"("id","contactId","replacementId","startDate","endDate","createdBy") VALUES ('lv_1',$1,$2,$3,$4,'u')`, [ov.fromContactId, other, kst(s - DAY), kst(s + 2 * DAY)]);
  });
  assert.ok(after.fromContactId !== before.fromContactId || after.startAt.getTime() !== before.startAt.getTime());
});

// The Leave is put on the holder of the very shift a leave-blind seed would pick, so ignoring Leaves fails this test.
test('a Leave of the demo person whose shift would be chosen, before any request is made', async () => {
  const db = await openDb();
  await seed(db, { now: NOW, ...quiet });
  const first = await cover(db);
  await q(db, `DELETE FROM "Override" WHERE "id" = $1`, [COVER]);
  const s = new Date(first.startAt).getTime();
  const replacement = ['demo_ct_1', 'demo_ct_3', 'demo_ct_4'].find((c) => c !== first.fromContactId && c !== first.contactId);
  await q(db, `INSERT INTO "Leave"("id","contactId","replacementId","startDate","endDate","createdBy") VALUES ('lv_2',$1,$2,$3,$4,'u')`, [first.fromContactId, replacement, kst(s - DAY), kst(s + 2 * DAY)]);
  const r = await seed(db, { now: NOW, ...quiet });
  assert.equal(r.request, 'CREATED');
  const after = await cover(db);
  assert.ok(after.fromContactId !== first.fromContactId || new Date(after.startAt).getTime() !== s, 'the request does not name the person on leave for that shift');
  assert.equal((await appAnswer(db, NOW)).kind, 'ACCEPT', JSON.stringify(after));
});
