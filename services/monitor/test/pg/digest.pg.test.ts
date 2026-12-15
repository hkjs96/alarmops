// Real Postgres, throw-away database: the D-46 digest statements run AS alarmops_monitor (grants, claim, window, no leaks).
// TEST_DATABASE_URL = a superuser URL on localhost (the test creates and drops its own database).
import { FakeSender } from '@alarmops/core';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runDigest } from '../../src/digest.js';
import { PgMonitorStore } from '../../src/repo.js';

const base = process.env.TEST_DATABASE_URL;
if (!base) throw new Error('TEST_DATABASE_URL is required (npm run test:sql)');
const host = new URL(base).hostname.replace(/^\[|\]$/g, '');
if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error(`refusing to run against host "${host}": throw-away localhost Postgres only`);

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const DB = `digest_test_${process.pid}_${randomBytes(3).toString('hex')}`;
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
  await owner.query(readFileSync(join(root, 'db', 'sql', 'roles.sql'), 'utf8'));
  const { rows } = await owner.query('SELECT format($1, $2::text) AS q', ['ALTER ROLE alarmops_monitor PASSWORD %L', PASSWORD]);
  await owner.query(rows[0].q);
  owner.on('error', () => undefined);
  pool = new pg.Pool({ connectionString: urlFor(DB, 'alarmops_monitor', PASSWORD), max: 12 });
  pool.on('error', () => undefined);
  store = new PgMonitorStore(pool);
});

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await owner?.end().catch(() => undefined);
  await admin?.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch(() => undefined);
  await admin?.end().catch(() => undefined);
});

beforeEach(async () => {
  for (const t of ['DigestDelivery', 'OffboardResidual', 'Incident', 'NotificationChannel', 'Contact', 'User', 'Customer']) await q(`DELETE FROM "${t}"`);
});

const WIN_FROM = new Date('2026-12-02T01:00:00Z');
const WIN_TO = new Date('2026-12-03T01:00:00Z');

async function customers() {
  for (const [id, name, status] of [['cust-a', 'Acme Corp', 'SUSPENDED'], ['cust-b', 'Beta Ltd', 'SUSPENDED'], ['cust-c', 'Gamma Inc', 'TERMINATED'], ['cust-d', 'Delta Co', 'ACTIVE']]) {
    await q(`INSERT INTO "Customer"("id","name","slug","status","updatedAt") VALUES ($1,$2,$1,$3::"CustomerStatus",now())`, [id, name, status]);
  }
}
const incident = (id: string, customerId: string | null, at: string, suppressed: string | null = 'CUSTOMER_SUSPENDED') =>
  q(`INSERT INTO "Incident"("id","axis","customerId","title","severity","triggeredAt","accountIds","pagingSuppressed")
     VALUES ($1,$1,$2,'SECRET-INCIDENT-TITLE','SEV_1',$3::timestamptz, ARRAY['123456789012'], $4::"PagingSuppressedReason")`, [id, customerId, at, suppressed]);

describe('digest statements run as alarmops_monitor', () => {
  it('digestData: counts per customer in [from, to), no title / account id in the result, names from Customer', async () => {
    await customers();
    await incident('i1', 'cust-a', '2026-12-02T02:00:00Z');
    await incident('i2', 'cust-a', '2026-12-02T09:00:00Z');
    await incident('i3', 'cust-b', '2026-12-02T05:00:00Z');
    await incident('i-before', 'cust-b', '2026-12-02T00:59:00Z'); // before the window
    await incident('i-edge', 'cust-b', '2026-12-03T01:00:00Z'); // `to` is exclusive
    await incident('i-normal', 'cust-d', '2026-12-02T05:00:00Z', null); // not suppressed: not a digest item
    await incident('i-unmapped', null, '2026-12-02T05:00:00Z');
    await q(`INSERT INTO "OffboardResidual"("customerId","sourceKey","firstAt","lastAt","count") VALUES ('cust-c','aws:123456789012','2026-11-01T00:00:00Z','2026-12-02T07:00:00Z',5)`);
    await q(`INSERT INTO "OffboardResidual"("customerId","sourceKey","firstAt","lastAt","count") VALUES ('cust-c','aws:210987654321','2026-11-01T00:00:00Z','2026-12-02T08:00:00Z',12)`);
    await q(`INSERT INTO "OffboardResidual"("customerId","sourceKey","firstAt","lastAt","count") VALUES ('cust-c','aws:555555555555','2026-11-01T00:00:00Z','2026-11-20T08:00:00Z',3)`); // old: counted in total only
    const d = await store.digestData(WIN_FROM, WIN_TO);
    expect(d.suspended.map((s) => [s.customerName, s.incidents])).toEqual([['Acme Corp', 2], ['Beta Ltd', 1]]);
    expect(d.suspended[0]).toMatchObject({ customerId: 'cust-a', firstAt: new Date('2026-12-02T02:00:00Z'), lastAt: new Date('2026-12-02T09:00:00Z') });
    expect(d.terminatedResiduals).toEqual([{ customerId: 'cust-c', customerName: 'Gamma Inc', sources: 2, lastEventAt: new Date('2026-12-02T08:00:00Z'), totalEvents: 20 }]);
    const text = JSON.stringify(d);
    expect(text).not.toMatch(/SECRET-INCIDENT-TITLE|123456789012|210987654321/);
  });

  it('digestData (#328b): offboardingOverdue as alarmops_monitor: 14 days before the window end is in, 13 is out; a DONE step 4 and a completedAt are out; no reason or person in the result', async () => {
    await customers();
    const off = (id: string, cid: string, startedAt: string, steps: Record<string, unknown>, completedAt: string | null) =>
      q(`INSERT INTO "CustomerOffboarding"("id","customerId","startedByUserId","reason","steps","startedAt","completedAt") VALUES ($1,$2,'u-secret','SECRET-REASON',$3::jsonb,$4::timestamptz,$5::timestamptz)`, [id, cid, JSON.stringify(steps), startedAt, completedAt]);
    for (const [id, name] of [['cust-e', 'Eps Co'], ['cust-f', 'Zeta Co'], ['cust-g', 'Eta Co']]) await q(`INSERT INTO "Customer"("id","name","slug","status","updatedAt") VALUES ($1,$2,$1,'TERMINATED'::"CustomerStatus",now())`, [id, name]);
    await off('o-14', 'cust-c', '2026-11-19T01:00:00Z', { PAGING_STOPPED: { state: 'DONE' }, ACCOUNTS_DISABLED: { state: 'MANUAL' } }, null); // exactly 14 days before WIN_TO: in
    await off('o-13', 'cust-e', '2026-11-20T01:00:00Z', {}, null); // 13 days: out
    await off('o-done4', 'cust-f', '2026-10-01T00:00:00Z', { ACCOUNTS_DISABLED: { state: 'DONE' } }, null); // step 4 done: out
    await off('o-completed', 'cust-g', '2026-10-01T00:00:00Z', {}, '2026-11-30T00:00:00Z'); // completed: out
    const d = await store.digestData(WIN_FROM, WIN_TO);
    expect(d.offboardingOverdue).toEqual([{ customerId: 'cust-c', customerName: 'Gamma Inc', startedAt: new Date('2026-11-19T01:00:00Z') }]);
    expect(JSON.stringify(d)).not.toMatch(/SECRET-REASON|u-secret/);
  });

  it('digestChannels: only the MSP-wide (customerId NULL) enabled SLACK_BOT row with a channel id', async () => {
    await customers();
    const ch = (id: string, customerId: string | null, kind: string, slack: string | null, enabled: boolean, scope: boolean) =>
      q(`INSERT INTO "NotificationChannel"("id","customerId","scopeType","scopeId","kind","slackChannelId","enabled","verifiedAt") VALUES ($1,$2,${scope ? `'CUSTOMER'::"ScopeType"` : 'NULL'},${scope ? `'cust-a'` : 'NULL'},$3::"ChannelKind",$4,$5,now())`, [id, customerId, kind, slack, enabled]);
    await ch('ch-cust', 'cust-a', 'SLACK_BOT', 'C0CUSTOMER', true, true);
    await ch('ch-off', null, 'SLACK_BOT', 'C0DISABLED', false, false);
    await ch('ch-msp', null, 'SLACK_BOT', 'C0MSP', true, false);
    expect(await store.digestChannels()).toEqual([{ id: 'ch-msp', slackChannelId: 'C0MSP' }]);
  });

  it('digestStaff: reads the columns it is granted, MSP staff and users only', async () => {
    await customers();
    await q(`INSERT INTO "User"("id","email","name","customerId","role","status","updatedAt") VALUES ('u1','u1@msp.example','u1',NULL,'ADMIN','ACTIVE',now()),('u2','u2@c.example','u2','cust-a','ADMIN','ACTIVE',now())`);
    await q(`INSERT INTO "Contact"("id","kind","customerId","userId","name","email","phone","emailVerifiedAt","active","updatedAt") VALUES ('c1','INTERNAL',NULL,'u1','c1','c1@msp.example','+821000000000',now(),true,now()),('c2','CUSTOMER','cust-a','u2','c2','c2@c.example','+821000000001',now(),true,now())`);
    const w = await store.digestStaff();
    expect(w.contacts.map((c) => c.id)).toEqual(['c1']);
    expect(w.users.map((u) => u.id)).toEqual(['u1']);
    expect(JSON.stringify(w)).not.toContain('+8210');
  });

  it('claimDigest: the first INSERT ... ON CONFLICT DO NOTHING wins; twelve parallel claims give exactly one winner; kinds and targets are separate', async () => {
    const wins = await Promise.all(Array.from({ length: 12 }, () => store.claimDigest('2026-12-03', 'SLACK', 'ch-msp')));
    expect(wins.filter(Boolean)).toHaveLength(1);
    expect(await store.claimDigest('2026-12-03', 'EMAIL', 'ch-msp')).toBe(true);
    expect(await store.claimDigest('2026-12-03', 'SLACK', 'other')).toBe(true);
    expect(await store.claimDigest('2026-12-04', 'SLACK', 'ch-msp')).toBe(true);
    const { rows } = await q(`SELECT "status" FROM "DigestDelivery" WHERE "businessDay" = '2026-12-03' AND "kind" = 'SLACK' AND "targetId" = 'ch-msp'`);
    expect(rows).toEqual([{ status: 'CLAIMED' }]);
  });

  it('finishDigest: CLAIMED -> SENT with ts and sentAt, or FAILED with no sentAt; a final row is never rewritten', async () => {
    await store.claimDigest('2026-12-03', 'SLACK', 't1');
    await store.claimDigest('2026-12-03', 'EMAIL', 't2');
    await store.finishDigest('2026-12-03', 'SLACK', 't1', { status: 'SENT', slackTs: '1700000000.000100', providerMessageId: null });
    await store.finishDigest('2026-12-03', 'EMAIL', 't2', { status: 'FAILED', slackTs: null, providerMessageId: null });
    await store.finishDigest('2026-12-03', 'EMAIL', 't2', { status: 'SENT', slackTs: null, providerMessageId: 'late' });
    const { rows } = await q(`SELECT "targetId", "status", "slackTs", "providerMessageId", ("sentAt" IS NOT NULL) AS sent FROM "DigestDelivery" ORDER BY "targetId"`);
    expect(rows).toEqual([
      { targetId: 't1', status: 'SENT', slackTs: '1700000000.000100', providerMessageId: null, sent: true },
      { targetId: 't2', status: 'FAILED', slackTs: null, providerMessageId: null, sent: false },
    ]);
  });

  it('digestRows: counts per status for that business day only (digest-stale input)', async () => {
    await store.claimDigest('2026-12-03', 'SLACK', 'a');
    await store.claimDigest('2026-12-03', 'EMAIL', 'b');
    await store.claimDigest('2026-12-03', 'EMAIL', 'c');
    await store.claimDigest('2026-12-04', 'EMAIL', 'd');
    await store.finishDigest('2026-12-03', 'EMAIL', 'b', { status: 'SENT', slackTs: null, providerMessageId: 'm' });
    await store.finishDigest('2026-12-03', 'EMAIL', 'c', { status: 'FAILED', slackTs: null, providerMessageId: null });
    expect(await store.digestRows('2026-12-03')).toEqual({ CLAIMED: 1, SENT: 1, FAILED: 1 });
    expect(await store.digestRows('2026-12-05')).toEqual({ CLAIMED: 0, SENT: 0, FAILED: 0 });
  });

  it('the role cannot delete a delivery row, rewrite its key, or read incident titles / account ids', async () => {
    await store.claimDigest('2026-12-03', 'SLACK', 't1');
    await expect(asMonitor('DELETE FROM "DigestDelivery"')).rejects.toMatchObject({ code: '42501' });
    await expect(asMonitor(`UPDATE "DigestDelivery" SET "targetId" = 'x'`)).rejects.toMatchObject({ code: '42501' });
    await expect(asMonitor('SELECT "title" FROM "Incident"')).rejects.toMatchObject({ code: '42501' });
    await expect(asMonitor('SELECT "accountIds" FROM "Incident"')).rejects.toMatchObject({ code: '42501' });
    await expect(asMonitor('SELECT "webhookSecretRef" FROM "NotificationChannel"')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('runDigest on the real database', () => {
  it('end to end: due at 10:00 KST -> one Slack + e-mail copies, rows SENT; a second run sends nothing', async () => {
    await customers();
    await incident('i1', 'cust-a', new Date(Date.now() - 3_600_000).toISOString());
    await q(`INSERT INTO "NotificationChannel"("id","kind","slackChannelId","enabled","verifiedAt") VALUES ('ch-msp','SLACK_BOT','C0MSP',true,now())`);
    await q(`INSERT INTO "User"("id","email","name","customerId","role","status","updatedAt") VALUES ('u1','u1@msp.example','u1',NULL,'ADMIN','ACTIVE',now())`);
    await q(`INSERT INTO "Contact"("id","kind","customerId","userId","name","email","emailVerifiedAt","active","updatedAt") VALUES ('c1','INTERNAL',NULL,'u1','c1','c1@msp.example','2026-01-01T00:00:00Z',true,now())`);
    const slack = new FakeSender('slack');
    const email = new FakeSender('ses');
    // the database clock is the real one: stand in for it with a store whose dbNow is fixed to a business day after 10:00 KST
    const fixed = Object.assign(Object.create(store) as PgMonitorStore, { dbNow: async () => new Date('2026-12-03T05:00:00Z') });
    const out = await runDigest({ store: fixed, senders: { SLACK: slack, EMAIL: email }, log: () => undefined });
    expect(out).toMatchObject({ businessDay: '2026-12-03', sent: 2, failed: 0 });
    expect(slack.sent[0]).toMatchObject({ to: 'C0MSP', idempotencyKey: 'digest:2026-12-03:SLACK:ch-msp' });
    expect(email.sent.map((m) => m.to)).toEqual(['c1@msp.example']);
    expect(await runDigest({ store: fixed, senders: { SLACK: slack, EMAIL: email }, log: () => undefined })).toMatchObject({ sent: 0 });
    const { rows } = await q(`SELECT "kind", "status" FROM "DigestDelivery" ORDER BY "kind"`);
    expect(rows).toEqual([{ kind: 'SLACK', status: 'SENT' }, { kind: 'EMAIL', status: 'SENT' }]); // enum order
  });
});
