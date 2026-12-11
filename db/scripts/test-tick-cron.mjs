// Behaviour test of db/sql/tick-cron.sql (registers the 1-minute tick job, docs/API-CONTRACT.md section 5) with the real psql
// client against a real Postgres (CI db job, `npm run test:db`). DATABASE_URL must be a superuser connection with password login.
//
// pg_cron, pg_net and Supabase Vault do not exist in the CI Postgres, so the test builds a throw-away database with STUB
// schemas (cron, net, vault) and runs the file as a NON-superuser role (psql -v console_host=... -v skip_extensions=1),
// the way a person runs it in the Supabase SQL editor. Expected values come from the contract, not from the file's output:
//  - the registered command is the text between the $$ ... $$ of the section 5 SQL block, with only <console-host> replaced
//  - exactly one alarmops-tick row of the running user, schedule '* * * * *', also after 3 runs and after duplicates
//  - a job owned by another user is never touched: the run fails with "owned by user", cron.job is unchanged
//  - a bad console_host / missing Vault secret fails and changes nothing; no run ever prints the secret
//  - the Vault stub has BOTH vault.secrets (name column, tick_secret row) and vault.decrypted_secrets, and the runner may
//    SELECT from both. Each Vault failure (object missing, no privilege, no tick_secret row) gives its own message and
//    none of the other four; cron.job stays as it was
//  - skip_extensions is a switch for '1' only: '0' or 'abc' fails (no pg_cron here) and changes nothing
//  - without skip_extensions on a Postgres without pg_cron the run fails and rolls back everything (one transaction)
// The disposable database and the test roles are removed at the end, also when a test fails.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');

// This test creates and drops a database and roles. Never against anything but a throw-away server.
const adminUrl = new URL(url);
const host = adminUrl.hostname.replace(/^\[|\]$/g, '');
if (!['localhost', '127.0.0.1', '::1'].includes(host) && host !== process.env.ROLES_TEST_ALLOW_HOST) {
  throw new Error(`test-tick-cron refuses to run against host "${host}": only localhost / 127.0.0.1 / ::1 (set ROLES_TEST_ALLOW_HOST to the name of a CI service host)`);
}

const SQL_FILE = new URL('../sql/tick-cron.sql', import.meta.url);
const CONTRACT = new URL('../../docs/API-CONTRACT.md', import.meta.url);
const JOB = 'alarmops-tick';
const TEST_HOST = 'alarmops-test.example.app';
const RUN_ID = `${process.pid}_${randomBytes(3).toString('hex')}`;
const DB = `tickcron_${RUN_ID}`;
const ROLE = `tickcron_runner_${RUN_ID}`;
const ROLE_PASSWORD = randomBytes(18).toString('hex');
const SECRET = `tsec_${randomBytes(24).toString('hex')}`; // stub tick_secret; must never show up in psql output
const OTHER = 'someone_else';

// psql is required: a missing client is a failure, never a skip.
const probe = spawnSync('psql', ['--version'], { encoding: 'utf8' });
if (probe.error || probe.status !== 0) {
  throw new Error(`psql is required for test-tick-cron and was not found: ${probe.error ? probe.error.message : probe.stderr}`);
}

// The expected command, taken from the contract: the body inside $$ ... $$ of the cron.schedule block in section 5.
function contractBody() {
  const md = fs.readFileSync(CONTRACT, 'utf8');
  const sec = md.split(/^## 5\. /m)[1];
  assert.ok(sec, 'docs/API-CONTRACT.md has no section 5');
  const block = sec.split(/^## 6\. /m)[0].match(/```sql\n([\s\S]*?)```/);
  assert.ok(block, 'section 5 has no sql block');
  const inner = block[1].match(/cron\.schedule\([^$]*\$\$([\s\S]*?)\$\$/);
  assert.ok(inner, 'section 5 sql block has no cron.schedule(... $$ body $$)');
  assert.ok(inner[1].includes('<console-host>'), 'contract body has no <console-host>');
  return inner[1];
}
const expectedCommand = (h) => contractBody().replaceAll('<console-host>', h);

const admin = new pg.Client({ connectionString: url });
let db; // superuser connection to the disposable database

function dbEnv() {
  return {
    ...process.env,
    PGHOST: host,
    PGPORT: adminUrl.port || '5432',
    PGUSER: ROLE,
    PGPASSWORD: ROLE_PASSWORD,
    PGDATABASE: DB,
    PGSSLMODE: process.env.PGSSLMODE ?? 'prefer',
  };
}

// Runs the file with psql as the non-superuser role. vars: { name: value } (omit a key to not pass it).
function runFile(vars) {
  const args = ['-X', '-q', '-v', 'ON_ERROR_STOP=1'];
  for (const [k, v] of Object.entries(vars)) args.push('-v', `${k}=${v}`);
  args.push('-f', SQL_FILE.pathname);
  const r = spawnSync('psql', args, { env: dbEnv(), encoding: 'utf8' });
  if (r.error) throw r.error;
  const out = `${r.stdout}${r.stderr}`;
  assert.ok(!out.includes(SECRET), 'psql output contains the tick_secret value');
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const ok = (extra = {}) => ({ console_host: TEST_HOST, skip_extensions: '1', ...extra });

const jobs = async () => (await db.query('SELECT * FROM cron.job ORDER BY jobid')).rows;
const extensions = async () => (await db.query('SELECT extname FROM pg_extension ORDER BY 1')).rows.map((r) => r.extname);
const ticks = async () => (await jobs()).filter((j) => j.jobname === JOB);

async function reset({ secret = true } = {}) {
  await db.query('TRUNCATE cron.job RESTART IDENTITY');
  await db.query('DELETE FROM vault.secrets');
  if (secret) await db.query(`INSERT INTO vault.secrets (name, secret) VALUES ('tick_secret', $1)`, [SECRET]);
}
const insertJob = (username, command = 'select 1', schedule = '* * * * *') =>
  db.query(`INSERT INTO cron.job (jobname, schedule, command, username) VALUES ($1, $2, $3, $4)`, [JOB, schedule, command, username]);

// Stub of pg_cron: schedule(jobname, schedule, command) upserts the caller's own named job; unschedule refuses a job owned
// by someone else unless the caller is a superuser (pg_cron behaviour). Plus empty net / vault stand-ins.
const STUB = `
CREATE SCHEMA cron; CREATE SCHEMA net; CREATE SCHEMA vault;
CREATE TABLE cron.job (
  jobid bigserial PRIMARY KEY, schedule text NOT NULL, command text NOT NULL, nodename text NOT NULL DEFAULT 'localhost',
  nodeport int NOT NULL DEFAULT 5432, database text NOT NULL DEFAULT current_database(), username text NOT NULL DEFAULT current_user,
  active boolean NOT NULL DEFAULT true, jobname text);
CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE id bigint;
BEGIN
  SELECT jobid INTO id FROM cron.job WHERE jobname = job_name AND username = current_user ORDER BY jobid LIMIT 1;
  IF id IS NULL THEN
    INSERT INTO cron.job (jobname, schedule, command, username) VALUES (job_name, schedule, command, current_user) RETURNING jobid INTO id;
  ELSE
    UPDATE cron.job SET schedule = $2, command = $3 WHERE jobid = id;
  END IF;
  RETURN id;
END $f$;
CREATE FUNCTION cron.unschedule(job_id bigint) RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE owner_name text;
BEGIN
  SELECT username INTO owner_name FROM cron.job WHERE jobid = job_id;
  IF owner_name IS NULL THEN RAISE EXCEPTION 'could not find valid entry for jobid %', job_id; END IF;
  IF owner_name <> current_user AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'permission denied: cannot unschedule job % owned by user %', job_id, owner_name;
  END IF;
  DELETE FROM cron.job WHERE jobid = job_id;
  RETURN true;
END $f$;
CREATE FUNCTION cron.unschedule(job_name text) RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE r record;
BEGIN
  SELECT jobid, username INTO r FROM cron.job WHERE jobname = job_name ORDER BY (username = current_user) DESC, jobid LIMIT 1;
  IF r.jobid IS NULL THEN RAISE EXCEPTION 'could not find valid entry for job ''%''', job_name; END IF;
  RETURN cron.unschedule(r.jobid);
END $f$;
CREATE FUNCTION net.http_post(url text, headers jsonb DEFAULT '{}', body jsonb DEFAULT '{}', timeout_milliseconds int DEFAULT 1000)
  RETURNS bigint LANGUAGE sql AS 'SELECT 1::bigint';
CREATE TABLE vault.secrets (id bigserial PRIMARY KEY, name text UNIQUE, secret text);
CREATE VIEW vault.decrypted_secrets AS SELECT id, name, secret AS decrypted_secret FROM vault.secrets;
`;

before(async () => {
  await admin.connect();
  await admin.query(`CREATE ROLE "${ROLE}" LOGIN PASSWORD '${ROLE_PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
  await admin.query(`CREATE DATABASE "${DB}" TEMPLATE template0 OWNER "${ROLE}"`);
  const u = new URL(url);
  u.pathname = `/${DB}`;
  db = new pg.Client({ connectionString: u.toString() });
  await db.connect();
  await db.query(STUB);
  await db.query(`GRANT USAGE ON SCHEMA cron, net, vault TO "${ROLE}"`);
  await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON cron.job TO "${ROLE}"`);
  await db.query(`GRANT USAGE ON SEQUENCE cron.job_jobid_seq TO "${ROLE}"`);
  await db.query(`GRANT SELECT ON vault.secrets, vault.decrypted_secrets TO "${ROLE}"`);
  await db.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA cron, net TO "${ROLE}"`);
});

after(async () => {
  await db?.end().catch(() => {});
  await admin.query(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`).catch((e) => console.error('cleanup database:', e.message));
  await admin.query(`DROP ROLE IF EXISTS "${ROLE}"`).catch((e) => console.error('cleanup role:', e.message));
  await admin.end().catch(() => {});
});

describe('stub pg_cron', () => {
  test('the test role is not a superuser', async () => {
    const { rows } = await admin.query('SELECT rolsuper FROM pg_roles WHERE rolname = $1', [ROLE]);
    assert.equal(rows[0].rolsuper, false);
  });

  test('cron.unschedule by a non-superuser on another owner\'s job raises, by a superuser works', async () => {
    await reset();
    await insertJob(OTHER);
    const [{ jobid }] = await jobs();
    const asRole = new pg.Client({ connectionString: (() => { const u = new URL(url); u.username = ROLE; u.password = ROLE_PASSWORD; u.pathname = `/${DB}`; return u.toString(); })() });
    await asRole.connect();
    try {
      await assert.rejects(asRole.query('SELECT cron.unschedule($1::text)', [JOB]), /owned by user|permission/);
      await assert.rejects(asRole.query('SELECT cron.unschedule($1::bigint)', [jobid]), /owned by user|permission/);
      assert.equal((await jobs()).length, 1);
      await db.query('SELECT cron.unschedule($1::bigint)', [jobid]);
      assert.equal((await jobs()).length, 0);
    } finally {
      await asRole.end();
    }
  });
});

describe('db/sql/tick-cron.sql', () => {
  test('one run as a non-superuser: one own row, schedule every minute, command = contract body', async () => {
    await reset();
    const r = runFile(ok());
    assert.equal(r.status, 0, r.stderr);
    const rows = await ticks();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].username, ROLE);
    assert.equal(rows[0].schedule, '* * * * *');
    assert.equal(rows[0].command, expectedCommand(TEST_HOST));
  });

  test('three runs in a row still leave exactly one row, same schedule and command', async () => {
    await reset();
    for (let i = 0; i < 3; i++) {
      const r = runFile(ok());
      assert.equal(r.status, 0, `run ${i + 1}: ${r.stderr}`);
    }
    const rows = await ticks();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].username, ROLE);
    assert.equal(rows[0].schedule, '* * * * *');
    assert.equal(rows[0].command, expectedCommand(TEST_HOST));
  });

  test('a second run with another host replaces the command in place (still one row)', async () => {
    await reset();
    assert.equal(runFile(ok()).status, 0);
    const r = runFile(ok({ console_host: 'second.example.app' }));
    assert.equal(r.status, 0, r.stderr);
    const rows = await ticks();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].command, expectedCommand('second.example.app'));
  });

  test('two alarmops-tick rows of the same user already present: one row is left', async () => {
    await reset();
    await insertJob(ROLE, 'select 1');
    await insertJob(ROLE, 'select 2');
    assert.equal((await ticks()).length, 2);
    const r = runFile(ok());
    assert.equal(r.status, 0, r.stderr);
    const rows = await ticks();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].username, ROLE);
    assert.equal(rows[0].schedule, '* * * * *');
    assert.equal(rows[0].command, expectedCommand(TEST_HOST));
  });

  test('an alarmops-tick owned by another user: fails with "owned by user", cron.job unchanged', async () => {
    await reset();
    await insertJob(OTHER, 'select 1', '*/5 * * * *');
    const before = await jobs();
    const r = runFile(ok());
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /owned by user/);
    assert.deepEqual(await jobs(), before);
  });

  test('another user\'s job next to the own one: fails, nothing changes', async () => {
    await reset();
    await insertJob(ROLE, 'select 1');
    await insertJob(OTHER, 'select 2');
    const before = await jobs();
    const r = runFile(ok());
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /owned by user/);
    assert.deepEqual(await jobs(), before);
  });

  const BAD_HOSTS = [
    ['not given', undefined],
    ['empty', ''],
    ['placeholder', '<console-host>'],
    ['with scheme', 'https://x.vercel.app'],
    ['trailing slash', 'x.vercel.app/'],
    ['with space', 'a b'],
    ['with quote', "x'y.app"],
  ];
  for (const [label, value] of BAD_HOSTS) {
    test(`console_host ${label}: fails with "not a bare host", existing job untouched`, async () => {
      await reset();
      await insertJob(ROLE, 'select 1', '*/5 * * * *');
      const before = await jobs();
      const vars = { skip_extensions: '1' };
      if (value !== undefined) vars.console_host = value;
      const r = runFile(vars);
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /not a bare host/);
      assert.deepEqual(await jobs(), before); // same jobid, command, schedule
    });
  }

  test('no tick_secret in Vault: fails mentioning tick_secret, cron.job unchanged', async () => {
    await reset({ secret: false });
    await insertJob(ROLE, 'select 1', '*/5 * * * *');
    const before = await jobs();
    const r = runFile(ok());
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /tick_secret/);
    assert.deepEqual(await jobs(), before);
  });

  // ---- Vault checks: five distinct messages, each alone ----
  const VAULT_MSG = {
    secretsMissing: 'tick-cron: vault.secrets does not exist',
    secretsDenied: 'tick-cron: permission denied on vault.secrets',
    noRow: 'Vault secret "tick_secret" not found',
    decryptedMissing: 'tick-cron: vault.decrypted_secrets does not exist',
    decryptedDenied: 'tick-cron: permission denied on vault.decrypted_secrets',
  };
  // Puts the Vault stub back to its full state (also after a failed test).
  async function restoreVault() {
    await db.query(`DO $$ BEGIN
      IF to_regnamespace('vault') IS NULL AND to_regnamespace('vault_x') IS NOT NULL THEN ALTER SCHEMA vault_x RENAME TO vault; END IF;
      IF to_regclass('vault.secrets') IS NULL AND to_regclass('vault.secrets_x') IS NOT NULL THEN ALTER TABLE vault.secrets_x RENAME TO secrets; END IF;
      IF to_regclass('vault.decrypted_secrets') IS NULL AND to_regclass('vault.decrypted_secrets_x') IS NOT NULL THEN ALTER VIEW vault.decrypted_secrets_x RENAME TO decrypted_secrets; END IF;
    END $$`);
    await db.query(`GRANT USAGE ON SCHEMA vault TO "${ROLE}"`);
    await db.query(`GRANT SELECT ON vault.secrets, vault.decrypted_secrets TO "${ROLE}"`);
  }
  // Runs the file with the Vault broken by breakIt; expects a failure with exactly one of the five messages and no change to cron.job.
  async function vaultCase(expectedKey, breakIt, { secret = true } = {}) {
    await restoreVault();
    await reset({ secret });
    await insertJob(ROLE, 'select 1', '*/5 * * * *');
    const before = await jobs();
    try {
      await breakIt();
      const r = runFile(ok());
      assert.notEqual(r.status, 0, 'the run must fail');
      for (const [key, phrase] of Object.entries(VAULT_MSG)) {
        if (key === expectedKey) assert.ok(r.stderr.includes(phrase), `stderr lacks "${phrase}": ${r.stderr}`);
        else assert.ok(!r.stderr.includes(phrase), `stderr has "${phrase}" but only "${VAULT_MSG[expectedKey]}" is expected: ${r.stderr}`);
      }
      assert.deepEqual(await jobs(), before);
    } finally {
      await restoreVault();
    }
  }

  test('stub has vault.secrets (name column, tick_secret row) and vault.decrypted_secrets, both SELECTable by the runner; a normal run exits 0 with the contract command', async () => {
    await restoreVault();
    await reset();
    const { rows } = await db.query(
      `SELECT has_table_privilege($1, 'vault.secrets', 'SELECT') AS a, has_table_privilege($1, 'vault.decrypted_secrets', 'SELECT') AS b,
              (SELECT count(*)::int FROM vault.secrets WHERE name = 'tick_secret') AS n`, [ROLE]);
    assert.deepEqual(rows[0], { a: true, b: true, n: 1 });
    const r = runFile(ok());
    assert.equal(r.status, 0, r.stderr);
    const t = await ticks();
    assert.equal(t.length, 1);
    assert.equal(t[0].command, expectedCommand(TEST_HOST));
  });

  test('vault.secrets renamed: fails with "vault.secrets does not exist" only, cron.job unchanged', async () => {
    await vaultCase('secretsMissing', () => db.query('ALTER TABLE vault.secrets RENAME TO secrets_x'));
  });

  test('no vault schema: fails with "vault.secrets does not exist" only, cron.job unchanged', async () => {
    await vaultCase('secretsMissing', () => db.query('ALTER SCHEMA vault RENAME TO vault_x'));
  });

  test('SELECT on vault.secrets revoked: fails with "permission denied on vault.secrets" only, cron.job unchanged', async () => {
    await vaultCase('secretsDenied', () => db.query(`REVOKE SELECT ON vault.secrets FROM "${ROLE}"`));
  });

  test('USAGE on schema vault revoked: fails with "permission denied on vault.secrets" only, cron.job unchanged', async () => {
    await vaultCase('secretsDenied', () => db.query(`REVOKE USAGE ON SCHEMA vault FROM "${ROLE}"`));
  });

  test('vault.secrets readable but no tick_secret row: fails with "Vault secret \"tick_secret\" not found" only, cron.job unchanged', async () => {
    await vaultCase('noRow', async () => {}, { secret: false });
  });

  test('tick_secret row present, vault.decrypted_secrets renamed: fails with "vault.decrypted_secrets does not exist" only, cron.job unchanged', async () => {
    await vaultCase('decryptedMissing', () => db.query('ALTER VIEW vault.decrypted_secrets RENAME TO decrypted_secrets_x'));
  });

  test('tick_secret row present, SELECT on vault.decrypted_secrets revoked: fails with "permission denied on vault.decrypted_secrets" only, cron.job unchanged', async () => {
    await vaultCase('decryptedDenied', () => db.query(`REVOKE SELECT ON vault.decrypted_secrets FROM "${ROLE}"`));
  });

  for (const value of ['0', 'abc']) {
    test(`skip_extensions=${value} on a Postgres without pg_cron: fails, cron.job and pg_extension unchanged`, async () => {
      await restoreVault();
      await reset();
      await insertJob(ROLE, 'select 1', '*/5 * * * *');
      const jobsBefore = await jobs();
      const extBefore = await extensions();
      const r = runFile({ console_host: TEST_HOST, skip_extensions: value });
      assert.notEqual(r.status, 0);
      assert.deepEqual(await jobs(), jobsBefore);
      assert.deepEqual(await extensions(), extBefore);
    });
  }

  test('skip_extensions=1 still succeeds', async () => {
    await restoreVault();
    await reset();
    const r = runFile({ console_host: TEST_HOST, skip_extensions: '1' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal((await ticks()).length, 1);
  });

  test('without skip_extensions on a Postgres without pg_cron: fails and rolls back cron.job and pg_extension', async () => {
    const { rows } = await db.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron'`);
    assert.equal(rows.length, 0, 'this test needs a Postgres without the pg_cron extension (the CI service container)');
    await reset();
    await insertJob(ROLE, 'select 1', '*/5 * * * *');
    const jobsBefore = await jobs();
    const extBefore = await extensions();
    const r = runFile({ console_host: TEST_HOST });
    assert.notEqual(r.status, 0);
    assert.deepEqual(await jobs(), jobsBefore);
    assert.deepEqual(await extensions(), extBefore);
  });
});
