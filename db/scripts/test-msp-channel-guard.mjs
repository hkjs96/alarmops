// #39 follow-up: CHECK NotificationChannel_msp_enabled_verified_chk (migration 0011), against a real Postgres (CI db job, `npm run test:db`).
// Builds its own throw-away database (name msp_guard_<pid>) on the server of DATABASE_URL, applies the migrations itself, drops it at the end.
//  - before 0011: a database that holds an enabled, never verified MSP row migrates, and the row ends up disabled (nothing deleted);
//  - after 0011: the CHECK refuses enabling an unverified MSP row (INSERT and UPDATE), allows a verified one, allows a disabled unverified one,
//    and does not apply to customer rows.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
if (!['localhost', '127.0.0.1', '::1'].includes(host) && host !== process.env.ROLES_TEST_ALLOW_HOST) {
  throw new Error(`test-msp-channel-guard refuses to run against host "${host}": only localhost / 127.0.0.1 (it creates and drops a database)`);
}

const migDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../prisma/migrations');
const names = fs.readdirSync(migDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const GUARD = '0011_msp_channel_guard';
assert.ok(names.includes(GUARD), `${GUARD} is missing`);
const sqlOf = (n) => fs.readFileSync(path.join(migDir, n, 'migration.sql'), 'utf8');

const dbName = `msp_guard_${process.pid}`;
const dbUrl = (() => { const u = new URL(url); u.pathname = `/${dbName}`; return u.toString(); })();
let admin, c;

before(async () => {
  admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${dbName}"`);
  c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  for (const r of ['anon', 'authenticated']) { // the migrations revoke from them (CI and Supabase have them)
    const { rowCount } = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [r]);
    if (!rowCount) await admin.query(`CREATE ROLE ${r} NOLOGIN`);
  }
  for (const n of names.filter((m) => m < GUARD)) await c.query(sqlOf(n));
});
after(async () => {
  await c?.end().catch(() => {});
  if (admin) { await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`).catch(() => {}); await admin.end(); }
});

const msp = (id, ch, enabled, verified) => c.query(
  `INSERT INTO "NotificationChannel"("id", "customerId", "kind", "slackChannelId", "enabled", "verifiedAt") VALUES ($1, NULL, 'SLACK_BOT', $2, $3, ${verified ? 'now()' : 'NULL'})`, [id, ch, enabled]);
const state = async (id) => (await c.query(`SELECT "enabled", "verifiedAt" IS NOT NULL AS "verified" FROM "NotificationChannel" WHERE "id" = $1`, [id])).rows[0];

test('0011 on a database with violating MSP rows: succeeds and switches them off, touching nothing else', async () => {
  await c.query(`INSERT INTO "Customer"("id", "name", "slug", "updatedAt") VALUES ('cus_a', 'A', 'a', now())`);
  await msp('bad', 'C0BAD000001', true, false); // enabled, never verified: violates the new CHECK
  await msp('ok_on', 'C0OKON00001', true, true);
  await msp('off', 'C0OFF000001', false, false);
  await c.query(`INSERT INTO "NotificationChannel"("id", "customerId", "scopeType", "scopeId", "kind", "slackChannelId", "enabled") VALUES ('cust', 'cus_a', 'CUSTOMER', 'cus_a', 'SLACK_BOT', 'C0CUST00001', true)`);
  await c.query(sqlOf(GUARD));
  assert.deepEqual(await state('bad'), { enabled: false, verified: false });
  assert.deepEqual(await state('ok_on'), { enabled: true, verified: true });
  assert.deepEqual(await state('off'), { enabled: false, verified: false });
  assert.deepEqual(await state('cust'), { enabled: true, verified: false }, 'customer rows are not touched');
});

test('after 0011: enabling an unverified MSP row is refused, verified or disabled ones are allowed', async () => {
  await assert.rejects(msp('n1', 'C0NEW000001', true, false), /NotificationChannel_msp_enabled_verified_chk/);
  await assert.rejects(c.query(`UPDATE "NotificationChannel" SET "enabled" = true WHERE "id" = 'off'`), /NotificationChannel_msp_enabled_verified_chk/);
  await assert.rejects(c.query(`UPDATE "NotificationChannel" SET "verifiedAt" = NULL WHERE "id" = 'ok_on'`), /NotificationChannel_msp_enabled_verified_chk/);
  await msp('n2', 'C0NEW000002', true, true);
  await msp('n3', 'C0NEW000003', false, false);
  await c.query(`UPDATE "NotificationChannel" SET "verifiedAt" = now() WHERE "id" = 'off'`);
  await c.query(`UPDATE "NotificationChannel" SET "enabled" = true WHERE "id" = 'off'`);
  await c.query(`UPDATE "NotificationChannel" SET "enabled" = false, "verifiedAt" = NULL WHERE "id" = 'ok_on'`);
});

test('after 0011: customer rows are free (enabled without verifiedAt)', async () => {
  await c.query(`INSERT INTO "NotificationChannel"("id", "customerId", "scopeType", "scopeId", "kind", "slackChannelId", "enabled") VALUES ('cust2', 'cus_a', 'CUSTOMER', 'cus_a', 'SLACK_BOT', 'C0CUST00002', true)`);
  await c.query(`UPDATE "NotificationChannel" SET "verifiedAt" = NULL, "enabled" = true WHERE "id" = 'cust'`);
  assert.deepEqual(await state('cust2'), { enabled: true, verified: false });
});
