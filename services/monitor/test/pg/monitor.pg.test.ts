// Real Postgres, throw-away database: the migrations and db/sql/roles.sql are applied, then every statement runs AS
// alarmops_monitor. If a grant is missing this fails with "permission denied" here instead of in production.
// TEST_DATABASE_URL = a superuser URL on localhost (the test creates and drops its own database).
import { FakeSender } from '@alarmops/core';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PgMonitorStore } from '../../src/repo.js';
import { resolveTargets } from '../../src/recipients.js';
import { runWatcher } from '../../src/watcher.js';

const base = process.env.TEST_DATABASE_URL;
if (!base) throw new Error('TEST_DATABASE_URL is required (npm run test:sql)');
const host = new URL(base).hostname.replace(/^\[|\]$/g, '');
if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error(`refusing to run against host "${host}": throw-away localhost Postgres only`);

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const DB = `monitor_test_${process.pid}_${randomBytes(3).toString('hex')}`;
const PASSWORD = randomBytes(18).toString('hex');
const urlFor = (db: string, user?: string, password?: string): string => { const u = new URL(base); u.pathname = `/${db}`; if (user) { u.username = user; u.password = password ?? ''; } return u.toString(); };

let admin: pg.Client;
let owner: pg.Client;
let pool: pg.Pool;
let store: PgMonitorStore;

const q = (sql: string, values: unknown[] = []) => owner.query(sql, values);
const asMonitor = (sql: string, values: unknown[] = []) => pool.query(sql, values);

beforeAll(async () => {
  admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${DB}"`);
  owner = new pg.Client({ connectionString: urlFor(DB) });
  await owner.connect();
  const dir = join(root, 'db', 'prisma', 'migrations');
  for (const m of readdirSync(dir).filter((d) => /^\d{4}_/.test(d)).sort()) await owner.query(readFileSync(join(dir, m, 'migration.sql'), 'utf8'));
  const roles = readFileSync(join(root, 'db', 'sql', 'roles.sql'), 'utf8');
  await owner.query(roles);
  const { rows } = await owner.query('SELECT format($1, $2::text) AS q', ['ALTER ROLE alarmops_monitor PASSWORD %L', PASSWORD]);
  await owner.query(rows[0].q);
  owner.on('error', () => undefined);
  pool = new pg.Pool({ connectionString: urlFor(DB, 'alarmops_monitor', PASSWORD), max: 12 });
  pool.on('error', () => undefined); // a backend killed by DROP DATABASE ... FORCE must not surface as an unhandled error
  store = new PgMonitorStore(pool);
});

afterAll(async () => {
  await pool?.end().catch(() => undefined); // our own connections first, so FORCE has nothing of ours left to kill
  await owner?.end().catch(() => undefined);
  await admin?.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => undefined);
  await admin?.end().catch(() => undefined);
});

beforeEach(async () => {
  for (const t of ['MonitorAlertState', 'TickHeartbeat', 'Leave', 'Override', 'RotationPin', 'RotationMember', 'Rotation', 'Contact', 'User', 'Customer']) await q(`DELETE FROM "${t}"`);
});

const heartbeat = (name: string, o: { status?: string; failures?: number; finishedAgo?: string | null } = {}) =>
  q(`INSERT INTO "TickHeartbeat"("name","lastStartedAt","lastFinishedAt","lastStatus","consecutiveFailures")
     VALUES ($1, now() - interval '30 seconds', ${o.finishedAgo === null ? 'NULL' : `now() - interval '${o.finishedAgo ?? '20 seconds'}'`}, $2::"TickStatus", $3)`, [name, o.status ?? 'OK', o.failures ?? 0]);
const healthyTicks = async () => { for (const n of ['group', 'reconcile', 'escalation', 'notify', 'retention']) await heartbeat(n); };
const degradedNotify = async () => { for (const n of ['group', 'reconcile', 'escalation', 'retention']) await heartbeat(n); await heartbeat('notify', { status: 'DEGRADED' }); };
const setState = (name: string, openedAgo: string, sentAgo: string) =>
  q(`UPDATE "MonitorAlertState" SET "openedAt" = now() - interval '${openedAgo}', "lastSentAt" = now() - interval '${sentAgo}' WHERE "name" = $1`, [name]);

async function staffFixtures() {
  await q(`INSERT INTO "Customer"("id","name","slug","updatedAt") VALUES ('cust-1','Acme Corp','acme',now())`);
  const user = (id: string, role: string, status: string, customerId: string | null) =>
    q(`INSERT INTO "User"("id","email","name","customerId","role","status","updatedAt") VALUES ($1,$2,$1,$3,$4::"ConsoleRole",$5::"UserStatus",now())`, [id, `${id}@msp.example`, customerId, role, status]);
  const contact = (id: string, kind: string, customerId: string | null, userId: string | null, o: { active?: boolean; email?: string | null; slack?: string | null } = {}) =>
    q(`INSERT INTO "Contact"("id","kind","customerId","userId","name","email","phone","slackUserId","emailVerifiedAt","slackVerifiedAt","active","updatedAt")
       VALUES ($1,$2::"ContactKind",$3,$4,$1,$5,'+821099998888',$6,now(),now(),$7,now())`, [id, kind, customerId, userId, o.email === undefined ? `${id}@msp.example` : o.email, o.slack === undefined ? `U0${id.toUpperCase()}` : o.slack, o.active ?? true]);
  await user('u-admin', 'ADMIN', 'ACTIVE', null);
  await user('u-admin-off', 'ADMIN', 'DISABLED', null);
  await user('u-oper', 'OPERATOR', 'ACTIVE', null);
  await user('u-cadmin', 'ADMIN', 'ACTIVE', 'cust-1');
  await contact('c-oncall', 'INTERNAL', null, null);
  await contact('c-admin', 'INTERNAL', null, 'u-admin');
  await contact('c-admin-off', 'INTERNAL', null, 'u-admin-off');
  await contact('c-oper', 'INTERNAL', null, 'u-oper');
  await contact('c-inactive', 'INTERNAL', null, null, { active: false });
  await contact('c-customer', 'CUSTOMER', 'cust-1', null);
  await contact('c-cadmin', 'CUSTOMER', 'cust-1', 'u-cadmin');
  await q(`INSERT INTO "Rotation"("id","scope","customerId","name","cadence","handoverDow","handoverMin","anchorAt") VALUES ('rot-msp','MSP',NULL,'msp','DAILY',1,600, now() - interval '1 hour')`);
  await q(`INSERT INTO "RotationMember"("rotationId","contactId","order") VALUES ('rot-msp','c-oncall',0)`);
  await q(`INSERT INTO "Rotation"("id","scope","customerId","name","cadence","handoverDow","handoverMin","anchorAt") VALUES ('rot-cust','CUSTOMER','cust-1','cust','DAILY',1,600, now() - interval '1 hour')`);
  await q(`INSERT INTO "RotationMember"("rotationId","contactId","order") VALUES ('rot-cust','c-customer',0)`);
}

describe('grants: every repo statement runs as alarmops_monitor', () => {
  it('dbNow / heartbeats / states / staff world', async () => {
    await healthyTicks();
    await staffFixtures();
    const now = await store.dbNow();
    expect(Math.abs(now.getTime() - Date.now())).toBeLessThan(5000);
    expect((await store.heartbeats()).map((h) => h.name).sort()).toEqual(['escalation', 'group', 'notify', 'reconcile', 'retention']);
    expect(await store.problemNames()).toEqual([]);
    await store.staffWorld();
  });

  it('the role really cannot read what it must not (phone, CloudAccount), delete, or rewrite a key', async () => {
    await expect(asMonitor('SELECT "phone" FROM "Contact"')).rejects.toMatchObject({ code: '42501' });
    await expect(asMonitor('SELECT "email" FROM "User"')).rejects.toMatchObject({ code: '42501' });
    await expect(asMonitor('SELECT "id" FROM "CloudAccount"')).rejects.toMatchObject({ code: '42501' });
    await expect(asMonitor('DELETE FROM "MonitorAlertState"')).rejects.toMatchObject({ code: '42501' });
    await expect(asMonitor('UPDATE "MonitorAlertState" SET "name" = \'x\'')).rejects.toMatchObject({ code: '42501' });
    await expect(asMonitor('UPDATE "TickHeartbeat" SET "lastStatus" = \'OK\'')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('heartbeats (DB now())', () => {
  it('returns ages computed by the database and the status columns', async () => {
    await heartbeat('notify', { status: 'ERROR', failures: 4, finishedAgo: '200 seconds' });
    await heartbeat('group', { finishedAgo: null });
    const rows = await store.heartbeats();
    const notify = rows.find((r) => r.name === 'notify')!;
    expect(notify).toMatchObject({ lastStatus: 'ERROR', consecutiveFailures: 4 });
    expect(notify.finishedAgeMs!).toBeGreaterThan(199_000);
    expect(notify.finishedAgeMs!).toBeLessThan(215_000);
    expect(rows.find((r) => r.name === 'group')!.finishedAgeMs).toBeNull();
  });
});

describe('claims (single statements)', () => {
  it('open: the first wins and returns the previous row, the second gets null', async () => {
    await store.ensureState('notify');
    await store.ensureState('notify'); // idempotent
    const a = await store.claimOpen('notify');
    expect(a).toMatchObject({ kind: 'open', name: 'notify', repeat: 0, prev: { state: 'OK', openedAt: null, lastSentAt: null } });
    expect(a!.openedAt.getTime()).toBe(a!.sentAt.getTime());
    expect(await store.claimOpen('notify')).toBeNull();
    expect(await store.problemNames()).toEqual(['notify']);
  });

  it('repeat: null at 29 min, a claim at 30 min with repeat = elapsed / 30 min and the previous lastSentAt', async () => {
    await store.ensureState('notify');
    await store.claimOpen('notify');
    expect(await store.claimRepeat('notify', 30)).toBeNull();
    await setState('notify', '31 minutes', '29 minutes');
    expect(await store.claimRepeat('notify', 30)).toBeNull();
    await setState('notify', '91 minutes', '30 minutes 2 seconds');
    const prev = (await q('SELECT "lastSentAt" FROM "MonitorAlertState" WHERE "name" = \'notify\'')).rows[0].lastSentAt as Date;
    const c = await store.claimRepeat('notify', 30);
    expect(c).toMatchObject({ kind: 'repeat', repeat: 3 });
    expect(c!.prev.lastSentAt!.getTime()).toBe(prev.getTime());
    expect(c!.sentAt.getTime()).toBeGreaterThan(prev.getTime());
    expect(await store.claimRepeat('notify', 30)).toBeNull();
  });

  it('repeat interval is a parameter (holiday-data: a day)', async () => {
    await store.ensureState('holiday-data');
    await store.claimOpen('holiday-data');
    await setState('holiday-data', '25 hours', '2 hours');
    expect(await store.claimRepeat('holiday-data', 1440)).toBeNull();
    await setState('holiday-data', '49 hours', '24 hours 2 seconds');
    expect(await store.claimRepeat('holiday-data', 1440)).toMatchObject({ repeat: 2 });
  });

  it('rollback puts the previous values back only while the claim is still the current state', async () => {
    await store.ensureState('notify');
    const open = (await store.claimOpen('notify'))!;
    expect(await store.rollback(open)).toBe(true);
    expect((await q('SELECT "state","openedAt","lastSentAt" FROM "MonitorAlertState" WHERE "name" = \'notify\'')).rows[0]).toEqual({ state: 'OK', openedAt: null, lastSentAt: null });
    expect(await store.rollback(open)).toBe(false); // nothing left to undo

    const again = (await store.claimOpen('notify'))!;
    await setState('notify', '91 minutes', '30 minutes 2 seconds');
    const rep = (await store.claimRepeat('notify', 30))!;
    expect(await store.rollback(again)).toBe(false); // the state moved on: the old claim must not overwrite it
    expect(await store.rollback(rep)).toBe(true);
    expect(await store.problemNames()).toEqual(['notify']);
  });

  it('recover closes in one statement and returns the episode; rollback reopens it only if nothing happened since', async () => {
    await store.ensureState('notify');
    const open = (await store.claimOpen('notify'))!;
    const rec = (await store.claimRecover('notify'))!;
    expect(rec).toMatchObject({ kind: 'recover', name: 'notify' });
    expect(rec.openedAt.getTime()).toBe(open.openedAt.getTime());
    expect(await store.claimRecover('notify')).toBeNull();
    expect(await store.problemNames()).toEqual([]);
    expect(await store.rollback(rec)).toBe(true);
    expect(await store.problemNames()).toEqual(['notify']);
    const rec2 = (await store.claimRecover('notify'))!;
    await new Promise((r) => setTimeout(r, 5));
    const next = await store.claimOpen('notify'); // a new problem started after the recovery
    expect(next).not.toBeNull();
    expect(await store.rollback(rec2)).toBe(false);
  });

  it('prev is the value the winner really replaced: a claim that waited on a row lock reports the committed value, and its rollback cannot overwrite a newer state', async () => {
    await store.ensureState('notify');
    await store.claimOpen('notify');
    await setState('notify', '91 minutes', '31 minutes');
    const other = new pg.Client({ connectionString: urlFor(DB) });
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query(`UPDATE "MonitorAlertState" SET "lastSentAt" = now() - interval '40 minutes' WHERE "name" = 'notify'`);
      const committed = (await other.query('SELECT "lastSentAt" FROM "MonitorAlertState" WHERE "name" = \'notify\'')).rows[0].lastSentAt as Date;
      const pending = store.claimRepeat('notify', 30); // blocks on the row lock
      await new Promise((r) => setTimeout(r, 300));
      await other.query('COMMIT');
      const c = (await pending)!;
      expect(c.prev.lastSentAt!.getTime()).toBe(committed.getTime());
      // a newer decision lands; the old claim's rollback must not undo it
      await q(`UPDATE "MonitorAlertState" SET "lastSentAt" = now() + interval '1 second' WHERE "name" = 'notify'`);
      expect(await store.rollback(c)).toBe(false);
    } finally { await other.end(); }
  });

  it('20 simultaneous connections: exactly one wins open, one wins a repeat, one wins the recovery', async () => {
    await store.ensureState('notify');
    const wins = async (f: () => Promise<unknown>) => (await Promise.all(Array.from({ length: 20 }, f))).filter(Boolean).length;
    expect(await wins(() => store.claimOpen('notify'))).toBe(1);
    await setState('notify', '91 minutes', '31 minutes');
    expect(await wins(() => store.claimRepeat('notify', 30))).toBe(1);
    expect(await wins(() => store.claimRecover('notify'))).toBe(1);
  });
});

describe('staffWorld: only MSP staff, only granted columns', () => {
  it('returns MSP rotations and INTERNAL, active contacts; no customer contact, no phone; ADMIN users of the MSP', async () => {
    await staffFixtures();
    const w = await store.staffWorld();
    expect(w.rotations.map((r) => r.id)).toEqual(['rot-msp']);
    expect(w.rotations[0]!.members).toEqual([{ contactId: 'c-oncall', order: 0 }]);
    const ids = w.contacts.map((c) => c.id).sort();
    expect(ids).toEqual(['c-admin', 'c-admin-off', 'c-oncall', 'c-oper']);
    for (const c of w.contacts) { expect(c.kind).toBe('INTERNAL'); expect(c.customerId).toBeNull(); expect(c).not.toHaveProperty('phone'); expect(c.name).toBe(''); }
    expect([...w.adminUserIds]).toEqual(['u-admin']);
    expect(JSON.stringify(w)).not.toContain('Acme');
    expect(JSON.stringify(w)).not.toContain('99998888');
  });

  it('decides recipients from real rows: on-call, then (rotation emptied) ADMIN only', async () => {
    await staffFixtures();
    const at = await store.dbNow();
    expect(resolveTargets(await store.staffWorld(), at).map((t) => t.targetId)).toEqual(['c-oncall', 'c-oncall']);
    await q('DELETE FROM "RotationMember"');
    expect(resolveTargets(await store.staffWorld(), at).map((t) => `${t.channel}:${t.targetId}`).sort()).toEqual(['EMAIL:c-admin', 'SLACK_DM:c-admin']);
  });

  it('an accepted override and a leave are honoured (core onCallAt)', async () => {
    await staffFixtures();
    await q(`INSERT INTO "Override"("id","rotationId","contactId","startAt","endAt","createdBy","kind","status") VALUES ('ov-1','rot-msp','c-oper', now() - interval '1 hour', now() + interval '1 hour','u-admin','COVER','ACCEPTED')`);
    const at = await store.dbNow();
    expect(resolveTargets(await store.staffWorld(), at).map((t) => t.targetId)).toEqual(['c-oper', 'c-oper']);
    await q(`INSERT INTO "Leave"("id","contactId","replacementId","startDate","endDate","createdBy") VALUES ('lv-1','c-oper','c-admin', (now() AT TIME ZONE 'Asia/Seoul')::date - 1, (now() AT TIME ZONE 'Asia/Seoul')::date + 1,'u-admin')`);
    expect(resolveTargets(await store.staffWorld(), at).map((t) => t.targetId)).toEqual(['c-admin', 'c-admin']);
  });
});

describe('runWatcher on the real store', () => {
  const mk = () => { const slack = new FakeSender('slack'); const email = new FakeSender('ses'); return { slack, email, bundle: { SLACK: slack, EMAIL: email } }; };
  const run = (s: ReturnType<typeof mk>) => runWatcher({ store, senders: s.bundle, log: () => undefined });
  const state = async () => (await q('SELECT "state","openedAt","lastSentAt" FROM "MonitorAlertState" WHERE "name" = \'notify\'')).rows[0];

  it('immediate alert, nothing at 29 min, repeat at 30, recovery once', async () => {
    await staffFixtures();
    await degradedNotify();
    const s = mk();
    expect(await run(s)).toMatchObject({ opened: 1, sent: 2 });
    const openedAt = ((await state()).openedAt as Date).toISOString();
    expect(s.slack.sent[0]!.idempotencyKey).toBe(`monitor:notify:${openedAt}:0:SLACK_DM:c-oncall`);
    await setState('notify', '29 minutes', '29 minutes');
    await run(s);
    expect(s.slack.sent).toHaveLength(1);
    await setState('notify', '31 minutes', '30 minutes 2 seconds');
    await run(s);
    expect(s.slack.sent).toHaveLength(2);
    expect(s.email.sent[1]!.idempotencyKey).toMatch(/:1:EMAIL:c-oncall$/);
    await q('DELETE FROM "TickHeartbeat"');
    await healthyTicks();
    expect(await run(s)).toMatchObject({ recovered: 1 });
    expect(s.slack.sent[2]!.idempotencyKey).toMatch(/:recovered:SLACK_DM:c-oncall$/);
    await run(s);
    expect(s.slack.sent).toHaveLength(3);
    expect((await state()).state).toBe('OK');
  });

  it('two overlapping invocations send one alert', async () => {
    await staffFixtures();
    await degradedNotify();
    const s = mk();
    await Promise.all(Array.from({ length: 6 }, () => run(s)));
    expect(s.slack.sent).toHaveLength(1);
    expect(s.email.sent).toHaveLength(1);
  });

  it('send failure rolls the claim back; the next run delivers', async () => {
    await staffFixtures();
    await degradedNotify();
    const s = mk();
    const orig = [s.slack.send.bind(s.slack), s.email.send.bind(s.email)] as const;
    const refuse = async () => ({ ok: false as const, error: 'x', retryable: false, code: 'NOT_CONFIGURED' as const });
    s.slack.send = refuse; s.email.send = refuse;
    await expect(run(s)).rejects.toMatchObject({ label: 'all_failed' });
    expect(await state()).toMatchObject({ state: 'OK', openedAt: null, lastSentAt: null });
    s.slack.send = orig[0]; s.email.send = orig[1];
    expect(await run(s)).toMatchObject({ opened: 1, sent: 2 });
  });

  it('on-call gap goes to the ADMINs through the real queries', async () => {
    await staffFixtures();
    await q('DELETE FROM "RotationMember"');
    await degradedNotify();
    const s = mk();
    await run(s);
    expect(s.email.sent.map((m) => m.to)).toEqual(['c-admin@msp.example']);
  });

  it('a DB that cannot be reached makes the run throw', async () => {
    const dead = new pg.Pool({ connectionString: urlFor('no_such_db_' + process.pid, 'alarmops_monitor', PASSWORD), max: 1 });
    try {
      await expect(runWatcher({ store: new PgMonitorStore(dead), senders: mk().bundle, log: () => undefined })).rejects.toThrow();
    } finally { await dead.end(); }
  });
});

describe('demo rows (db/scripts/demo-data.mjs: ids start with "demo_") are never recipients', () => {
  it('staffWorld and digestStaff skip demo contacts and demo rotations; look-alike ids stay', async () => {
    await staffFixtures();
    await q(`INSERT INTO "Contact"("id","kind","customerId","userId","name","email","phone","slackUserId","emailVerifiedAt","active","updatedAt")
      VALUES ('demo_ct_1','INTERNAL',NULL,NULL,'d','demo1@example.com','+821000000091','U0DEMO',now(),true,now()),
             ('demoX1','INTERNAL',NULL,NULL,'x','demox1@msp.example','+821000000092','U0DEMOX',now(),true,now()),
             ('demo-1','INTERNAL',NULL,NULL,'x','demo-1@msp.example','+821000000093','U0DEMOD',now(),true,now())`);
    await q(`INSERT INTO "Rotation"("id","scope","customerId","name","cadence","handoverDow","handoverMin","anchorAt") VALUES ('demo_rot_1','MSP',NULL,'demo','DAILY',1,600, now() - interval '1 hour'),('demoXrot','MSP',NULL,'x','DAILY',1,600, now() - interval '1 hour')`);
    await q(`INSERT INTO "RotationMember"("rotationId","contactId","order") VALUES ('demo_rot_1','demo_ct_1',0)`);
    const w = await store.staffWorld();
    expect(w.rotations.map((r) => r.id).sort()).toEqual(['demoXrot', 'rot-msp']);
    expect(w.contacts.map((c) => c.id)).not.toContain('demo_ct_1');
    expect(w.contacts.map((c) => c.id)).toEqual(expect.arrayContaining(['demoX1', 'demo-1']));
    expect((await store.digestStaff()).contacts.map((c) => c.id)).not.toContain('demo_ct_1');
  });
});
