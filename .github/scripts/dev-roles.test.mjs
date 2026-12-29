// node --test .github/scripts/dev-roles.test.mjs   (needs no node_modules and no database)
//
// Contract of .github/scripts/dev-roles.mjs (#346) that these tests fix. It is the step of dev-db.yml that runs
// db/sql/roles.sql on the dev database after `prisma migrate deploy` and then asks the database whether the privileges of
// the three login roles are the ones db/scripts/roles-expected.mjs lists. Expected values come from the issue criteria and
// from the rules of D-56 / D-68 (which privilege is held per column), never from the script's own output.
//   args        none                -> apply roles.sql (psql -X -v ON_ERROR_STOP=1 -1 -f <repo>/db/sql/roles.sql), then check
//               --check-only        -> check only (psql -c, no -f)
//               anything else       -> exit 2, psql is not run
//   env in      DIRECT_URL (secret), GITHUB_STEP_SUMMARY (path of the summary file)
//   psql        run with PGUSER/PGPASSWORD (decoded), PGHOST, PGPORT, PGDATABASE; never the URL on the command line or in env
//   check out   one line per check:  role|target|privilege|t-or-f   (psql -At); a check that is not in the output is "missing"
//   summary     '### dev roles', a 5 column table with the header  | role | target | privilege | expected | actual |
//   exit        0 = all equal, 1 = anything else (differences, configuration error, psql failure), 2 = bad argument
//   stdout      every ::add-mask:: line first, then nothing that holds the DB host, user, password or DIRECT_URL
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, symlinkSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = join(root, '.github/scripts/dev-roles.mjs');
const read = (p) => readFileSync(join(root, p), 'utf8');

// made-up values: nothing here is a real host or password
const DB_HOST = 'aws-0-fixture.pooler.invalid';
const USER_ENC = 'postgres.ref%40x';
const USER_DEC = 'postgres.ref@x';
const PASS_ENC = 'p%40ss%23w';
const PASS_DEC = 'p@ss#w';
const URL_FULL = `postgresql://${USER_ENC}:${PASS_ENC}@${DB_HOST}:5432/postgres`;
const PSQL_STDERR = `psql: error: connection to server at "${DB_HOST}" (10.0.0.9), port 5432 failed: FATAL: password authentication failed for user "${USER_DEC}"`;
const SECRETS = [DB_HOST, USER_ENC, USER_DEC, PASS_ENC, PASS_DEC, URL_FULL];

// ---- the rows the script has to check, loaded from whichever module exports buildChecks ----
async function loadBuildChecks() {
  for (const p of ['.github/scripts/dev-roles.mjs', 'db/scripts/roles-expected.mjs']) {
    if (!existsSync(join(root, p))) continue;
    const m = await import(pathToFileURL(join(root, p)).href);
    if (typeof m.buildChecks === 'function') return m.buildChecks;
  }
  throw new Error('buildChecks is exported by neither .github/scripts/dev-roles.mjs nor db/scripts/roles-expected.mjs');
}
const flag = (v) => (v === true || v === 't' ? 't' : v === false || v === 'f' ? 'f' : String(v));
const key = (c) => `${c.role}|${c.target}|${c.privilege}`;
const line = (c, actual) => `${key(c)}|${actual ?? flag(c.expected)}`;
const checks = await loadBuildChecks().then((f) => f());
const allEqual = () => checks.map((c) => line(c)).join('\n') + '\n';
const row = (role, target, privilege) => {
  const c = checks.find((x) => x.role === role && x.target === target && x.privilege === privilege);
  assert.ok(c, `buildChecks has no row ${role}|${target}|${privilege}`);
  return c;
};

// A fake psql: records its arguments and its whole environment per call. A call with -f is the apply call, a call with -c
// the check call. FAKE_APPLY_EXIT / FAKE_APPLY_STDERR and FAKE_CHECK_EXIT / FAKE_CHECK_STDOUT / FAKE_CHECK_STDERR steer it;
// run() writes them to a file next to the fake, so the script under test may hand psql a minimal environment.
function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'dev-roles-'));
  const bin = join(dir, 'bin');
  const emptyBin = join(dir, 'empty');
  mkdirSync(bin);
  mkdirSync(emptyBin);
  const record = join(dir, 'psql-calls.json');
  const fake = join(bin, 'psql');
  writeFileSync(
    fake,
    `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, 'fake.json'))}, 'utf8'));
const calls = fs.existsSync(${JSON.stringify(record)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(record)}, 'utf8')) : [];
calls.push({ args, env: { ...process.env }, homeEntries: fs.readdirSync(process.env.HOME) });
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify(calls));
const apply = args.includes('-f');
if (apply) {
  if (cfg.APPLY_STDERR) process.stderr.write(cfg.APPLY_STDERR + '\\n');
  process.exit(Number(cfg.APPLY_EXIT || 0));
}
if (cfg.CHECK_STDOUT !== undefined) process.stdout.write(cfg.CHECK_STDOUT);
if (cfg.CHECK_STDERR) process.stderr.write(cfg.CHECK_STDERR + '\\n');
process.exit(Number(cfg.CHECK_EXIT || 0));
`,
  );
  chmodSync(fake, 0o755);
  return { dir, bin, emptyBin, record, summary: join(dir, 'summary.md') };
}

// The fake psql is handed over as an argument of main() by a wrapper module (no environment variable can change the psql path of the
// entry point, #370). With inject: false the real entry point runs, as in the workflow. PATH holds the fake too, so a script that
// looks on PATH is caught by the tests of "PATH is ignored".
const wrapperFor = (sb, psqlPath, args) => {
  const w = join(sb.dir, 'wrapper.mjs');
  writeFileSync(w, `import { main } from ${JSON.stringify(pathToFileURL(script).href)};\nprocess.exit(main(${JSON.stringify(args)}, { psql: ${JSON.stringify(psqlPath)} }));\n`);
  return w;
};
function run(envIn, { args = [], withPsql = true, inject = true, psqlPath, sb: sbIn } = {}) {
  const sb = sbIn ?? makeSandbox();
  writeFileSync(sb.summary, '');
  const env = {};
  const cfg = {};
  for (const [k, v] of Object.entries(envIn)) {
    if (k.startsWith('FAKE_')) cfg[k.slice('FAKE_'.length)] = v;
    else env[k] = v;
  }
  writeFileSync(join(sb.dir, 'fake.json'), JSON.stringify(cfg));
  const entry = inject ? wrapperFor(sb, psqlPath ?? join(withPsql ? sb.bin : sb.emptyBin, 'psql'), args) : script;
  const r = spawnSync(process.execPath, inject ? [entry] : [entry, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: sb.bin, GITHUB_STEP_SUMMARY: sb.summary, ...env },
  });
  const calls = existsSync(sb.record) ? JSON.parse(readFileSync(sb.record, 'utf8')) : [];
  const lines = r.stdout.split('\n').filter(Boolean);
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    lines,
    masks: lines.filter((l) => l.startsWith('::add-mask::')).map((l) => l.slice('::add-mask::'.length)),
    rest: lines.filter((l) => !l.startsWith('::add-mask::')),
    summary: readFileSync(sb.summary, 'utf8'),
    calls,
    applyCalls: calls.filter((c) => c.args.includes('-f')),
    checkCalls: calls.filter((c) => c.args.includes('-c')),
  };
}
const good = (extra = {}) => ({ DIRECT_URL: URL_FULL, FAKE_CHECK_STDOUT: allEqual(), ...extra });
const withRow = (c, actual) => checks.map((x) => (x === c ? line(x, actual) : line(x))).join('\n') + '\n';
const withoutRow = (c) => checks.filter((x) => x !== c).map((x) => line(x)).join('\n') + '\n';
const noLeak = (text, label) => { for (const s of SECRETS) assert.ok(!text.includes(s), `${label}: contains ${s}`); };

const LOCAL_URL = (host, q = '') => `postgresql://${USER_ENC}:${PASS_ENC}@${host}:5432/postgres${q}`;
const HEADER = '| role | target | privilege | expected | actual |';
const STEPS_ROW = 'alarmops_monitor | CustomerOffboarding.steps | SELECT | t | f';

// ------------------------------------------------------------------------------------------------ apply
test('no argument: psql gets exactly one apply call: -X, -v ON_ERROR_STOP=1, -1, -f <repo>/db/sql/roles.sql', () => {
  const r = run(good());
  assert.equal(r.status, 0, r.stderr + r.stdout + r.summary);
  assert.equal(r.applyCalls.length, 1);
  const a = r.applyCalls[0].args;
  assert.ok(a.includes('-X'), a.join(' '));
  assert.ok(a.includes('-1'), a.join(' '));
  const v = a.indexOf('-v');
  assert.ok(v >= 0 && a[v + 1] === 'ON_ERROR_STOP=1', a.join(' '));
  const f = a[a.indexOf('-f') + 1];
  assert.equal(resolve(f), join(root, 'db/sql/roles.sql'));
  // apply comes before check
  assert.ok(r.calls[0].args.includes('-f'));
  assert.equal(r.checkCalls.length, 1);
});

test('no argument: neither the arguments nor the environment of psql hold DIRECT_URL, DATABASE_URL or a connection string; PGUSER and PGPASSWORD are decoded', () => {
  const r = run(good({ DATABASE_URL: 'postgresql://pooled:pw@pooled.invalid:6543/postgres' }));
  assert.equal(r.status, 0, r.stderr + r.summary);
  assert.ok(r.calls.length >= 1);
  for (const c of r.calls) {
    assert.equal(c.env.PGUSER, USER_DEC);
    assert.equal(c.env.PGPASSWORD, PASS_DEC);
    assert.equal(c.env.PGHOST, DB_HOST);
    assert.equal(c.env.PGPORT, '5432');
    assert.equal(c.env.PGDATABASE, 'postgres');
    for (const n of ['DIRECT_URL', 'DATABASE_URL']) assert.ok(!(n in c.env), `${n} reached psql`);
    for (const [n, val] of Object.entries(c.env)) assert.ok(!/postgres(ql)?:\/\//i.test(val), `env ${n} holds a connection string`);
    for (const x of c.args) {
      assert.ok(!/postgres(ql)?:\/\//i.test(x), `arg holds a connection string: ${x}`);
      for (const s of [PASS_ENC, PASS_DEC, URL_FULL, DB_HOST]) assert.ok(!x.includes(s), `${s} in arg ${x}`);
    }
  }
});

test('--check-only: one -c call and no -f call (roles.sql is not run)', () => {
  const r = run(good(), { args: ['--check-only'] });
  assert.equal(r.status, 0, r.stderr + r.summary);
  assert.equal(r.calls.length, 1);
  assert.equal(r.applyCalls.length, 0);
  assert.equal(r.checkCalls.length, 1);
});

test('an unknown argument: exit 2 and psql is not run', () => {
  for (const args of [['--nope'], ['--check-only', 'x'], ['check-only'], ['-f', 'other.sql']]) {
    const r = run(good(), { args });
    assert.equal(r.status, 2, `${args}: ${r.stderr}${r.summary}`);
    assert.equal(r.calls.length, 0, `psql ran for ${args}`);
  }
});

test('apply psql exits 3 and prints the DB host and user: check is not run, exit 1, summary says "roles.sql was not applied", nothing leaks', () => {
  const r = run(good({ FAKE_APPLY_EXIT: '3', FAKE_APPLY_STDERR: PSQL_STDERR }));
  assert.equal(r.status, 1);
  assert.equal(r.applyCalls.length, 1);
  assert.equal(r.checkCalls.length, 0, 'check ran after a failed apply');
  assert.ok(r.summary.includes('roles.sql was not applied'), r.summary);
  noLeak(r.summary, 'summary');
  for (const l of r.rest) for (const s of SECRETS) assert.ok(!l.includes(s), `stdout line holds ${s}: ${l}`);
  assert.ok(!r.summary.includes('password authentication failed'), r.summary);
});

// ------------------------------------------------------------------------------------------------ check result
test('check output equal to buildChecks: exit 0, summary has "### dev roles", "0 of" and the five column header', () => {
  const r = run(good());
  assert.equal(r.status, 0, r.stderr + r.summary);
  assert.ok(r.summary.includes('### dev roles'), r.summary);
  assert.ok(r.summary.includes('0 of'), r.summary);
  assert.ok(r.summary.split('\n').some((l) => l.trim() === HEADER), r.summary);
  assert.ok(!r.summary.includes('check only'), 'a full run is not "check only"');
});

test('only alarmops_monitor|CustomerOffboarding.steps|SELECT is f: exit 1, summary has "1 of" and that row', () => {
  const c = row('alarmops_monitor', 'CustomerOffboarding.steps', 'SELECT');
  assert.equal(flag(c.expected), 't');
  const r = run(good({ FAKE_CHECK_STDOUT: withRow(c, 'f') }));
  assert.equal(r.status, 1);
  assert.ok(r.summary.includes('1 of'), r.summary);
  assert.ok(r.summary.includes(STEPS_ROW), r.summary);
  assert.ok(r.summary.split('\n').some((l) => l.trim() === HEADER), r.summary);
});

test('a check row missing from the output: actual is "missing", exit 1', () => {
  const c = row('alarmops_monitor', 'CustomerOffboarding.steps', 'SELECT');
  const r = run(good({ FAKE_CHECK_STDOUT: withoutRow(c) }));
  assert.equal(r.status, 1);
  assert.ok(r.summary.includes('alarmops_monitor | CustomerOffboarding.steps | SELECT | t | missing'), r.summary);
  assert.ok(r.summary.includes('1 of'), r.summary);
});

test('--check-only, all equal: exit 0, summary says "check only, roles.sql not run", no -f call', () => {
  const r = run(good(), { args: ['--check-only'] });
  assert.equal(r.status, 0, r.stderr + r.summary);
  assert.ok(r.summary.includes('check only, roles.sql not run'), r.summary);
  assert.equal(r.applyCalls.length, 0);
});

test('--check-only, one row f: exit 1, summary has "check only: 1 of" and that row', () => {
  const c = row('alarmops_monitor', 'CustomerOffboarding.steps', 'SELECT');
  const r = run(good({ FAKE_CHECK_STDOUT: withRow(c, 'f') }), { args: ['--check-only'] });
  assert.equal(r.status, 1);
  assert.ok(r.summary.includes('check only: 1 of'), r.summary);
  assert.ok(r.summary.includes(STEPS_ROW), r.summary);
  assert.equal(r.applyCalls.length, 0);
});

test('--check-only: a configuration error, a failed check psql and a malformed output are not reported as differences', () => {
  const cases = [
    ['no DIRECT_URL', { FAKE_CHECK_STDOUT: allEqual() }, {}],
    ['no psql', good(), { withPsql: false }],
    ['check psql exits 2', good({ FAKE_CHECK_EXIT: '2', FAKE_CHECK_STDERR: PSQL_STDERR, FAKE_CHECK_STDOUT: '' }), {}],
    ['malformed output', good({ FAKE_CHECK_STDOUT: 'this is not a check result\nneither|is|this\n' }), {}],
    ['empty output', good({ FAKE_CHECK_STDOUT: '' }), {}],
  ];
  for (const [name, env, opts] of cases) {
    const r = run(env, { args: ['--check-only'], ...opts });
    assert.equal(r.status, 1, `${name}: ${r.stderr}${r.summary}`);
    assert.ok(r.summary.trim().length > 0, `${name}: empty summary`);
    assert.ok(!r.summary.includes('privileges differ'), `${name}: reported as a difference: ${r.summary}`);
    assert.ok(!r.summary.includes('check only: 1 of'), `${name}: ${r.summary}`);
    noLeak(r.summary, name);
  }
});

test('a failed check psql or a malformed output in a full run: exit 1, no "privileges differ"', () => {
  for (const env of [good({ FAKE_CHECK_EXIT: '2', FAKE_CHECK_STDERR: PSQL_STDERR, FAKE_CHECK_STDOUT: '' }), good({ FAKE_CHECK_STDOUT: 'garbage\n' })]) {
    const r = run(env);
    assert.equal(r.status, 1, r.stderr + r.summary);
    assert.ok(!r.summary.includes('privileges differ'), r.summary);
    noLeak(r.summary, 'check failure');
  }
});

// ------------------------------------------------------------------------------------------------ configuration errors
test('DIRECT_URL missing or not a URL: psql is not run, exit 1, summary names the cause', () => {
  for (const value of [undefined, '', 'not a url', `https://${USER_ENC}:${PASS_ENC}@${DB_HOST}/postgres`, `postgresql://${DB_HOST}/postgres`]) {
    const env = { FAKE_CHECK_STDOUT: allEqual() };
    if (value !== undefined) env.DIRECT_URL = value;
    for (const args of [[], ['--check-only']]) {
      const r = run(env, { args });
      assert.equal(r.status, 1, `${value} ${args}`);
      assert.equal(r.calls.length, 0, `psql ran for ${value}`);
      assert.ok(r.summary.includes('DEV_DIRECT_URL is missing or is not a valid connection string'), `${value}: ${r.summary}`);
      noLeak(r.summary, String(value));
    }
  }
});

test('psql not on PATH: exit 1, summary says "psql was not found on the runner"', () => {
  for (const args of [[], ['--check-only']]) {
    const r = run(good(), { args, withPsql: false });
    assert.equal(r.status, 1);
    assert.ok(r.summary.includes('psql was not found on the runner'), r.summary);
    noLeak(r.summary, 'no psql');
  }
});

// ------------------------------------------------------------------------------------------------ masks and stdout
function assertMaskFirst(r, label) {
  const firstOther = r.lines.findIndex((l) => !l.startsWith('::add-mask::'));
  const lastMask = r.lines.map((l) => l.startsWith('::add-mask::')).lastIndexOf(true);
  assert.ok(r.masks.length > 0, `${label}: no ::add-mask:: line`);
  assert.ok(firstOther === -1 || lastMask < firstOther, `${label}: a line came before a ::add-mask:: line`);
  for (const v of [DB_HOST, PASS_ENC, PASS_DEC, USER_ENC, USER_DEC, URL_FULL]) assert.ok(r.masks.includes(v), `${label}: ${v} is not masked`);
  for (const l of r.rest) for (const s of SECRETS) assert.ok(!l.includes(s), `${label}: "${s}" in unmasked line: ${l}`);
  noLeak(r.summary, `${label} summary`);
}

test('stdout: ::add-mask:: lines come before every other line; neither stdout after them nor the summary holds the DB host, user, password or DIRECT_URL', () => {
  assertMaskFirst(run(good()), 'success');
  assertMaskFirst(run(good(), { args: ['--check-only'] }), 'check only');
  assertMaskFirst(run(good({ FAKE_APPLY_EXIT: '3', FAKE_APPLY_STDERR: PSQL_STDERR })), 'apply failure');
  assertMaskFirst(run(good({ FAKE_CHECK_EXIT: '2', FAKE_CHECK_STDERR: PSQL_STDERR, FAKE_CHECK_STDOUT: '' })), 'check failure');
  assertMaskFirst(run(good(), { withPsql: false }), 'no psql');
  const c = row('alarmops_monitor', 'CustomerOffboarding.steps', 'SELECT');
  assertMaskFirst(run(good({ FAKE_CHECK_STDOUT: withRow(c, 'f') })), 'difference');
});

// ------------------------------------------------------------------------------------------------ buildChecks
test('buildChecks: the keys role|target|privilege are unique and every row has a boolean-like expected value', () => {
  const keys = checks.map(key);
  assert.equal(new Set(keys).size, keys.length, 'duplicate keys');
  for (const c of checks) assert.ok(['t', 'f'].includes(flag(c.expected)), `${key(c)}: expected=${c.expected}`);
});

test('buildChecks: column-level rows of D-56 / D-68 have the expected values', () => {
  const t = (role, target, priv) => flag(row(role, target, priv).expected);
  assert.equal(t('alarmops_monitor', 'CustomerOffboarding.steps', 'SELECT'), 't');
  assert.equal(t('alarmops_monitor', 'CustomerOffboarding.(other columns)', 'SELECT'), 'f');
  assert.equal(t('alarmops_engine', 'CloudAccount.busAllowedAt', 'UPDATE'), 't');
  assert.equal(t('alarmops_engine', 'CloudAccount.(other columns)', 'UPDATE'), 'f');
  assert.equal(t('alarmops_engine', 'AuditLog.action', 'INSERT'), 't');
  assert.equal(t('alarmops_engine', 'AuditLog', 'SELECT'), 'f');
});

test('buildChecks: each of the three roles has schema public CREATE=f, (role) BYPASSRLS=t and (other tables) ANY=f', () => {
  for (const role of ['alarmops_engine', 'alarmops_ingest', 'alarmops_monitor']) {
    assert.equal(flag(row(role, 'schema public', 'CREATE').expected), 'f', role);
    assert.equal(flag(row(role, '(role)', 'BYPASSRLS').expected), 't', role);
    assert.equal(flag(row(role, '(other tables)', 'ANY').expected), 'f', role);
  }
});

test('buildChecks: at least 15 attribute rows (three roles x BYPASSRLS, SUPERUSER, USAGE, CREATE, other tables) plus a row per table of the privilege specs', () => {
  const roles = ['alarmops_engine', 'alarmops_ingest', 'alarmops_monitor'];
  const attr = [['(role)', 'BYPASSRLS'], ['(role)', 'SUPERUSER'], ['schema public', 'USAGE'], ['schema public', 'CREATE'], ['(other tables)', 'ANY']];
  for (const role of roles) for (const [target, priv] of attr) row(role, target, priv);
  // tables in the privilege specs of db/sql/roles.sql: engine 11, ingest 11, monitor 16
  assert.ok(checks.length >= 15 + 11 + 11 + 16, `only ${checks.length} rows`);
  for (const role of roles) assert.ok(checks.filter((c) => c.role === role).length >= 5 + 11, role);
});

test('importing dev-roles.mjs does not run main: no psql call, no output, no summary', () => {
  const sb = makeSandbox();
  writeFileSync(sb.summary, '');
  writeFileSync(join(sb.dir, 'fake.json'), JSON.stringify({ CHECK_STDOUT: allEqual() }));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(script).href)});`], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: sb.bin, GITHUB_STEP_SUMMARY: sb.summary, DIRECT_URL: URL_FULL },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.ok(!existsSync(sb.record), 'psql ran on import');
  assert.equal(readFileSync(sb.summary, 'utf8'), '');
});

// ------------------------------------------------------------------------------------------------ the check SQL
test('the check SQL asks column grants with has_column_privilege, never has_table_privilege for SELECT/INSERT/UPDATE', () => {
  const r = run(good(), { args: ['--check-only'] });
  const i = r.checkCalls[0].args.indexOf('-c');
  const sql = r.checkCalls[0].args[i + 1];
  assert.ok(typeof sql === 'string' && sql.length > 0);
  assert.ok(/has_column_privilege|column_privileges/i.test(sql), 'no column-level query');
  // a table-level query answers false for a privilege granted per column (12/15: confused by a person)
  assert.ok(!/has_table_privilege\s*\([^)]*'(SELECT|INSERT|UPDATE)\b/i.test(sql), 'has_table_privilege is asked for a column-granted privilege');
  for (const col of ['steps', 'busAllowedAt', 'action', 'CustomerOffboarding', 'AuditLog', 'CloudAccount']) assert.ok(sql.includes(col), `${col} is not in the check SQL`);
  // The privilege is passed as a column of the row set, not as a literal, so the guard above cannot see it: pin the branch that
  // answers the per-column rows (kind 'C') to has_column_privilege (mutation of 12/15 survived without this).
  assert.ok(/WHEN\s+'C'\s+THEN\s+has_column_privilege\s*\(/i.test(sql), "the per-column rows (kind 'C') are not asked with has_column_privilege");
  assert.ok(!/WHEN\s+'C'\s+THEN\s+has_table_privilege/i.test(sql), "the per-column rows (kind 'C') are asked with has_table_privilege");
});

// ------------------------------------------------------------------------------------------------ shared constants (static)
test('db/scripts/test-roles.mjs imports its constants from roles-expected.mjs; dev-roles.mjs imports the same module', () => {
  const t = read('db/scripts/test-roles.mjs');
  assert.ok(t.includes("from './roles-expected.mjs'"), 'test-roles.mjs does not import roles-expected.mjs');
  for (const decl of ['const SPEC =', 'const MONITOR_SPEC =', 'const EXPECTED =', 'const MONITOR_TABLES =']) assert.ok(!t.includes(decl), `test-roles.mjs still declares: ${decl}`);
  assert.ok(existsSync(join(root, 'db/scripts/roles-expected.mjs')), 'db/scripts/roles-expected.mjs is missing');
  assert.match(read('.github/scripts/dev-roles.mjs'), /roles-expected\.mjs/);
});

// ------------------------------------------------------------------------------------------------ #349 1: the psql path is fixed
test('#349 psql is not looked up on PATH: a fake psql on PATH without the test injection is never run', () => {
  const r = run(good(), { inject: false });
  assert.equal(r.calls.length, 0, 'the psql found on PATH was run');
  assert.equal(r.status, 1, r.stderr + r.summary);
  noLeak(r.summary, 'PATH psql');
});

test('#370 the production entry point runs /usr/bin/psql only: ALARMOPS_TEST_PSQL with GITHUB_ACTIONS unset, empty or false runs no other psql', () => {
  for (const ga of [undefined, '', 'false', 'true']) {
    const sb = makeSandbox();
    const extra = { ALARMOPS_TEST_PSQL: join(sb.bin, 'psql'), ...(ga === undefined ? {} : { GITHUB_ACTIONS: ga }) };
    const r = run(good(extra), { inject: false, sb });
    assert.equal(r.calls.length, 0, `the fake psql named by ALARMOPS_TEST_PSQL was run (GITHUB_ACTIONS=${JSON.stringify(ga)})`);
    noLeak(r.summary, 'injection variable');
  }
});

test('#370 an override that does not exist or is not absolute is "psql was not found", nothing run, no fall back to /usr/bin/psql', () => {
  const r = run(good(), { withPsql: false });
  assert.equal(r.status, 1);
  assert.ok(r.summary.includes('psql was not found on the runner'), r.summary);
  const rel = run(good(), { psqlPath: 'psql' });
  assert.equal(rel.status, 1);
  assert.equal(rel.calls.length, 0);
  assert.ok(rel.summary.includes('psql was not found on the runner'), rel.summary);
});

test('#370 psql gets only the allow list: LD_*, PERL*, PGHOSTADDR, PGSSL* (not MODE), PGSERVICE*, PGOPTIONS, PGPASSFILE and the URLs are dropped', () => {
  const poison = {
    LD_PRELOAD: '/x/evil.so', LD_LIBRARY_PATH: '/x', PERL5OPT: '-Mevil', PERL5LIB: '/x', PGHOSTADDR: '203.0.113.9', PGSSLCERT: '/x', PGSSLKEY: '/x',
    PGSSLROOTCERT: '/x', PGSERVICE: 's', PGSERVICEFILE: '/x', PGOPTIONS: '-c x=y', PGPASSFILE: '/x', DATABASE_URL: URL_FULL, ALARMOPS_TEST_PSQL: '/x',
    HOME: '/home/fixture', LANG: 'C', LC_ALL: 'C', TMPDIR: '/tmp', PGCONNECT_TIMEOUT: '7',
  };
  const r = run(good(poison));
  assert.equal(r.status, 0, r.stderr + r.summary);
  const allowed = new Set(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGSSLMODE', 'PGCONNECT_TIMEOUT']);
  assert.ok(r.calls.length > 0);
  for (const c of r.calls) {
    for (const n of Object.keys(c.env)) assert.ok(allowed.has(n) || n === 'FAKE_NONE', `${n} reached psql`);
    assert.notEqual(c.env.HOME, '/home/fixture');
    assert.deepEqual(c.homeEntries, [], 'the HOME of psql was not empty');
    assert.ok(!existsSync(c.env.HOME), 'the HOME of psql was not removed after the run');
    assert.equal(c.env.PGCONNECT_TIMEOUT, '7');
    assert.notEqual(c.env.PATH, process.env.PATH);
  }
});

test('#370 a symlink to dev-roles.mjs still runs main (the entry check compares real paths): no DIRECT_URL gives exit 1 and the error line', () => {
  const sb = makeSandbox();
  const link = join(sb.dir, 'link-dev-roles.mjs');
  symlinkSync(script, link);
  const r = spawnSync(process.execPath, [link], { cwd: root, encoding: 'utf8', env: { PATH: sb.bin } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stdout.includes('::error::DIRECT_URL'), r.stdout);
});

test('#370 psqlEnv (pg-guard.mjs): allow list only, fixed PATH', async () => {
  const { psqlEnv, PSQL_PATH_ENV } = await import(pathToFileURL(join(root, '.github/scripts/pg-guard.mjs')).href);
  const e = psqlEnv({ PATH: '/evil', LD_PRELOAD: 'x', PGHOSTADDR: '1', PGSSLCERT: 'x', PGSERVICE: 'x', PGOPTIONS: 'x', PGPASSFILE: 'x', PGSSLMODE: 'require', PGHOST: 'h', HOME: '/h' });
  assert.deepEqual(e, { PATH: PSQL_PATH_ENV, PGSSLMODE: 'require', PGHOST: 'h' }); // HOME is set per run by runPsql (an empty temporary directory)
});

test('#349 static: neither script starts psql by the bare name, both use the shared pg-guard.mjs', () => {
  for (const f of ['dev-roles.mjs', 'register-tick.mjs']) {
    const t = read(`.github/scripts/${f}`);
    assert.ok(!/spawnSync\(\s*['"]psql['"]/.test(t), `${f} starts psql by name`);
    assert.ok(!/delimiter/.test(t), `${f} still searches PATH`);
    assert.match(t, /pg-guard\.mjs/, f);
  }
  assert.match(read('.github/scripts/pg-guard.mjs'), /\/usr\/bin\/psql/);
});

// ------------------------------------------------------------------------------------------------ #349 2: sslmode floor
test('#349 a host that is not localhost with sslmode disable / allow / prefer: exit 1, psql not run, summary names sslmode', () => {
  for (const mode of ['disable', 'allow', 'prefer']) {
    for (const args of [[], ['--check-only']]) {
      const r = run(good({ DIRECT_URL: LOCAL_URL(DB_HOST, `?sslmode=${mode}`) }), { args });
      assert.equal(r.status, 1, `${mode} ${args}`);
      assert.equal(r.calls.length, 0, `psql ran with sslmode=${mode}`);
      assert.ok(r.summary.includes('sslmode'), `${mode}: ${r.summary}`);
      assert.ok(r.summary.includes('require'), `${mode}: ${r.summary}`);
      noLeak(r.summary, mode);
    }
  }
});

test('#349 a host that is not localhost with require / verify-ca / verify-full, or no sslmode: psql runs and gets that PGSSLMODE (require when none)', () => {
  for (const [q, want] of [['?sslmode=require', 'require'], ['?sslmode=verify-ca', 'verify-ca'], ['?sslmode=verify-full', 'verify-full'], ['', 'require']]) {
    const r = run(good({ DIRECT_URL: LOCAL_URL(DB_HOST, q) }));
    assert.equal(r.status, 0, `${q}: ${r.stderr}${r.summary}`);
    for (const c of r.calls) assert.equal(c.env.PGSSLMODE, want, q);
  }
});

test('#349 localhost, 127.0.0.1 and [::1] keep sslmode=disable / allow / prefer (the CI service container)', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    for (const mode of ['disable', 'allow', 'prefer']) {
      const r = run(good({ DIRECT_URL: LOCAL_URL(host, `?sslmode=${mode}`) }));
      assert.equal(r.status, 0, `${host} ${mode}: ${r.stderr}${r.summary}`);
      for (const c of r.calls) assert.equal(c.env.PGSSLMODE, mode);
    }
  }
});

test('#349 a host that only starts like localhost (localhost.evil.invalid) is not local', () => {
  const r = run(good({ DIRECT_URL: LOCAL_URL('localhost.evil.invalid', '?sslmode=disable') }));
  assert.equal(r.status, 1);
  assert.equal(r.calls.length, 0);
});

test('#349 an unknown sslmode is still a configuration error', () => {
  const r = run(good({ DIRECT_URL: LOCAL_URL(DB_HOST, '?sslmode=bogus') }));
  assert.equal(r.status, 1);
  assert.equal(r.calls.length, 0);
});

// ------------------------------------------------------------------------------------------------ #349 3: wider checks
const ROLES3 = ['alarmops_engine', 'alarmops_ingest', 'alarmops_monitor'];
const EXP = await import(pathToFileURL(join(root, 'db/scripts/roles-expected.mjs')).href);
const checkSql = () => {
  const r = run(good(), { args: ['--check-only'] });
  return r.checkCalls[0].args[r.checkCalls[0].args.indexOf('-c') + 1];
};

test('#349 buildChecks: per role CREATEDB=f, LOGIN=t, CONNECTION LIMIT=t, WITH GRANT OPTION=f, database CONNECT=t and TEMP=t', () => {
  for (const role of ROLES3) {
    assert.equal(flag(row(role, '(role)', 'CREATEDB').expected), 'f', role);
    assert.equal(flag(row(role, '(role)', 'LOGIN').expected), 't', role);
    assert.equal(flag(row(role, '(role)', 'CONNECTION LIMIT').expected), 't', role);
    assert.equal(flag(row(role, '(any object)', 'WITH GRANT OPTION').expected), 'f', role);
    assert.equal(flag(row(role, 'database', 'CONNECT').expected), 't', role);
    assert.equal(flag(row(role, 'database', 'TEMP').expected), 't', role);
  }
});

test('#349 buildChecks: REFERENCES and TRIGGER are f on every table of every role, taken from the spec of roles-expected.mjs', () => {
  const specs = { ...EXP.SPEC, [EXP.MONITOR]: EXP.MONITOR_SPEC };
  let n = 0;
  for (const [role, tables] of Object.entries(specs)) {
    for (const table of Object.keys(tables)) {
      for (const p of ['REFERENCES', 'TRIGGER']) {
        assert.equal(flag(row(role, table, p).expected), 'f', `${role} ${table} ${p}`);
        n++;
      }
    }
  }
  assert.ok(n >= 2 * 30, `only ${n} rows`);
});

test('#349 the connection limit and the login flag come from roles-expected.mjs (ROLE_ATTRS), test-roles.mjs reads the same', () => {
  assert.equal(EXP.ROLE_ATTRS.connlimit, 20);
  assert.equal(EXP.ROLE_ATTRS.canlogin, true);
  assert.equal(EXP.ROLE_ATTRS.createdb, false);
  assert.match(read('db/scripts/test-roles.mjs'), /ROLE_ATTRS/);
  assert.ok(!/rolconnlimit, 20/.test(read('db/scripts/test-roles.mjs')) && !/assert\.equal\(r\.rolconnlimit, 20\)/.test(read('db/scripts/test-roles.mjs')), 'test-roles.mjs still has the literal 20');
  assert.ok(/20/.test(checkSql()), 'the expected connection limit is not in the check SQL');
});

test('#349 the check SQL asks every new row from the catalog', () => {
  const sql = checkSql();
  for (const needle of ['rolcreatedb', 'rolcanlogin', 'rolconnlimit', 'aclexplode', 'is_grantable', 'has_database_privilege', 'TRIGGER', 'REFERENCES']) assert.ok(sql.includes(needle), `${needle} is not in the check SQL`);
  assert.ok(/pg_database/.test(sql) && /nspacl/.test(sql) && /attacl/.test(sql) && /relacl/.test(sql), 'grant options are not read from table, column, schema and database ACLs');
  assert.ok(/pg_proc/.test(sql) && /proacl/.test(sql) && /pg_type/.test(sql) && /typacl/.test(sql) && /pg_default_acl/.test(sql) && /defaclacl/.test(sql), '#370: grant options are not read from function, type and default-privilege ACLs');
});

test('#349 each new row that comes back as the opposite value is reported alone (exit 1, "1 of", the row in the summary)', () => {
  const cases = [
    ['alarmops_monitor', '(role)', 'CREATEDB', 't'],
    ['alarmops_engine', '(role)', 'LOGIN', 'f'],
    ['alarmops_ingest', '(role)', 'CONNECTION LIMIT', 'f'],
    ['alarmops_engine', '(any object)', 'WITH GRANT OPTION', 't'],
    ['alarmops_ingest', 'database', 'CONNECT', 'f'],
    ['alarmops_monitor', 'database', 'TEMP', 'f'],
    ['alarmops_monitor', 'Contact', 'REFERENCES', 't'],
    ['alarmops_engine', 'Resource', 'TRIGGER', 't'],
  ];
  for (const [role, target, priv, actual] of cases) {
    const c = row(role, target, priv);
    const r = run(good({ FAKE_CHECK_STDOUT: withRow(c, actual) }));
    assert.equal(r.status, 1, `${role} ${target} ${priv}`);
    assert.ok(r.summary.includes('1 of'), r.summary);
    assert.ok(r.summary.includes(`${role} | ${target} | ${priv} | ${flag(c.expected)} | ${actual}`), r.summary);
  }
});

// ------------------------------------------------------------------------------------------------ #349 4: rows the CI real-DB step does not prove
test('#349 membership, CREATEROLE, REPLICATION, INHERIT, SUPERUSER, BYPASSRLS: expected values of all three roles (rolinherit f, rolbypassrls t)', () => {
  for (const role of ROLES3) {
    assert.equal(flag(row(role, '(role)', 'MEMBER OF ANY ROLE').expected), 'f', role);
    assert.equal(flag(row(role, '(role)', 'CREATEROLE').expected), 'f', role);
    assert.equal(flag(row(role, '(role)', 'REPLICATION').expected), 'f', role);
    assert.equal(flag(row(role, '(role)', 'INHERIT').expected), 'f', role);
    assert.equal(flag(row(role, '(role)', 'SUPERUSER').expected), 'f', role);
  }
});

test('#349 MEMBER OF ANY ROLE / CREATEROLE / REPLICATION / INHERIT coming back t: each is reported alone, for every role, in a full run and with --check-only', () => {
  for (const role of ROLES3) {
    for (const priv of ['MEMBER OF ANY ROLE', 'CREATEROLE', 'REPLICATION', 'INHERIT']) {
      const c = row(role, '(role)', priv);
      for (const args of [[], ['--check-only']]) {
        const r = run(good({ FAKE_CHECK_STDOUT: withRow(c, 't') }), { args });
        assert.equal(r.status, 1, `${role} ${priv} ${args}`);
        assert.ok(r.summary.includes(args.length ? 'check only: 1 of' : '1 of'), r.summary);
        assert.ok(r.summary.includes(`${role} | (role) | ${priv} | f | t`), `${role} ${priv}: ${r.summary}`);
      }
    }
  }
});

test('#349 the check SQL answers these four rows from pg_roles / pg_auth_members, per column', () => {
  const sql = checkSql();
  assert.ok(/WHEN 'CREATEROLE' THEN r\.rolcreaterole/.test(sql), 'CREATEROLE');
  assert.ok(/WHEN 'REPLICATION' THEN r\.rolreplication/.test(sql), 'REPLICATION');
  assert.ok(/WHEN 'INHERIT' THEN r\.rolinherit/.test(sql), 'INHERIT');
  assert.ok(/WHEN 'M' THEN EXISTS \(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r\.oid = m\.member WHERE r\.rolname = c\.role\)/.test(sql), 'MEMBER OF ANY ROLE');
});

// #470: a re-run of dev-db is refused (#467), so the summary must point at a new run.
test('#470 "privileges could not be checked" (psql failed) says: start a new dev-db run with Run workflow', () => {
  for (const args of [[], ['--check-only']]) {
    const r = run(good({ FAKE_CHECK_EXIT: '2', FAKE_CHECK_STDERR: PSQL_STDERR, FAKE_CHECK_STDOUT: '' }), { args });
    assert.equal(r.status, 1, r.stderr + r.summary);
    assert.match(r.summary, /privileges could not be checked/);
    assert.match(r.summary, /Run workflow/, r.summary);
    assert.match(r.summary, /\bnew\b/i, r.summary);
    assert.match(r.summary, /dev-db/, r.summary);
    assert.doesNotMatch(r.summary + r.stdout + r.stderr, /run dev-db again/i);
  }
});
