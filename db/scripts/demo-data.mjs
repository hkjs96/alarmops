// Demo data for the dev database: four demo people, one MSP rotation, and one pending cover (대타) request,
// so that Call order > Rotations (/call-order/rotations) has something to show. Run by the dev-demo-data workflow
// (.github/workflows/dev-demo-data.yml); guide: docs/SETUP-SUPABASE.md step 10.
// Tests: node --test db/scripts/demo-data.test.mjs
//
// What counts as "demo" (the only rows this script ever writes or deletes):
//   (a) Contact, Rotation, Override whose id starts with demo_ (the match is `LIKE 'demo\_%' ESCAPE '\'`: the underscore is
//       not a wildcard, so demoX1 or demo-1 are not demo rows);
//   (b) RotationMember, RotationPin, Override whose rotationId is a demo rotation (rows the console added there too);
//   (c) ContactScope and ChannelVerification of a demo Contact;
//   (d) ContactRevealLog and AuditLog rows whose id starts with demo_ (the audit history sample, written by seed-history only).
// The two demo Users (demo_usr_1, demo_usr_2; written by seed-history) are never deleted: users are not deleted (docs/API-CONTRACT.md), they stay DISABLED.
// Everything else is left as it is. remove refuses (BLOCKED) when a row outside that range points at demo data.
//
// The connection is DIRECT_URL (session connection). Nothing here prints a connection string, an e-mail address or a
// User id; database error messages are not printed either (they can carry the host and user name).
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

export const DEMO_IDS = Object.freeze({
  contacts: ['demo_ct_1', 'demo_ct_2', 'demo_ct_3', 'demo_ct_4'],
  linkSlot: 'demo_ct_4', // the Contact that a real sign-in account is linked to
  rotation: 'demo_rot_1',
  cover: 'demo_ov_cover_1',
});
export const isDemoId = (id) => typeof id === 'string' && /^demo_/.test(id);

const DEMO_LIKE = `LIKE 'demo\\_%' ESCAPE '\\'`;
const DEMO_ROT = `(SELECT "id" FROM "Rotation" WHERE "id" ${DEMO_LIKE})`;
const CONTACT_NAMES = ['김데모 (demo)', '이데모 (demo)', '박데모 (demo)', '최데모 (demo)'];
const ROTATION_NAME = '데모 교대 (demo)';
// 2026-11-01 00:00 UTC = 09:00 KST on a Sunday. DAILY keeps the KST weekday of anchorAt in handoverDow (docs/DATA-MODEL.md, Rotation): 0.
const ANCHOR = '2026-11-01T00:00:00.000Z';
const HOUR = 3600_000;
const DAY = 24 * HOUR;

export const MESSAGES = Object.freeze({
  seeded: 'OK: 데모 데이터를 넣었습니다',
  removed: 'OK: 데모 데이터를 지웠습니다',
  blocked: 'BLOCKED: 데모 데이터가 다른 곳에서 쓰이고 있어 아무것도 지우지 않았습니다',
  historySeeded: 'OK: 데모 이력을 넣었습니다',
  historyNeedsSeed: 'BLOCKED: 데모 기본 데이터가 없어 이력을 넣지 않았습니다. 먼저 seed를 실행하세요',
  userConflict: 'BLOCKED: 데모 계정과 같은 이메일의 다른 계정이 있어 아무것도 넣지 않았습니다',
  demoUserActive: 'BLOCKED: 데모 계정(demo_usr_*)이 비활성 상태가 아니거나 VIEWER 권한이 아니어서 아무것도 넣지 않았습니다',
  nameConflict: 'BLOCKED: 같은 이름의 데모가 아닌 로테이션이 있어 아무것도 넣지 않았습니다',
  noUser: '먼저 그 계정으로 한 번 로그인하세요',
  otherContact: '이 계정은 이미 다른 연락처에 연결돼 있어 연결을 바꾸지 않았습니다',
  input: 'ERROR: 입력이 맞지 않아 아무것도 바꾸지 않았습니다',
  db: 'ERROR: DB 작업이 실패해 되돌렸습니다',
});

export class DemoDataError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.name = 'DemoDataError';
    this.code = code;
  }
}

const rows = async (client, text, params) => (await client.query(text, params)).rows;

/**
 * One AuditLog row for a link change, shaped like the app's own (packages/store-sql/src/apiRepo.ts setUserContact: customerId NULL,
 * targetType 'User', targetId = the User id, before/after { contactId }). The actor is the system (AuditActorType SYSTEM, no actor id):
 * this script is not a signed-in person. The row carries ids only, never an e-mail address. It is not demo data: remove never deletes it.
 */
async function auditLink(client, userId, before, after) {
  await client.query(
    `INSERT INTO "AuditLog"("id","customerId","actorType","actorId","action","targetType","targetId","before","after")
     VALUES ($1, NULL, 'SYSTEM'::"AuditActorType", NULL, $2, 'User', $3, $4::jsonb, $5::jsonb)`,
    [`aud_${randomUUID().replace(/-/g, '')}`, after ? 'user.contact.link' : 'user.contact.unlink', userId, JSON.stringify({ contactId: before }), JSON.stringify({ contactId: after })]);
}

/** Rows that already make `contactId` receive pages or act for a customer: linking a real account to it would start paging that account. */
const SLOT_USE_SQL = `
  SELECT 1 FROM "Responder" WHERE "contactId" = $1
  UNION ALL SELECT 1 FROM "ResponderTemplateMember" WHERE "contactId" = $1
  UNION ALL SELECT 1 FROM "ContactScope" WHERE "contactId" = $1
  UNION ALL SELECT 1 FROM "Assignment" WHERE "contactId" = $1
  UNION ALL SELECT 1 FROM "EscalationStep" WHERE "targetType" = 'PERSON' AND "targetId" = $1
  LIMIT 1`;

/** Runs `fn` in one transaction. A failing statement rolls back and becomes DemoDataError DB_ERROR (its message is dropped on purpose). */
async function inTransaction(client, fn) {
  await client.query('BEGIN');
  try {
    await client.query(`SET LOCAL lock_timeout = '5s'`);
    await client.query(`SET LOCAL statement_timeout = '30s'`);
    const result = await fn();
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* the connection is gone: the server rolls back */ }
    if (err instanceof DemoDataError) throw err;
    throw new DemoDataError('DB_ERROR', 'database statement failed');
  }
}

// ───────────────────────────── audit history ─────────────────────────────
// Sample rows for Settings > Audit log (Contact reveals, Login <-> staff links), written by the separate action seed-history (never by seed).
// They are display samples, not what the app would write:
// customerId is NULL on all of them, EMERGENCY reveals sit on staff Contacts, nobody is notified, and the link rows are written by SYSTEM.
// Every time is a fixed function of `now` inside [now - 29 days, now - 1 minute].
const MIN = 60_000;
export const DEMO_USERS = Object.freeze([
  { id: 'demo_usr_1', name: 'Demo reviewer 1 (demo)', email: 'demo-reviewer-1@example.com' },
  { id: 'demo_usr_2', name: 'Demo reviewer 2 (demo)', email: 'demo-reviewer-2@example.com' },
]);
const REVEAL_CONTACTS = DEMO_IDS.contacts.slice(0, 3); // demo_ct_4 is the slot of a real account
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * The 60 link rows, oldest first. demo_usr_1 uses {demo_ct_1, demo_ct_2} (link, replace, unlink; 10 times), demo_usr_2 uses {demo_ct_3}
 * (link, unlink; 15 times), so the two never hold the same Contact. Each User's last row is an unlink and every row has before != after.
 */
export function linkChain(nowMs) {
  const seqOf = (cycle, times) => {
    const out = [];
    let cur = null;
    for (let i = 0; i < times; i++) for (const next of cycle) { out.push({ before: cur, after: next }); cur = next; }
    return out;
  };
  const perUser = [seqOf(['demo_ct_1', 'demo_ct_2', null], 10), seqOf(['demo_ct_3', null], 15)];
  const next = [0, 0];
  const out = [];
  for (let g = 0; g < 60; g++) {
    const u = g % 2;
    const step = perUser[u][next[u]++];
    const atMs = g >= 54 ? nowMs - 2 * MIN - (59 - g) * 3 * HOUR : nowMs - 26 * HOUR - (53 - g) * 12 * HOUR;
    out.push({
      id: `demo_aud_lk_${pad2(g + 1)}`, atMs, userId: DEMO_USERS[u].id,
      action: step.after ? 'user.contact.link' : 'user.contact.unlink', before: { contactId: step.before }, after: { contactId: step.after },
    });
  }
  return out;
}

/** The 60 reveal rows (20 EMERGENCY, 40 NORMAL), alternating between the two demo Users; the same author is at least 26 hours apart. */
export function revealRows(nowMs) {
  const out = [];
  for (let k = 0; k < 60; k++) {
    const recent = k < 8;
    const emergency = recent ? k % 3 === 0 : (k - 8) % 3 === 1;
    const atMs = recent ? nowMs - MIN - k * 170 * MIN : nowMs - 25 * HOUR - (k - 8) * 13 * HOUR - ((k * 7) % 50) * MIN;
    const ci = k % 3;
    out.push({
      id: `demo_crl_${pad2(k + 1)}`, auditId: `demo_aud_rv_${pad2(k + 1)}`, atMs, actorUserId: DEMO_USERS[k % 2].id,
      actorRole: emergency ? 'ADMIN' : 'OPERATOR', contactId: REVEAL_CONTACTS[ci], contactName: CONTACT_NAMES[ci],
      channel: (k >> 1) % 2 ? 'PHONE' : 'EMAIL', mode: emergency ? 'EMERGENCY' : 'NORMAL',
      reason: emergency ? 'demo data — sample emergency reveal (demo)' : 'demo data — sample reveal (demo)',
    });
  }
  return out;
}

/** Refuses (returns a code, writes nothing) when a demo User cannot be written as it is: someone else holds its e-mail, or it was activated or given a role other than VIEWER (re-enabling it would then widen access). */
async function historyConflict(client) {
  const taken = await rows(client, `SELECT 1 FROM "User" WHERE "email" = ANY($1::text[]::citext[]) AND "id" NOT ${DEMO_LIKE} LIMIT 1`, [DEMO_USERS.map((u) => u.email)]);
  if (taken.length) return 'USER_CONFLICT';
  const cur = await rows(client, `SELECT "id", "email"::text AS "email", "customerId", "googleSub", "status"::text AS "status", "role"::text AS "role" FROM "User" WHERE "id" = ANY($1::text[])`, [DEMO_USERS.map((u) => u.id)]);
  const active = cur.some((u) => u.status !== 'DISABLED' || u.role !== 'VIEWER' || u.googleSub !== null || u.customerId !== null || u.email.toLowerCase() !== DEMO_USERS.find((d) => d.id === u.id).email);
  return active ? 'DEMO_USER_ACTIVE' : null;
}

/** Inserts the demo Users, then the reveal rows, then the AuditLog rows, all by fixed id (ON CONFLICT DO NOTHING: nothing is updated). */
async function insertHistory(client, nowMs) {
  const iso = (ms) => new Date(ms).toISOString();
  const users = await rows(client,
    `INSERT INTO "User"("id","email","name","customerId","role","status","updatedAt")
     SELECT v.id, v.email, v.name, NULL, 'VIEWER'::"ConsoleRole", 'DISABLED'::"UserStatus", $4::timestamptz
       FROM unnest($1::text[], $2::text[], $3::text[]) AS v(id, name, email)
     ON CONFLICT ("id") DO NOTHING RETURNING "id"`,
    [DEMO_USERS.map((u) => u.id), DEMO_USERS.map((u) => u.name), DEMO_USERS.map((u) => u.email), iso(nowMs)]);
  const rev = revealRows(nowMs);
  const crl = await rows(client,
    `INSERT INTO "ContactRevealLog"("id","at","actorUserId","actorRole","contactId","contactName","customerId","channel","mode","reason","notifiedContactIds")
     SELECT v."id", v."at", v."actorUserId", v."actorRole", v."contactId", v."contactName", NULL, v."channel"::"RevealChannel", v."mode"::"RevealMode", v."reason", ARRAY[]::text[]
       FROM jsonb_to_recordset($1::jsonb) AS v("id" text, "at" timestamptz, "actorUserId" text, "actorRole" text, "contactId" text, "contactName" text, "channel" text, "mode" text, "reason" text)
     ON CONFLICT ("id") DO NOTHING RETURNING "id"`,
    [JSON.stringify(rev.map((r) => ({ ...r, at: iso(r.atMs) })))]);
  const audits = [
    ...linkChain(nowMs).map((r) => ({ id: r.id, at: iso(r.atMs), actorType: 'SYSTEM', actorId: null, action: r.action, targetType: 'User', targetId: r.userId, before: r.before, after: r.after })),
    ...rev.map((r) => ({ id: r.auditId, at: iso(r.atMs), actorType: 'USER', actorId: r.actorUserId, action: 'contact.reveal', targetType: 'Contact', targetId: r.contactId, before: null, after: { revealLogId: r.id, mode: r.mode } })),
  ];
  const aud = await rows(client,
    `INSERT INTO "AuditLog"("id","at","customerId","actorType","actorId","action","targetType","targetId","before","after")
     SELECT v."id", v."at", NULL, v."actorType"::"AuditActorType", v."actorId", v."action", v."targetType", v."targetId", v."before", v."after"
       FROM jsonb_to_recordset($1::jsonb) AS v("id" text, "at" timestamptz, "actorType" text, "actorId" text, "action" text, "targetType" text, "targetId" text, "before" jsonb, "after" jsonb)
     ON CONFLICT ("id") DO NOTHING RETURNING "id"`,
    [JSON.stringify(audits)]);
  return { User: users.length, ContactRevealLog: crl.length, AuditLog: aud.length };
}

/**
 * The audit history sample as its own action. Needs the base demo data (demo_ct_1..3, written by seed): without it nothing is written and the
 * result is { ok: false, code: 'NO_DEMO_BASE' }. Also refuses (writes nothing) USER_CONFLICT / DEMO_USER_ACTIVE. All in one transaction; a failing
 * statement rolls everything back (DemoDataError DB_ERROR). Run again it inserts nothing (every inserted count 0). It takes no link e-mail.
 */
export async function seedHistory(client, { now = new Date(), log = console.log } = {}) {
  const nowMs = now.getTime();
  return inTransaction(client, async () => {
    // FOR SHARE: a concurrent remove (it locks the demo Contacts FOR UPDATE) waits until this transaction ends
    const base = await rows(client, `SELECT "id" FROM "Contact" WHERE "id" = ANY($1::text[]) ORDER BY "id" FOR SHARE`, [REVEAL_CONTACTS]);
    if (base.length !== REVEAL_CONTACTS.length) {
      log(MESSAGES.historyNeedsSeed);
      return { ok: false, code: 'NO_DEMO_BASE' };
    }
    const refused = await historyConflict(client);
    if (refused) { // still nothing written
      log(refused === 'USER_CONFLICT' ? MESSAGES.userConflict : MESSAGES.demoUserActive);
      return { ok: false, code: refused };
    }
    return { ok: true, code: 'SEEDED', inserted: await insertHistory(client, nowMs) };
  });
}

// ───────────────────────────── seed ─────────────────────────────

// Who holds the rotation, the way the app computes it (packages/core/src/paging.ts: onCallAt, holdersBetween, changeCandidates):
// pin -> members[shift mod N] -> ACCEPTED Override (latest start wins) -> Leave replacement chain. This file runs on plain Node
// (no TypeScript build), so the rules are written out here; db/scripts/demo-data.core.test.mjs checks the result against the
// real core function planOverrideAnswer, so the two cannot drift apart unnoticed.
const lenOf = (rot) => (rot.cadence === 'DAILY' ? DAY : 7 * DAY);
const orderKey = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : Infinity);
const kstDate = (ms) => new Date(ms + 9 * HOUR).toISOString().slice(0, 10);

function scheduledAt(world, ms) {
  const pin = world.pins.find((p) => p.startMs <= ms && ms < p.endMs);
  if (pin) return pin.contactId;
  const members = [...world.members].sort((a, b) => (orderKey(a.order) - orderKey(b.order)) || (a.contactId < b.contactId ? -1 : a.contactId > b.contactId ? 1 : 0));
  const n = members.length;
  if (!n) return null;
  const idx = Math.floor((ms - world.anchorMs) / lenOf(world.rot));
  return members[((idx % n) + n) % n].contactId;
}
function activeLeave(world, contactId, ms) {
  const d = kstDate(ms);
  return world.leaves.find((l) => l.contactId === contactId && l.startDate <= d && d <= l.endDate);
}
function onCallAt(world, ms) {
  let id = scheduledAt(world, ms);
  const ov = world.accepted.filter((o) => o.startMs <= ms && ms < o.endMs).sort((a, b) => b.startMs - a.startMs)[0];
  if (ov) id = ov.contactId;
  if (id) {
    const seen = new Set();
    for (let l = activeLeave(world, id, ms); l && !seen.has(id); l = activeLeave(world, id, ms)) { seen.add(id); id = l.replacementId; }
  }
  return id;
}
/** Everyone who holds the rotation at some moment of [fromMs, toMs): at the start and at every moment where an input changes. */
function holdersBetween(world, fromMs, toMs) {
  const cand = new Set([fromMs]);
  const add = (t) => { if (t > fromMs && t < toMs) cand.add(t); };
  const len = lenOf(world.rot);
  for (let k = Math.floor((fromMs - world.anchorMs) / len) + 1, n = 0; world.anchorMs + k * len < toMs && n < 5000; k++, n++) add(world.anchorMs + k * len);
  for (const p of world.pins) { add(p.startMs); add(p.endMs); }
  for (const o of world.accepted) { add(o.startMs); add(o.endMs); }
  for (const l of world.leaves) { add(Date.parse(`${l.startDate}T00:00:00+09:00`)); add(Date.parse(`${l.endDate}T00:00:00+09:00`) + DAY); }
  const out = [];
  for (const t of [...cand].sort((x, y) => x - y)) { const id = onCallAt(world, t); if (!out.includes(id)) out.push(id); }
  return out;
}
const acceptedOverlaps = (world, startMs, endMs) => world.accepted.some((o) => o.startMs < endMs && startMs < o.endMs);
/** True when `fromContactId` alone holds all of [startMs, endMs) and no ACCEPTED Override overlaps it (what create and accept check in the app). */
const shiftIsFree = (world, fromContactId, startMs, endMs) => {
  if (acceptedOverlaps(world, startMs, endMs)) return false;
  const h = holdersBetween(world, startMs, endMs);
  return h.length === 1 && h[0] === fromContactId;
};

/** Reads the rotation's pins, ACCEPTED Overrides (not the demo cover row itself: it is about to be replaced) and Leaves, as the app sees them. */
async function loadWorld(client, rot, members) {
  const pins = await rows(client, `SELECT "contactId", "startAt", "endAt" FROM "RotationPin" WHERE "rotationId" = $1`, [DEMO_IDS.rotation]);
  const accepted = await rows(client, `SELECT "contactId", "startAt", "endAt" FROM "Override" WHERE "rotationId" = $1 AND "status" = 'ACCEPTED' AND "id" <> $2`, [DEMO_IDS.rotation, DEMO_IDS.cover]);
  const leaves = await rows(client, `SELECT "contactId", "replacementId", to_char("startDate", 'YYYY-MM-DD') AS "startDate", to_char("endDate", 'YYYY-MM-DD') AS "endDate" FROM "Leave" WHERE "cancelledAt" IS NULL`);
  const ms = (v) => new Date(v).getTime();
  return {
    rot, members, anchorMs: ms(rot.anchorAt), leaves,
    pins: pins.map((p) => ({ contactId: p.contactId, startMs: ms(p.startAt), endMs: ms(p.endAt) })),
    accepted: accepted.map((o) => ({ contactId: o.contactId, startMs: ms(o.startAt), endMs: ms(o.endAt) })),
  };
}

/**
 * The first shift that starts at least an hour from now, is held by one demo person other than `target` for its whole length
 * (pins, ACCEPTED Overrides and Leaves counted) and has no ACCEPTED Override on it. Returns { fromContactId, startAt, endAt } or null.
 */
function pickShift(world, target, nowMs) {
  const len = lenOf(world.rot);
  const first = Math.ceil((nowMs + HOUR - world.anchorMs) / len);
  for (let k = first; k < first + world.members.length * 2 + 62; k++) {
    const startMs = world.anchorMs + k * len;
    const holder = onCallAt(world, startMs);
    if (holder && holder !== target && isDemoId(holder) && shiftIsFree(world, holder, startMs, startMs + len)) {
      return { fromContactId: holder, startAt: new Date(startMs), endAt: new Date(startMs + len) };
    }
  }
  return null;
}

/**
 * An existing cover request is left alone only when it is still what a fresh one would be: PENDING, not expired, asked of `target`
 * (the linked account may have appeared or changed since the last run) and its shift is still held by the person named in it.
 */
function keepable(cur, world, target, nowMs) {
  if (cur.status !== 'PENDING' || (cur.expiresAt && new Date(cur.expiresAt).getTime() <= nowMs)) return false;
  if (cur.rotationId !== DEMO_IDS.rotation || cur.contactId !== target || !cur.fromContactId) return false;
  const startMs = new Date(cur.startAt).getTime();
  return startMs > nowMs && shiftIsFree(world, cur.fromContactId, startMs, new Date(cur.endAt).getTime());
}

export async function seed(client, { linkEmail, now = new Date(), log = console.log } = {}) {
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  return inTransaction(client, async () => {
    // A rotation of someone else with the demo rotation's name would make the unique (customerId, name) index
    // (NULLS NOT DISTINCT) fail or, with a target-less ON CONFLICT, silently skip the demo rotation. Refuse instead.
    const clash = await rows(client, `SELECT 1 FROM "Rotation" WHERE "customerId" IS NULL AND "name" = $1 AND "id" <> $2`, [ROTATION_NAME, DEMO_IDS.rotation]);
    if (clash.length) { // nothing has been written yet; the COMMIT that follows only ends the empty transaction
      log(MESSAGES.nameConflict);
      return { ok: false, code: 'NAME_CONFLICT' };
    }

    // Lock order of the overrides API (packages/store-sql/src/apiRepo.ts, "Lock order"):
    // Rotation FOR SHARE -> advisory lock 'override:<rotation id>' -> Contact rows -> Override row FOR UPDATE.
    // The demo rotation is inserted first (a row nobody else can hold yet), then locked like the API does; the Contact
    // rows come after the advisory lock, so this script cannot deadlock with a create/accept/decline request.
    const insRot = await rows(client,
      `INSERT INTO "Rotation"("id","scope","customerId","name","cadence","handoverDow","handoverMin","anchorAt","timezone","version")
       VALUES ($1,'MSP',NULL,$2,'DAILY',0,540,$3::timestamptz,'Asia/Seoul',0) ON CONFLICT ("id") DO NOTHING RETURNING "id"`,
      [DEMO_IDS.rotation, ROTATION_NAME, ANCHOR]);
    const [rot] = await rows(client, `SELECT "cadence"::text AS "cadence", "anchorAt" FROM "Rotation" WHERE "id" = $1 FOR SHARE`, [DEMO_IDS.rotation]);
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`override:${DEMO_IDS.rotation}`]);

    const insContacts = await rows(client,
      `INSERT INTO "Contact"("id","kind","customerId","name","email","phone","updatedAt")
       SELECT v.id, 'INTERNAL', NULL, v.name, v.email, v.phone, $1::timestamptz
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS v(id, name, email, phone)
       ON CONFLICT ("id") DO NOTHING RETURNING "id"`,
      [nowIso, DEMO_IDS.contacts, CONTACT_NAMES, DEMO_IDS.contacts.map((_, i) => `demo${i + 1}@example.com`), ['+821000000091', '+821000000092', '+821000000093', '+821000000094']]);

    // link the account to demo_ct_4 (never to a Contact that is not demo; never re-link)
    let link = 'SKIPPED';
    let userContact = null; // the Contact that stands for the signed-in account in the rotation, when there is one
    if (linkEmail) {
      const [user] = await rows(client, `SELECT "id", "customerId", "status"::text AS "status" FROM "User" WHERE "email" = $1`, [linkEmail]);
      if (!user) { link = 'NO_USER'; log(MESSAGES.noUser); }
      else if (user.customerId) link = 'NOT_INTERNAL';
      else if (user.status !== 'ACTIVE') link = 'NOT_ACTIVE';
      else {
        const [own] = await rows(client, `SELECT "id" FROM "Contact" WHERE "userId" = $1`, [user.id]);
        if (own && own.id === DEMO_IDS.linkSlot) { link = 'ALREADY_LINKED'; userContact = own.id; }
        else if (own) { link = 'USER_HAS_OTHER_CONTACT'; log(MESSAGES.otherContact); } // the real Contact is not a demo member and gets no cover request
        else {
          // the API locks the Contact row before it links (setUserContact); so do we, then look at what already uses the slot
          const [slot] = await rows(client, `SELECT "userId", "active" FROM "Contact" WHERE "id" = $1 FOR UPDATE`, [DEMO_IDS.linkSlot]);
          if (!slot || slot.userId || !slot.active) link = 'DEMO_SLOT_TAKEN';
          else if ((await rows(client, SLOT_USE_SQL, [DEMO_IDS.linkSlot])).length) link = 'SLOT_IN_USE';
          else {
            const done = await rows(client, `UPDATE "Contact" SET "userId" = $1, "updatedAt" = $2::timestamptz WHERE "id" = $3 AND "userId" IS NULL RETURNING "id"`, [user.id, nowIso, DEMO_IDS.linkSlot]);
            if (done.length) { await auditLink(client, user.id, null, DEMO_IDS.linkSlot); link = 'LINKED'; userContact = DEMO_IDS.linkSlot; }
            else link = 'DEMO_SLOT_TAKEN';
          }
        }
      }
    }

    // members: demo_ct_1..3 and the account's Contact (demo_ct_4 as a plain member when nobody is linked)
    const memberIds = [...DEMO_IDS.contacts.slice(0, 3)];
    const extra = userContact ?? (link === 'USER_HAS_OTHER_CONTACT' ? null : DEMO_IDS.linkSlot);
    if (extra && !memberIds.includes(extra)) memberIds.push(extra);
    const insMembers = await rows(client,
      `INSERT INTO "RotationMember"("rotationId","contactId","order")
       SELECT $1, v.id, v.ord FROM unnest($2::text[], $3::int[]) AS v(id, ord) ON CONFLICT ("rotationId","contactId") DO NOTHING RETURNING "contactId"`,
      [DEMO_IDS.rotation, memberIds, memberIds.map((_, i) => i)]);

    // the cover request: the account's Contact (else demo_ct_2) is asked to take a shift that a demo person holds
    const members = await rows(client, `SELECT "contactId", "order" FROM "RotationMember" WHERE "rotationId" = $1 ORDER BY "order", "contactId"`, [DEMO_IDS.rotation]);
    const target = userContact ?? DEMO_IDS.contacts[1];
    const world = await loadWorld(client, rot, members);
    const shift = pickShift(world, target, nowMs);
    if (!shift) throw new DemoDataError('NO_SHIFT', 'no demo shift found');
    const expiresAt = new Date(Math.min(shift.startAt.getTime(), nowMs + 48 * HOUR));

    const [cur] = await rows(client, `SELECT "status"::text AS "status", "expiresAt", "rotationId", "contactId", "fromContactId", "startAt", "endAt" FROM "Override" WHERE "id" = $1 FOR UPDATE`, [DEMO_IDS.cover]);
    const params = [DEMO_IDS.cover, DEMO_IDS.rotation, target, shift.fromContactId, shift.startAt.toISOString(), shift.endAt.toISOString(), nowIso, expiresAt.toISOString()];
    let request = 'KEPT';
    let createdOverride = 0;
    if (!cur) {
      await client.query(
        `INSERT INTO "Override"("id","rotationId","contactId","fromContactId","startAt","endAt","reason","createdBy","kind","status","requestedAt","expiresAt","pairId")
         VALUES ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,'데모 대타 요청 (demo)','demo_seed','COVER','PENDING',$7::timestamptz,$8::timestamptz,NULL)`, params);
      request = 'CREATED';
      createdOverride = 1;
    } else if (!keepable(cur, world, target, nowMs)) {
      await client.query(
        `UPDATE "Override" SET "rotationId"=$2,"contactId"=$3,"fromContactId"=$4,"startAt"=$5::timestamptz,"endAt"=$6::timestamptz,"reason"='데모 대타 요청 (demo)',
                "createdBy"='demo_seed',"kind"='COVER',"status"='PENDING',"requestedAt"=$7::timestamptz,"expiresAt"=$8::timestamptz,"respondedAt"=NULL,"respondedBy"=NULL,"pairId"=NULL
          WHERE "id" = $1`, params);
      request = 'REFRESHED';
    }

    return {
      ok: true, code: 'SEEDED',
      inserted: { Contact: insContacts.length, Rotation: insRot.length, RotationMember: insMembers.length, Override: createdOverride },
      link, request,
    };
  });
}

// ───────────────────────────── remove ─────────────────────────────

// A row outside the demo range that uses demo data. Any hit stops remove (nothing is deleted).
const dc = (col) => `"${col}" ${DEMO_LIKE}`;
const notDemoRot = `"rotationId" NOT IN ${DEMO_ROT}`;
const BLOCKER_CHECKS = [
  { table: 'EscalationStep', column: 'targetId', where: `"targetType" = 'PERSON' AND ${dc('targetId')}` },
  { table: 'EscalationStep', column: 'targetId', where: `"targetType" = 'ROTATION' AND ${dc('targetId')}` },
  { table: 'Responder', column: 'contactId', where: dc('contactId') },
  { table: 'ResponderTemplateMember', column: 'contactId', where: dc('contactId') },
  { table: 'RotationMember', column: 'contactId', where: `${notDemoRot} AND ${dc('contactId')}` },
  { table: 'RotationPin', column: 'contactId', where: `${notDemoRot} AND ${dc('contactId')}` },
  { table: 'Override', column: 'contactId', where: `${notDemoRot} AND "id" NOT ${DEMO_LIKE} AND ${dc('contactId')}` },
  { table: 'Override', column: 'fromContactId', where: `${notDemoRot} AND "id" NOT ${DEMO_LIKE} AND ${dc('fromContactId')}` },
  { table: 'Leave', column: 'contactId', where: dc('contactId') },
  { table: 'Leave', column: 'replacementId', where: dc('replacementId') },
  { table: 'Assignment', column: 'contactId', where: dc('contactId') }, // no foreign key (docs/specs/oncall-escalation.md R1-1)
  // these three would be set to NULL by the foreign key when the Contact goes: that rewrites history, so it is not done silently
  { table: 'NotificationJob', column: 'contactId', where: dc('contactId') },
  { table: 'NotificationLog', column: 'contactId', where: dc('contactId') },
  { table: 'RemediationRequest', column: 'decidedBy', where: dc('decidedBy') },
];

export async function remove(client, { log = console.log } = {}) {
  return inTransaction(client, async () => {
    // Same order as the API's rotation DELETE and override writes: Rotation lock, advisory lock, Override rows.
    await client.query(`SELECT "id" FROM "Rotation" WHERE "id" ${DEMO_LIKE} ORDER BY "id" FOR UPDATE`);
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('override:' || "id")) FROM "Rotation" WHERE "id" ${DEMO_LIKE}`);
    // Then the demo Contact rows, in id order, before the blocker checks: the API takes Contact rows after the advisory lock and before the
    // Override row (apiRepo.ts "Lock order": Rotation -> advisory -> Contact -> Override), and setUserContact locks a Contact row, so a
    // concurrent link or override request waits here instead of seeing a half-removed demo set. Override rows come last, as in the API.
    const demoContacts = await rows(client, `SELECT "id", "userId" FROM "Contact" WHERE "id" ${DEMO_LIKE} ORDER BY "id" FOR UPDATE`);
    await client.query(`SELECT "id" FROM "Override" WHERE "rotationId" IN ${DEMO_ROT} OR "id" ${DEMO_LIKE} ORDER BY "id" FOR UPDATE`);

    const blockers = [];
    for (const c of BLOCKER_CHECKS) {
      const [{ n }] = await rows(client, `SELECT count(*)::int AS n FROM "${c.table}" WHERE ${c.where}`);
      if (n > 0) blockers.push({ table: c.table, column: c.column, count: n });
    }
    if (blockers.length) { // only locks were taken so far, no row was written; COMMIT releases them
      log(MESSAGES.blocked);
      for (const b of blockers) log(`  ${b.table}.${b.column}: ${b.count}`);
      return { ok: false, code: 'BLOCKED', blockers };
    }

    const deleted = {};
    const del = async (table, where) => {
      const [{ n }] = await rows(client, `WITH d AS (DELETE FROM "${table}" WHERE ${where} RETURNING 1) SELECT count(*)::int AS n FROM d`);
      deleted[table] = n;
    };
    const demoContact = `"contactId" ${DEMO_LIKE}`;
    await del('Override', `"rotationId" IN ${DEMO_ROT} OR "id" ${DEMO_LIKE}`);
    await del('RotationPin', `"rotationId" IN ${DEMO_ROT}`);
    await del('RotationMember', `"rotationId" IN ${DEMO_ROT}`);
    await del('Rotation', `"id" ${DEMO_LIKE}`);
    await del('ContactScope', demoContact);
    await del('ChannelVerification', demoContact);
    // the audit history sample; the demo Users stay (users are not deleted), and rows that do not start with demo_ stay even if they point at demo data
    await del('ContactRevealLog', `"id" ${DEMO_LIKE}`);
    await del('AuditLog', `"id" ${DEMO_LIKE}`);
    await del('Contact', `"id" ${DEMO_LIKE}`);
    // a linked account loses its Contact: the same audit row the API writes on unlink (the locked rows above are what was deleted)
    for (const c of demoContacts) if (c.userId) await auditLink(client, c.userId, c.id, null);
    return { ok: true, code: 'REMOVED', deleted };
  });
}

// ───────────────────────────── command line ─────────────────────────────

const EMAIL_MAX = 254;
const validEmail = (s) => s.length <= EMAIL_MAX && !/[\s\u0000-\u001f]/.test(s) && s.split('@').length === 2 && s.split('@').every((p) => p.length > 0);

async function defaultConnect(url) {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

const summary = (obj) => Object.entries(obj).map(([k, v]) => `${k}: ${v}`).join(', ');

/** Returns the exit code: 0 done, 1 refused (BLOCKED), 2 bad input (the database is not touched), 3 database or connection failure. */
export async function runCli({ env, connect = defaultConnect, log = console.log, errLog = console.error }) {
  const action = env.DEMO_ACTION;
  const email = (env.DEMO_LINK_EMAIL ?? '').trim();
  // only seed-history ignores DEMO_LINK_EMAIL (not even validated); seed and remove validate it like main
  const usesEmail = action !== 'seed-history';
  if ((action !== 'seed' && action !== 'seed-history' && action !== 'remove') || env.DEMO_CONFIRM !== action || !env.DIRECT_URL || (usesEmail && email && !validEmail(email))) {
    errLog(MESSAGES.input);
    return 2;
  }
  let client;
  try {
    client = await connect(env.DIRECT_URL);
    if (action === 'seed') {
      const r = await seed(client, { linkEmail: email || undefined, log });
      if (!r.ok) return 1;
      log(MESSAGES.seeded);
      log(`inserted - ${summary(r.inserted)}`);
      log(`link: ${r.link}, request: ${r.request}`);
      return 0;
    }
    if (action === 'seed-history') {
      const r = await seedHistory(client, { log });
      if (!r.ok) return 1;
      log(MESSAGES.historySeeded);
      log(`inserted - ${summary(r.inserted)}`);
      return 0;
    }
    const r = await remove(client, { log });
    if (!r.ok) return 1;
    log(MESSAGES.removed);
    log(`deleted - ${summary(r.deleted)}`);
    return 0;
  } catch {
    errLog(MESSAGES.db);
    return 3;
  } finally {
    try { await client?.end?.(); } catch { /* nothing to do */ }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await runCli({ env: process.env });
