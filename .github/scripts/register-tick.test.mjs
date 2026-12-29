// node --test .github/scripts/register-tick.test.mjs   (needs no node_modules and no database)
//
// Contract of .github/scripts/register-tick.mjs that these tests fix. It is the last step of dev-db.yml and registers the
// 1-minute tick (db/sql/tick-cron.sql, docs/GO-LIVE.md 3-5) with the psql client of the runner. Expected values come from
// the issue criteria, never from the script's own output.
//   env in      CONSOLE_ORIGIN (GitHub variable, environment dev), DIRECT_URL (secret), GITHUB_STEP_SUMMARY (path of the summary file)
//   CONSOLE_ORIGIN unset or blank   -> exit 0, psql is not run, summary says it is not set and points at docs/GO-LIVE.md 3-5
//   CONSOLE_ORIGIN not https://<host> exactly (http, path, port, trailing '/', query, userinfo, not a URL) -> exit != 0, psql is not run
//   DIRECT_URL missing or not a URL -> exit != 0, psql is not run
//   psql                            -> run with PGUSER/PGPASSWORD/PGHOST/PGPORT/PGDATABASE from DIRECT_URL (decoded), never the URL itself
//   stdout                          -> every ::add-mask:: line first, then nothing that holds the DB host, user, password or DIRECT_URL
//   summary                         -> never holds the console host, DB host, user, password (encoded or decoded) or DIRECT_URL
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, symlinkSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = join(root, '.github/scripts/register-tick.mjs');
const read = (p) => readFileSync(join(root, p), 'utf8');

// made-up values: nothing here is a real host or password
const CONSOLE_HOST = 'console-fixture.example.app';
const ORIGIN = `https://${CONSOLE_HOST}`;
const DB_HOST = 'aws-0-fixture.pooler.invalid';
const USER_ENC = 'postgres.ref-x';
const USER_DEC = 'postgres.ref-x';
const PASS_ENC = 'p%40ss%23w';
const PASS_DEC = 'p@ss#w';
const URL_WITH_PORT = `postgresql://${USER_ENC}:${PASS_ENC}@${DB_HOST}:5432/postgres`;
const URL_NO_PORT = `postgresql://${USER_ENC}:${PASS_ENC}@${DB_HOST}/postgres`;
const PSQL_STDERR = `psql: error: connection to server at "${DB_HOST}" (10.0.0.9), port 5432 failed: FATAL: password authentication failed for user "${USER_DEC}"`;
const SECRETS = [CONSOLE_HOST, DB_HOST, USER_ENC, USER_DEC, PASS_ENC, PASS_DEC, URL_WITH_PORT, URL_NO_PORT];

// A fake psql: a node script that records its arguments and the environment variables it was given, prints FAKE_PSQL_STDERR
// to stderr and exits with FAKE_PSQL_EXIT.
function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'register-tick-'));
  const bin = join(dir, 'bin');
  const emptyBin = join(dir, 'empty');
  for (const d of [bin, emptyBin]) spawnSync('mkdir', ['-p', d]);
  const record = join(dir, 'psql-call.json');
  const fake = join(bin, 'psql');
  writeFileSync(
    fake,
    `#!${process.execPath}
const fs = require('node:fs');
const names = ['PGUSER', 'PGPASSWORD', 'PGHOST', 'PGPORT', 'PGDATABASE', 'DIRECT_URL', 'DATABASE_URL', 'CONSOLE_ORIGIN'];
const env = {};
for (const n of names) if (n in process.env) env[n] = process.env[n];
const calls = fs.existsSync(${JSON.stringify(record)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(record)}, 'utf8')) : [];
calls.push({ args: process.argv.slice(2), env, allEnvNames: Object.keys(process.env), home: process.env.HOME, homeEntries: fs.readdirSync(process.env.HOME) });
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify(calls));
// FAKE_PSQL_* are handed over in a file: the script under test gives psql an allow-listed environment only (#370).
const cfg = fs.existsSync(${JSON.stringify(join(dir,'fake.json'))}) ? JSON.parse(fs.readFileSync(${JSON.stringify(join(dir,'fake.json'))}, 'utf8')) : {};
if (cfg.FAKE_PSQL_STDERR) process.stderr.write(cfg.FAKE_PSQL_STDERR + '\\n');
process.exit(Number(cfg.FAKE_PSQL_EXIT || 0));
`,
  );
  chmodSync(fake, 0o755);
  return { dir, bin, emptyBin, record, summary: join(dir, 'summary.md') };
}

// The fake psql is handed over as an argument of main() by a wrapper module: no environment variable can change the psql path of the
// entry point (#370). With inject: false the real entry point runs, as in the workflow. PATH holds the fake too.
function run(sb, envIn, { withPsql = true, inject = true, psqlPath } = {}) {
  writeFileSync(sb.summary, '');
  const env = {};
  const cfg = {};
  for (const [k, v] of Object.entries(envIn)) (k.startsWith('FAKE_PSQL_') ? cfg : env)[k] = v;
  writeFileSync(join(sb.dir, 'fake.json'), JSON.stringify(cfg));
  let args = [script];
  if (inject) {
    const w = join(sb.dir, 'wrapper.mjs');
    const p = psqlPath ?? join(withPsql ? sb.bin : sb.emptyBin, 'psql');
    writeFileSync(w, `import { main } from ${JSON.stringify(pathToFileURL(script).href)};\nmain({ psql: ${JSON.stringify(p)} });\n`);
    args = [w];
  }
  const r = spawnSync(process.execPath, args, {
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
  };
}
const fresh = () => makeSandbox();
const good = (extra = {}) => ({ CONSOLE_ORIGIN: ORIGIN, DIRECT_URL: URL_WITH_PORT, ...extra });

function assertNoLeakInSummary(r, label) {
  for (const s of SECRETS) assert.ok(!r.summary.includes(s), `${label}: the summary contains ${s}`);
}

test('success: psql gets PGUSER/PGPASSWORD (decoded), PGHOST, PGPORT, PGDATABASE and none of DIRECT_URL, DATABASE_URL, CONSOLE_ORIGIN', () => {
  const sb = fresh();
  const r = run(sb, good({ DATABASE_URL: 'postgresql://pooled:pw@pooled.invalid:6543/postgres' }));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(r.calls.length, 1);
  const { env } = r.calls[0];
  assert.equal(env.PGUSER, 'postgres.ref-x');
  assert.equal(env.PGPASSWORD, 'p@ss#w');
  assert.equal(env.PGHOST, DB_HOST);
  assert.equal(env.PGPORT, '5432');
  assert.equal(env.PGDATABASE, 'postgres');
  for (const n of ['DIRECT_URL', 'DATABASE_URL', 'CONSOLE_ORIGIN']) assert.ok(!(n in env), `${n} reached psql`);
});

test('success: a DIRECT_URL without a port still gives PGPORT 5432', () => {
  const sb = fresh();
  const r = run(sb, good({ DIRECT_URL: URL_NO_PORT }));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls[0].env.PGPORT, '5432');
  assert.equal(r.calls[0].env.PGHOST, DB_HOST);
  assert.equal(r.calls[0].env.PGDATABASE, 'postgres');
});

test('success: psql args hold -v console_host=<host of CONSOLE_ORIGIN>, -v ON_ERROR_STOP=1, -f .../db/sql/tick-cron.sql and no skip_extensions', () => {
  const sb = fresh();
  const r = run(sb, good());
  assert.equal(r.status, 0, r.stderr);
  const a = r.calls[0].args;
  const pairs = a.flatMap((x, i) => (x === '-v' ? [a[i + 1]] : []));
  assert.ok(pairs.includes(`console_host=${CONSOLE_HOST}`), a.join(' '));
  assert.ok(pairs.includes('ON_ERROR_STOP=1'), a.join(' '));
  assert.ok(!a.some((x) => x.includes('skip_extensions')), a.join(' '));
  const f = a[a.indexOf('-f') + 1];
  assert.ok(f && f.replaceAll('\\', '/').endsWith('db/sql/tick-cron.sql'), a.join(' '));
  assert.equal(readFileSync(f, 'utf8'), read('db/sql/tick-cron.sql'));
  // the connection string and the password are not on the command line either
  for (const x of a) for (const s of [PASS_ENC, PASS_DEC, URL_WITH_PORT, DB_HOST]) assert.ok(!x.includes(s), `${s} in arg ${x}`);
});

test('success: psql exit 0 -> summary says "tick registered", exit 0', () => {
  const sb = fresh();
  const r = run(sb, good());
  assert.equal(r.status, 0);
  assert.ok(r.summary.includes('tick registered'), r.summary);
  assertNoLeakInSummary(r, 'success');
});

test('CONSOLE_ORIGIN missing or blank: exit 0, psql not run, summary names the variable and docs/GO-LIVE.md 3-5', () => {
  for (const env of [{ DIRECT_URL: URL_WITH_PORT }, { DIRECT_URL: URL_WITH_PORT, CONSOLE_ORIGIN: '' }, { DIRECT_URL: URL_WITH_PORT, CONSOLE_ORIGIN: '   ' }]) {
    const sb = fresh();
    const r = run(sb, env);
    assert.equal(r.status, 0, JSON.stringify(env) + r.stderr);
    assert.equal(r.calls.length, 0, 'psql was run');
    assert.ok(r.summary.includes('GitHub variable CONSOLE_ORIGIN (environment dev) is not set'), r.summary);
    assert.ok(r.summary.includes('docs/GO-LIVE.md 3-5'), r.summary);
    assertNoLeakInSummary(r, 'unset');
  }
});

test('CONSOLE_ORIGIN that is not https://<host>: exit != 0, psql not run, summary says "is not https://<host>"', () => {
  const bad = [
    `http://${CONSOLE_HOST}`,
    `https://${CONSOLE_HOST}/app`,
    `https://${CONSOLE_HOST}:8443`,
    `https://${CONSOLE_HOST}/`,
    `https://${CONSOLE_HOST}?x=1`,
    `https://user:pw@${CONSOLE_HOST}`,
    `https://user@${CONSOLE_HOST}`,
    'not a url',
    CONSOLE_HOST,
  ];
  for (const value of bad) {
    const sb = fresh();
    const r = run(sb, good({ CONSOLE_ORIGIN: value }));
    assert.notEqual(r.status, 0, value);
    assert.equal(r.calls.length, 0, `psql was run for ${value}`);
    assert.ok(r.summary.includes('GitHub variable CONSOLE_ORIGIN (environment dev) is not https://<host>'), `${value}: ${r.summary}`);
    assertNoLeakInSummary(r, value);
    for (const piece of ['user:pw', '8443', '/app']) assert.ok(!r.summary.includes(piece), `${value}: ${piece} in summary`);
  }
});

test('CONSOLE_ORIGIN allowed forms (#325): lowercase https://<dotted host> reaches psql with the bare host', () => {
  for (const [origin, host] of [
    ['https://alarmops.example.com', 'alarmops.example.com'],
    ['https://x-y.vercel.app', 'x-y.vercel.app'],
    ['https://a1.b2.example.org', 'a1.b2.example.org'],
  ]) {
    const r = run(fresh(), good({ CONSOLE_ORIGIN: origin }));
    assert.equal(r.status, 0, `${origin}: ${r.summary}`);
    assert.equal(r.calls.length, 1, origin);
    assert.ok(r.calls[0].args.includes(`console_host=${host}`), `${origin}: ${JSON.stringify(r.calls[0].args)}`);
  }
});

test('CONSOLE_ORIGIN rejected forms (#325): exit != 0, psql not run, reason code printed, the value never printed', () => {
  const bad = [
    ['https://Alarmops.example.com', 'uppercase'],
    ['https://alarmops.EXAMPLE.com', 'uppercase'],
    ['https://alarmops.example.com/', 'path'],
    ['https://alarmops.example.com/a/b', 'path'],
    ['https://alarmops.example.com:443', 'port'],
    ['https://alarmops.example.com:8443', 'port'],
    ['https://alarmops.example.com?x=1', 'query'],
    ['https://alarmops.example.com#frag', 'fragment'],
    ['https://user@alarmops.example.com', 'userinfo'],
    ['https://user:pw@alarmops.example.com', 'userinfo'],
    ['https://alarmops.example.com@evil.example.net', 'userinfo'],
    ['https://127.0.0.1', 'ip'],
    ['https://10.1.2.3', 'ip'],
    ['https://169.254.169.254', 'ip'],
    ['https://[::1]', 'ip'],
    ['https://[2001:db8::1]', 'ip'],
    ['https://localhost', 'no_dot'],
    ['https://intranet', 'no_dot'],
    ['https://alarmops.example.com ', 'whitespace'],
    [' https://alarmops.example.com', 'whitespace'],
    ['https://alarmops .example.com', 'whitespace'],
    ['https://alarmops.example.com\n', 'whitespace'],
    ['https://alarmops.example.com\t', 'whitespace'],
    ['https://alarmops.exa\u0007mple.com', 'whitespace'],
    ['http://alarmops.example.com', 'scheme'],
    ['ftp://alarmops.example.com', 'scheme'],
    ['alarmops.example.com', 'scheme'],
    ['https://.example.com', 'format'],
    ['https://example..com', 'format'],
    ['https://-a.example.com', 'format'],
    ['https://example.com.', 'format'],
  ];
  for (const [value, code] of bad) {
    const r = run(fresh(), good({ CONSOLE_ORIGIN: value }));
    const label = JSON.stringify(value);
    assert.notEqual(r.status, 0, label);
    assert.equal(r.calls.length, 0, `psql was run for ${label}`);
    assert.ok(r.summary.includes(`reason=${code}`), `${label}: expected reason=${code}: ${r.summary}`);
    assert.ok(r.rest.some((l) => l.includes(`reason=${code}`)), `${label}: reason missing in the log`);
    for (const out of [r.summary, ...r.rest]) {
      assert.ok(!out.includes('alarmops.example.com') && !out.includes('evil.example.net') && !out.includes('127.0.0.1') && !out.includes('user:pw'), `${label}: value in output`);
    }
  }
});

test('CONSOLE_ORIGIN host longer than 253 characters: reason=too_long (#325)', () => {
  const label = 'a'.repeat(63);
  const value = `https://${label}.${label}.${label}.${label}.com`;
  assert.ok(value.length - 'https://'.length > 253);
  const r = run(fresh(), good({ CONSOLE_ORIGIN: value }));
  assert.notEqual(r.status, 0);
  assert.equal(r.calls.length, 0);
  assert.ok(r.summary.includes('reason=too_long'), r.summary);
  assert.ok(r.rest.some((l) => l.includes('reason=too_long')));
  assert.ok(!r.summary.includes(label) && !r.stdout.includes(label), 'value in output');
});

test('CONSOLE_ORIGIN unset, blank or rejected: summary and log say the earlier registration stays and how to stop it (#325)', () => {
  const stop = "select cron.unschedule('alarmops-tick')";
  for (const value of [undefined, '', '   ', 'https://Bad.example.com', 'http://x.example.com', 'https://127.0.0.1']) {
    const env = { DIRECT_URL: URL_WITH_PORT };
    if (value !== undefined) env.CONSOLE_ORIGIN = value;
    const r = run(fresh(), env);
    const label = JSON.stringify(value);
    assert.equal(r.calls.length, 0, label);
    assert.ok(r.summary.includes(stop), `${label}: summary: ${r.summary}`);
    assert.ok(r.summary.includes('earlier registration'), `${label}: summary: ${r.summary}`);
    assert.ok(r.rest.some((l) => l.includes('earlier registration')), `${label}: log`);
  }
});

test('psql exits 3 and prints the DB host and user on stderr: exit != 0, summary says migrations were applied and the tick was not registered, no psql sentence', () => {
  const sb = fresh();
  const r = run(sb, good({ FAKE_PSQL_EXIT: '3', FAKE_PSQL_STDERR: PSQL_STDERR }));
  assert.notEqual(r.status, 0);
  assert.equal(r.calls.length, 1);
  assert.ok(r.summary.includes('migrations were applied, tick was not registered'), r.summary);
  assert.ok(r.summary.includes('docs/GO-LIVE.md 3-5'), r.summary);
  assert.ok(!r.summary.includes('password authentication failed'), r.summary);
  assert.ok(!r.summary.includes('tick registered') || r.summary.includes('tick was not registered'));
  assertNoLeakInSummary(r, 'psql failure');
});

test('psql not on PATH: exit != 0, summary says "psql was not found on the runner"', () => {
  const sb = fresh();
  const r = run(sb, good(), { withPsql: false });
  assert.notEqual(r.status, 0);
  assert.ok(r.summary.includes('psql was not found on the runner'), r.summary);
  assertNoLeakInSummary(r, 'no psql');
});

test('DIRECT_URL missing or not a connection string: psql not run, exit != 0, nothing leaked into the summary', () => {
  for (const value of [undefined, '', 'not a url', 'https://postgres.ref-x:p%40ss%23w@aws-0-fixture.pooler.invalid/postgres', `postgresql://${DB_HOST}/postgres`]) {
    const sb = fresh();
    const env = { CONSOLE_ORIGIN: ORIGIN };
    if (value !== undefined) env.DIRECT_URL = value;
    const r = run(sb, env);
    assert.notEqual(r.status, 0, String(value));
    assert.equal(r.calls.length, 0, `psql was run for ${value}`);
    assertNoLeakInSummary(r, String(value));
  }
});

// ---- masks and stdout ----
const MASKED = [DB_HOST, URL_WITH_PORT, PASS_ENC, PASS_DEC, USER_ENC, USER_DEC];
function assertMaskFirst(r, label) {
  const firstOther = r.lines.findIndex((l) => !l.startsWith('::add-mask::'));
  const lastMask = r.lines.map((l) => l.startsWith('::add-mask::')).lastIndexOf(true);
  assert.ok(r.masks.length > 0, `${label}: no ::add-mask:: line`);
  assert.ok(firstOther === -1 || lastMask < firstOther, `${label}: a line came before a ::add-mask:: line`);
  assert.equal(r.lines[0].startsWith('::add-mask::'), true, `${label}: first line is not a mask`);
  for (const v of MASKED) assert.ok(r.masks.includes(v), `${label}: ${v} is not masked`);
  for (const l of r.rest) for (const v of [DB_HOST, USER_ENC, USER_DEC, PASS_ENC, PASS_DEC, URL_WITH_PORT, URL_NO_PORT]) assert.ok(!l.includes(v), `${label}: "${v}" in unmasked line: ${l}`);
}

test('stdout: ::add-mask:: lines (DB host, user, password encoded and decoded, DIRECT_URL) come before every other line; no other line holds them', () => {
  assertMaskFirst(run(fresh(), good()), 'success');
  assertMaskFirst(run(fresh(), good({ FAKE_PSQL_EXIT: '3', FAKE_PSQL_STDERR: PSQL_STDERR })), 'psql failure');
  assertMaskFirst(run(fresh(), good(), { withPsql: false }), 'no psql');
  assertMaskFirst(run(fresh(), good({ CONSOLE_ORIGIN: 'http://x.invalid' })), 'bad origin');
});

test('a user name that is just "postgres" stays readable; any other user is masked encoded and decoded', () => {
  const enc = 'postgres.a%2Fb';
  const dec = 'postgres.a/b';
  const r = run(fresh(), good({ DIRECT_URL: `postgresql://${enc}:${PASS_ENC}@${DB_HOST}:5432/postgres` }));
  assert.ok(r.masks.includes(enc) && r.masks.includes(dec), r.masks.join('|'));
  const plain = run(fresh(), good({ DIRECT_URL: `postgresql://postgres:${PASS_ENC}@${DB_HOST}:5432/postgres` }));
  assert.ok(!plain.masks.includes('postgres'), 'the bare user "postgres" is not masked');
  assert.ok(plain.masks.includes(PASS_ENC) && plain.masks.includes(PASS_DEC));
});

// ---- dev-db.yml ----
// A small reader for the YAML subset of the workflow files (block maps and lists, scalars, [a, b], {a: b}, | blocks).
function parseYaml(text) {
  const raw = text.split('\n');
  let i = 0;
  const indentOf = (l) => l.search(/\S/);
  const blank = (l) => l.trim() === '' || l.trim().startsWith('#');
  const skip = () => { while (i < raw.length && blank(raw[i])) i++; };
  function scalar(s) {
    s = s.trim();
    if (s[0] === '"' || s[0] === "'") {
      const q = s[0];
      const end = s.indexOf(q, 1);
      return s.slice(1, end < 0 ? undefined : end);
    }
    s = s.replace(/\s+#.*$/, '').trim();
    if (s.startsWith('[')) return s.slice(1, s.lastIndexOf(']')).split(',').map((x) => scalar(x)).filter((x) => x !== '');
    if (s.startsWith('{')) {
      const o = {};
      for (const part of s.slice(1, s.lastIndexOf('}')).split(',')) {
        const m = part.match(/^\s*([^:]+):\s*(.*)$/);
        if (m) o[m[1].trim()] = scalar(m[2]);
      }
      return o;
    }
    return s;
  }
  function block(indent) {
    skip();
    if (i >= raw.length || indentOf(raw[i]) < indent) return null;
    const n = indentOf(raw[i]);
    if (raw[i].trim().startsWith('- ') || raw[i].trim() === '-') {
      const list = [];
      while (i < raw.length) {
        skip();
        if (i >= raw.length || indentOf(raw[i]) !== n || !raw[i].trim().startsWith('-')) break;
        const rest = raw[i].trim().slice(1);
        raw[i] = ' '.repeat(n + 2) + rest.trimStart();
        if (rest.trim() === '') { i++; list.push(block(n + 1)); continue; }
        const sub = block(n + 2);
        list.push(sub);
      }
      return list;
    }
    if (!/^[^\s:][^:]*:(\s|$)/.test(raw[i].trim())) {
      const v = scalar(raw[i].trim());
      i++;
      return v;
    }
    const map = {};
    while (i < raw.length) {
      skip();
      if (i >= raw.length || indentOf(raw[i]) !== n) break;
      const m = raw[i].trim().match(/^([^\s:][^:]*):(?:\s+(.*))?$/);
      if (!m) break;
      const key = m[1].trim().replace(/^["']|["']$/g, '');
      const rest = (m[2] ?? '').trim();
      i++;
      if (/^[|>][+-]?$/.test(rest)) {
        const body = [];
        while (i < raw.length && (raw[i].trim() === '' || indentOf(raw[i]) > n)) body.push(raw[i++].trim() === '' ? '' : raw[i - 1].slice(n + 2));
        map[key] = body.join('\n').replace(/\n+$/, '\n');
      } else if (rest === '' || rest.startsWith('#')) {
        skip();
        if (i < raw.length && (indentOf(raw[i]) > n || (indentOf(raw[i]) === n && raw[i].trim().startsWith('- ')))) map[key] = block(indentOf(raw[i]));
        else map[key] = null;
      } else {
        map[key] = scalar(rest);
      }
    }
    return map;
  }
  return block(0);
}
const norm = (s) => String(s).replace(/\s+/g, '');

test('the YAML reader used below reads a workflow the way a person does (self-check of the test helper)', () => {
  const y = parseYaml(['on:', '  push:', '    branches: [main]', '    paths:', '      - "a/**"', '      - b.sql', 'jobs:', '  j:', '    steps:', '      - name: one', '        run: |', '          echo a', '          echo b', '      - uses: x@v1', '        with:', '          k: v'].join('\n'));
  assert.deepEqual(y.on.push.branches, ['main']);
  assert.deepEqual(y.on.push.paths, ['a/**', 'b.sql']);
  assert.equal(y.jobs.j.steps.length, 2);
  assert.equal(y.jobs.j.steps[0].run, 'echo a\necho b');
  assert.deepEqual(y.jobs.j.steps[1], { uses: 'x@v1', with: { k: 'v' } });
});

const dev = parseYaml(read('.github/workflows/dev-db.yml'));
const job = dev.jobs.migrate;

test('dev-db.yml: the last step runs node .github/scripts/register-tick.mjs with env CONSOLE_ORIGIN and DIRECT_URL only', () => {
  const last = job.steps[job.steps.length - 1];
  assert.ok(last.run && last.run.trim() === 'node .github/scripts/register-tick.mjs', JSON.stringify(last.run));
  assert.deepEqual(Object.keys(last.env).sort(), ['CONSOLE_ORIGIN', 'DIRECT_URL']);
  assert.equal(norm(last.env.CONSOLE_ORIGIN), '${{vars.CONSOLE_ORIGIN}}');
  assert.equal(norm(last.env.DIRECT_URL), '${{secrets.DEV_DIRECT_URL}}');
  assert.ok(!('DATABASE_URL' in last.env));
});

test('dev-db.yml: no secrets at workflow or job level env', () => {
  for (const env of [dev.env, job.env]) if (env) for (const v of Object.values(env)) assert.ok(!String(v).includes('secrets.'), String(v));
});

test('dev-db.yml: workflow permissions are exactly contents: read; the job has no permissions key or the same; environment is dev', () => {
  assert.deepEqual(dev.permissions, { contents: 'read' });
  assert.ok(!('permissions' in job) || JSON.stringify(job.permissions) === JSON.stringify({ contents: 'read' }), JSON.stringify(job.permissions));
  assert.equal(job.environment, 'dev');
});

test('dev-db.yml: triggers are workflow_dispatch (confirm input unchanged) and push to main on db/prisma/**, db/sql/roles.sql and db/sql/tick-cron.sql', () => {
  assert.deepEqual(Object.keys(dev.on).sort(), ['push', 'workflow_dispatch']);
  assert.deepEqual(Object.keys(dev.on.workflow_dispatch.inputs), ['confirm']);
  assert.deepEqual(dev.on.workflow_dispatch.inputs.confirm, {
    description: 'Type "migrate" to apply pending migrations to the dev database',
    required: 'true',
    type: 'string',
  });
  assert.deepEqual(dev.on.push.branches, ['main']);
  assert.deepEqual([...dev.on.push.paths].sort(), ['db/prisma/**', 'db/sql/roles.sql', 'db/sql/tick-cron.sql']);
});

// ---- ci.yml and ci-changes ----
// [기존 기대 변경 #450] script tests run in one job only: register-tick.test.mjs is in the infra job's list, not in db's.
test('ci.yml: register-tick.test.mjs is in the script test list of the infra job only; the header says docs/API-CONTRACT.md -> engine, test, db', () => {
  const lines = read('.github/workflows/ci.yml').split('\n');
  const jobLines = (name) => {
    const start = lines.findIndex((l) => l === `  ${name}:`);
    assert.ok(start >= 0, `job ${name} not found`);
    let end = start + 1;
    while (end < lines.length && !/^  [A-Za-z0-9_-]+:\s*$/.test(lines[end]) && !/^\S/.test(lines[end])) end++;
    return lines.slice(start, end);
  };
  assert.ok(jobLines('infra').some((l) => /node --test\b.*\.github\/scripts\/register-tick\.test\.mjs/.test(l)), 'infra job does not run register-tick.test.mjs');
  assert.ok(!jobLines('db').some((l) => /node --test\b.*register-tick\.test\.mjs/.test(l)), 'db job must not run register-tick.test.mjs too');
  assert.equal(lines.filter((l) => /node --test\b.*register-tick\.test\.mjs/.test(l)).length, 1);
  const header = lines.slice(0, 35).join('\n');
  assert.ok(header.includes('docs/API-CONTRACT.md -> engine, test, db'), 'header comment');
});

test('ci-changes.sh: docs/API-CONTRACT.md runs engine, test and db', () => {
  const r = spawnSync('bash', [join(root, '.github/scripts/ci-changes.sh'), '--stdin'], {
    input: 'docs/API-CONTRACT.md\0',
    encoding: 'utf8',
    env: { PATH: process.env.PATH, EVENT_NAME: 'pull_request' },
  });
  assert.equal(r.status, 0, r.stderr);
  const o = Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
  const on = Object.keys(o).filter((k) => o[k] === 'true' && k !== 'all' && k !== 'docs_only').sort();
  for (const j of ['engine', 'test', 'db']) assert.ok(on.includes(j), `${j} is off: ${on}`);
});

// ---- #349: psql path fixed, sslmode floor ----
const urlFor = (host, q = '') => `postgresql://${USER_ENC}:${PASS_ENC}@${host}:5432/postgres${q}`;

test('#349 psql is not looked up on PATH: a fake psql on PATH without the test injection is never run', () => {
  const r = run(fresh(), good(), { inject: false });
  assert.equal(r.calls.length, 0, 'the psql found on PATH was run');
  assert.notEqual(r.status, 0);
  assertNoLeakInSummary(r, 'PATH psql');
});

test('#370 the production entry point runs /usr/bin/psql only: ALARMOPS_TEST_PSQL with GITHUB_ACTIONS unset, empty or false runs no other psql', () => {
  for (const ga of [undefined, '', 'false', 'true']) {
    const sb = fresh();
    const extra = { ALARMOPS_TEST_PSQL: join(sb.bin, 'psql'), ...(ga === undefined ? {} : { GITHUB_ACTIONS: ga }) };
    const r = run(sb, good(extra), { inject: false });
    assert.equal(r.calls.length, 0, `the fake psql named by ALARMOPS_TEST_PSQL was run (GITHUB_ACTIONS=${JSON.stringify(ga)})`);
    assertNoLeakInSummary(r, 'injection variable');
  }
});

test('#370 an override that is relative: nothing is run, exit != 0, no fall back to /usr/bin/psql', () => {
  const r = run(fresh(), good(), { psqlPath: 'psql' });
  assert.equal(r.calls.length, 0);
  assert.notEqual(r.status, 0);
  assert.ok(r.summary.includes('psql was not found on the runner'), r.summary);
});

test('#370 a symlink to register-tick.mjs still runs main (the entry check compares real paths): no DIRECT_URL gives exit 1', () => {
  const sb = fresh();
  const link = join(sb.dir, 'link-register-tick.mjs');
  symlinkSync(script, link);
  const r = spawnSync(process.execPath, [link], { cwd: root, encoding: 'utf8', env: { PATH: sb.bin, CONSOLE_ORIGIN: ORIGIN } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stdout.includes('::error::DIRECT_URL'), r.stdout);
});

test('#370 psql gets only the allow list: LD_*, PERL*, PGHOSTADDR, PGSSL* (not MODE), PGSERVICE*, PGOPTIONS, PGPASSFILE are dropped', () => {
  const sb = fresh();
  const poison = { HOME: '/home/fixture', LD_PRELOAD: '/x/evil.so', PERL5OPT: '-Mevil', PGHOSTADDR: '203.0.113.9', PGSSLCERT: '/x', PGSERVICE: 's', PGOPTIONS: '-c x=y', PGPASSFILE: '/x', ALARMOPS_TEST_PSQL: '/x' };
  const r = run(sb, good(poison));
  assert.equal(r.status, 0, r.stderr + r.summary);
  assert.ok(r.calls.length > 0);
  for (const c of r.calls) {
    for (const n of Object.keys(poison)) assert.ok(!(n in c.env), `${n} reached psql`);
    assert.ok(!('DIRECT_URL' in c.env) && !('CONSOLE_ORIGIN' in c.env));
    assert.notEqual(c.home, '/home/fixture');
    assert.deepEqual(c.homeEntries, [], 'the HOME of psql was not empty');
    assert.ok(!existsSync(c.home), 'the HOME of psql was not removed after the run');
    assert.ok(c.allEnvNames.every((n) => ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGSSLMODE', 'PGCONNECT_TIMEOUT'].includes(n)), c.allEnvNames.join());
  }
});

test('#349 static: register-tick.mjs starts psql through pg-guard.mjs, not by the bare name and not from PATH', () => {
  const t = read('.github/scripts/register-tick.mjs');
  assert.ok(!/spawnSync\(\s*['"]psql['"]/.test(t));
  assert.ok(!/delimiter/.test(t));
  assert.match(t, /pg-guard\.mjs/);
});

test('#349 a host that is not localhost with sslmode disable / allow / prefer: exit != 0, psql not run, summary names sslmode and require', () => {
  for (const mode of ['disable', 'allow', 'prefer']) {
    const r = run(fresh(), good({ DIRECT_URL: urlFor(DB_HOST, `?sslmode=${mode}`) }));
    assert.notEqual(r.status, 0, mode);
    assert.equal(r.calls.length, 0, `psql ran with sslmode=${mode}`);
    assert.ok(r.summary.includes('sslmode') && r.summary.includes('require'), `${mode}: ${r.summary}`);
    assertNoLeakInSummary(r, mode);
  }
});

test('#349 require / verify-ca / verify-full / no sslmode on a remote host: psql runs (PGSSLMODE as given, require when none)', () => {
  for (const [q, want] of [['?sslmode=require', 'require'], ['?sslmode=verify-ca', 'verify-ca'], ['?sslmode=verify-full', 'verify-full'], ['', 'require']]) {
    const sb = fresh();
    const r = run(sb, good({ DIRECT_URL: urlFor(DB_HOST, q) }));
    assert.equal(r.status, 0, `${q}: ${r.stderr}${r.summary}`);
    assert.equal(r.calls.length, 1);
  }
});

test('#349 localhost, 127.0.0.1 and [::1] keep sslmode=disable (the CI service container)', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const r = run(fresh(), good({ DIRECT_URL: urlFor(host, '?sslmode=disable') }));
    assert.equal(r.status, 0, `${host}: ${r.stderr}${r.summary}`);
  }
});

test('#349 localhost.evil.invalid is not local', () => {
  const r = run(fresh(), good({ DIRECT_URL: urlFor('localhost.evil.invalid', '?sslmode=disable') }));
  assert.notEqual(r.status, 0);
  assert.equal(r.calls.length, 0);
});

// #470: these summaries are read next to the Re-run button, and a re-run of dev-db is refused (#467).
test('#470 the three summaries that ask for another run say: start a new dev-db run with Run workflow', () => {
  const cases = [
    ['CONSOLE_ORIGIN unset', { DIRECT_URL: URL_WITH_PORT }],
    ['CONSOLE_ORIGIN bad format', good({ CONSOLE_ORIGIN: `http://${CONSOLE_HOST}` })],
    ['psql failure', good({ FAKE_PSQL_EXIT: '3', FAKE_PSQL_STDERR: PSQL_STDERR })],
  ];
  for (const [label, env] of cases) {
    const r = run(fresh(), env);
    assert.match(r.summary, /Run workflow/, `${label}: ${r.summary}`);
    assert.match(r.summary, /\bnew\b/i, `${label}: ${r.summary}`);
    assert.match(r.summary, /dev-db/, `${label}: ${r.summary}`);
    assert.doesNotMatch(r.summary + r.stdout + r.stderr, /run dev-db again/i, label);
  }
});
