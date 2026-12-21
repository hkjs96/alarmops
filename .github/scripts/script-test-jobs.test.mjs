// node --test .github/scripts/script-test-jobs.test.mjs
// #450: which ci.yml jobs a .github/scripts change turns on, and which job runs which script test.
// Expected values are written here from the rules (DB-free scripts: infra only; DB-related, unclassified, entry-guard: infra + db;
// a script test runs in one job only). Nothing is read back from ci-changes.sh.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, normalize, posix } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = join(root, '.github/scripts/ci-changes.sh');
const S = '.github/scripts/';

function runRaw(files, env = { EVENT_NAME: 'pull_request' }) {
  const r = spawnSync('bash', [script, '--stdin'], {
    input: files.map((f) => `${f}\0`).join(''),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(r.status, 0, r.stderr);
  return { out: Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('='))), err: r.stderr };
}
const run = (files, env) => runRaw(files, env).out;
const on = (o) => Object.keys(o).filter((k) => o[k] === 'true' && k !== 'all' && k !== 'docs_only').sort();
const ALL = ['db', 'e2e', 'e2e_live', 'engine', 'infra', 'test'];

// ---- the classification, written out ----
const BUS = ['bus-policy.mjs', 'bus-policy.test.mjs', 'bus-policy-cli.test.mjs', 'bus-allowlist.mjs', 'bus-allowlist.test.mjs'].map((n) => S + n);
const A_LIST = [
  // console deploy helpers
  'check-console-deploy-env.mjs', 'check-console-deploy-env.test.mjs', 'smoke-console.mjs', 'smoke-console.test.mjs',
  'rollback-console.mjs', 'rollback-console.test.mjs', 'strip-deploy-env.mjs', 'strip-deploy-env.test.mjs',
  'preflight-aws.mjs', 'preflight-aws.test.mjs', 'preflight-vars.mjs', 'preflight-vars.test.mjs',
  'check-config.mjs', 'check-config.test.mjs', 'central-params.mjs', 'central-params.test.mjs', 'config-schema.mjs',
  'warn-self-check.mjs', 'warn-self-check.test.mjs', 'warn-test-edits.mjs', 'warn-test-edits.test.mjs',
  'gate-ready-reset.test.mjs', 'harness-ci.test.mjs',
  'bootstrap_update_check.py', 'bundle_manifest.py', 'check_trust_principals.py', 'check_vercel_oidc_params.py', 'pr_risk.py',
  'pr_risk_check.sh',
  'rehearsal/aws.mjs', 'rehearsal/aws.test.mjs', 'rehearsal/lib.mjs', 'rehearsal/lib.test.mjs',
  'rehearsal/summary.mjs', 'rehearsal/summary.test.mjs', 'rehearsal/docs.test.mjs',
].map((n) => S + n);
const DB_RELATED = [
  'dev-roles.mjs', 'dev-roles.test.mjs', 'register-tick.mjs', 'register-tick.test.mjs', 'check-migration-drift.mjs', 'check-migration-drift.test.mjs',
  'preflight-db.mjs', 'preflight-db.test.mjs', 'mask-db-urls.mjs', 'mask-db-urls.test.mjs', 'pg-guard.mjs',
].map((n) => S + n);
const UNCLASSIFIED = [S + 'new-thing.mjs', S + 'bus-policy-extra.mjs', S + 'rehearsal/new.mjs', S + 'new.py', S + 'entry-guard.mjs', S + 'entry-guard.test.mjs'];

test('bus policy and allow list files alone turn on infra only', () => {
  for (const f of BUS) {
    const o = run([f]);
    assert.deepEqual(on(o), ['infra'], f);
    assert.equal(o.infra, 'true', f);
    assert.equal(o.db, 'false', f);
    assert.equal(o.all, 'false', f);
  }
});

test('files of the DB-free list alone turn on infra only (expected list is written in this test)', () => {
  assert.ok(A_LIST.length >= 30);
  for (const f of A_LIST) {
    assert.ok(existsSync(join(root, f)), `${f} is not a tracked file any more; fix the list`);
    assert.deepEqual(on(run([f])), ['infra'], f);
  }
});

test('each DB-related script file alone turns on db and infra', () => {
  assert.equal(DB_RELATED.length, 11);
  for (const f of DB_RELATED) {
    const o = run([f]);
    assert.equal(o.db, 'true', f);
    assert.equal(o.infra, 'true', f);
    assert.equal(o.all, 'false', f);
  }
});

test('check-migration-drift.mjs alone also turns on test (db/scripts/check.mjs imports it, npm test runs it)', () => {
  assert.ok(on(run([S + 'check-migration-drift.mjs'])).includes('test'));
});

test('unclassified new files, entry-guard.mjs and entry-guard.test.mjs alone turn on exactly db and infra', () => {
  for (const f of UNCLASSIFIED) assert.deepEqual(on(run([f])), ['db', 'infra'], f);
});

test('mixed changes', () => {
  assert.deepEqual(on(run([S + 'preflight-aws.mjs', S + 'dev-roles.mjs'])), ['db', 'infra']);
  assert.deepEqual(on(run([S + 'preflight-aws.mjs', S + 'entry-guard.mjs'])), ['db', 'infra']);
  // rename of a listed file to a name that is not in the table: old and new path are both judged
  assert.deepEqual(on(run([S + 'preflight-aws.mjs', S + 'preflight-aws-renamed.mjs'])), ['db', 'infra']);
  assert.deepEqual(on(run([S + 'preflight-aws.mjs', 'docs/DATA-MODEL.md'])), ['infra']);
  const o = run([S + 'preflight-aws.mjs', 'apps/console/src/app/page.tsx']);
  assert.equal(o.db, 'false');
  for (const j of ['test', 'e2e', 'e2e_live', 'infra']) assert.equal(o[j], 'true', j);
});

test('decision code, shared files and fail-safe cases still run everything', () => {
  for (const f of [S + 'ci-changes.sh', S + 'ci-changes.test.mjs', S + 'ci_base.py', S + 'deploy_gate.py', '.github/workflows/ci.yml', '.github/workflows/dev-db.yml']) {
    const o = run([f]);
    assert.deepEqual(on(o), ALL, f);
    assert.equal(o.all, 'true', f);
    assert.deepEqual(on(run([S + 'preflight-aws.mjs', f])), ALL, `with a listed file: ${f}`);
  }
  assert.deepEqual(on(run([])), ALL, 'empty list');
  assert.deepEqual(on(run(['somewhere/unmapped/file.txt'])), ALL, 'unmapped path');
  assert.deepEqual(on(run([S + 'preflight-aws.mjs'], { EVENT_NAME: 'workflow_dispatch' })), ALL, 'not a pull_request');
  const r = spawnSync('bash', [script], { encoding: 'utf8', env: { PATH: process.env.PATH, EVENT_NAME: 'pull_request', BASE_SHA: 'nope1', HEAD_SHA: 'nope2' }, cwd: root });
  const o = Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
  assert.deepEqual(on(o), ALL, 'git diff failure');
});

test('every tracked .github/scripts path gets one of four answers and never "unmapped path"', () => {
  const ls = spawnSync('git', ['ls-files', '-z', '--', '.github/scripts'], { cwd: root, encoding: 'utf8' });
  assert.equal(ls.status, 0, ls.stderr);
  const files = ls.stdout.split('\0').filter(Boolean);
  assert.ok(files.length >= 60, `only ${files.length} files`);
  const allowed = [['infra'], ['db', 'infra'], ['db', 'infra', 'test']].map((a) => a.join(','));
  for (const f of files) {
    const { out, err } = runRaw([f]);
    assert.ok(!err.includes('unmapped path'), `${f}: ${err}`);
    if (out.all === 'true') {
      assert.deepEqual(on(out), ALL, f);
    } else {
      assert.ok(allowed.includes(on(out).join(',')), `${f} -> ${on(out)}`);
    }
  }
});

// ---- ci.yml: who runs which script test ----
const ciText = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
const ciLines = ciText.split('\n');

function jobBlock(name) {
  const start = ciLines.findIndex((l) => l === `  ${name}:`);
  assert.ok(start >= 0, `job ${name} not found`);
  let end = start + 1;
  while (end < ciLines.length && !/^  [A-Za-z0-9_-]+:\s*$/.test(ciLines[end]) && !/^\S/.test(ciLines[end])) end++;
  return { start, lines: ciLines.slice(start, end) };
}
// The one `node --test` line of a job that runs .github/scripts tests: { index (in ciLines), tokens }
function scriptLine(job) {
  const b = jobBlock(job);
  const hits = b.lines.map((l, i) => [l, i]).filter(([l]) => /node --test\b/.test(l) && l.includes('.github/scripts/'));
  assert.equal(hits.length, 1, `${job}: expected one node --test line for .github/scripts, got ${hits.length}`);
  const [line, i] = hits[0];
  const tokens = line.slice(line.indexOf('node --test') + 'node --test'.length).trim().split(/\s+/).filter(Boolean);
  return { index: b.start + i, line, tokens };
}
function globToRegExp(g) {
  return new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');
}
function expand(token) {
  const dir = posix.dirname(token);
  const re = globToRegExp(posix.basename(token));
  const abs = join(root, dir);
  if (!existsSync(abs)) return [];
  return readdirSync(abs).filter((n) => re.test(n)).map((n) => posix.join(dir, n));
}
const lineFiles = (job) => scriptLine(job).tokens.flatMap(expand);

const scriptTests = [
  ...readdirSync(join(root, '.github/scripts')).filter((n) => n.endsWith('.test.mjs')).map((n) => S + n),
  ...readdirSync(join(root, '.github/scripts/rehearsal')).filter((n) => n.endsWith('.test.mjs')).map((n) => S + 'rehearsal/' + n),
].sort();

test('every .github/scripts test file is run by at least one of the infra and db jobs', () => {
  assert.ok(scriptTests.length >= 31, `${scriptTests.length}`);
  const run1 = new Set([...lineFiles('infra'), ...lineFiles('db')]);
  for (const f of scriptTests) assert.ok(run1.has(f), `${f} is in no node --test line of ci.yml`);
});

test('no .github/scripts test file is in both the infra and the db line', () => {
  const infra = new Set(lineFiles('infra'));
  const both = lineFiles('db').filter((f) => infra.has(f));
  assert.deepEqual(both, []);
});

test('the db line has exactly check-migration-drift, mask-db-urls and dev-roles; the other nine are in the infra line only', () => {
  const db = lineFiles('db').filter((f) => f.endsWith('.test.mjs')).sort();
  assert.deepEqual(db, [S + 'check-migration-drift.test.mjs', S + 'dev-roles.test.mjs', S + 'mask-db-urls.test.mjs']);
  const infra = new Set(lineFiles('infra'));
  const nine = ['register-tick', 'entry-guard', 'bus-allowlist', 'bus-policy', 'bus-policy-cli', 'check-console-deploy-env', 'smoke-console', 'rollback-console', 'strip-deploy-env']
    .map((n) => `${S}${n}.test.mjs`);
  for (const f of nine) {
    assert.ok(infra.has(f), `${f} is not in the infra line`);
    assert.ok(!db.includes(f), `${f} is in the db line`);
  }
});

test('every entry of the two node --test lines (globs too) matches at least one real file', () => {
  for (const job of ['infra', 'db']) {
    for (const t of scriptLine(job).tokens) {
      assert.ok(!t.startsWith('-'), `${job}: option ${t}`);
      assert.ok(expand(t).length >= 1, `${job}: ${t} matches no file`);
    }
  }
});

test('the two node --test lines have no filter option and their steps have no if: or continue-on-error', () => {
  for (const job of ['infra', 'db']) {
    const { index, line } = scriptLine(job);
    for (const opt of ['--test-name-pattern', '--test-skip-pattern', '--test-only']) assert.ok(!line.includes(opt), `${job}: ${opt}`);
    let s = index;
    while (s > 0 && !/^\s{6}- /.test(ciLines[s])) s--;
    let e = index + 1;
    while (e < ciLines.length && !/^\s{6}- /.test(ciLines[e]) && !/^  \S/.test(ciLines[e])) e++;
    for (const l of ciLines.slice(s, e)) {
      assert.ok(!/^\s+(- )?(if|continue-on-error)\s*:/.test(l), `${job}: ${l}`);
    }
  }
});

test('ci.yml header describes the .github/scripts exception', () => {
  const end = ciLines.findIndex((l) => l.startsWith('on:'));
  const header = ciLines.slice(0, end).join('\n');
  const rows = header.split('\n').filter((l) => l.includes('.github/scripts'));
  assert.ok(rows.length > 0, 'no .github/scripts row');
  assert.ok(!header.includes('both run the script tests'), 'old wording is still there');
  assert.match(header, /entry-guard/);
  assert.match(header, /unclassified|not classified|unmapped|not in the table|not listed/i);
  assert.match(header, /(only|exactly|just) (in )?(one|a single) job|one job only|a single job|single job/i);
  assert.match(header, /infra only|only infra|infra alone/i);
});

// ---- no skipped, todo or only tests ----
test('no .github/scripts test file skips, marks todo or restricts to .only', () => {
  const bad = [
    new RegExp(['test\\.sk', 'ip\\b'].join('')),
    new RegExp(['\\bsk', 'ip\\s*:'].join('')),
    new RegExp(['test\\.to', 'do\\b'].join('')),
    new RegExp(['\\bto', 'do\\s*:'].join('')),
    new RegExp(['\\.on', 'ly\\('].join('')),
  ];
  assert.ok(scriptTests.length >= 31);
  for (const f of scriptTests) {
    const text = readFileSync(join(root, f), 'utf8');
    for (const re of bad) assert.ok(!re.test(text), `${f} matches ${re}`);
  }
});

// ---- the scripts the db job uses stay in db ----
function importsOf(file) {
  const text = readFileSync(join(root, file), 'utf8');
  const found = new Set();
  for (const line of text.split('\n')) {
    if (!/\bfrom\s+['"]|\bimport\s*\(|\bimport\s+['"]|require\(|\bnew URL\(/.test(line)) continue;
    for (const m of line.matchAll(/['"`]([^'"`\n]+\.(?:mjs|js|py|sh))['"`]/g)) {
      let p = m[1];
      let resolved = null;
      if (p.includes(S)) resolved = p.slice(p.indexOf(S));
      else if (p.startsWith('./') || p.startsWith('../')) resolved = posix.normalize(posix.join(dirname(file), p));
      if (resolved && resolved.startsWith(S) && existsSync(join(root, resolved))) found.add(normalize(resolved));
    }
  }
  return [...found];
}
function closure(starts) {
  const seen = new Set();
  const todo = [...starts];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    if (/\.(mjs|js)$/.test(f)) todo.push(...importsOf(f));
  }
  return [...seen];
}

test('every .github/scripts file the db job uses (import closure) turns on db when it changes alone', () => {
  const starts = [S + 'dev-roles.mjs', S + 'check-migration-drift.mjs', S + 'check-migration-drift.test.mjs', S + 'mask-db-urls.test.mjs', S + 'dev-roles.test.mjs'];
  const files = closure(starts);
  for (const f of ['pg-guard.mjs', 'entry-guard.mjs', 'mask-db-urls.mjs']) assert.ok(files.includes(S + f), `${f} is not in the closure; the closure walk is broken`);
  for (const f of files) assert.equal(run([f]).db, 'true', f);
  for (const f of files) assert.ok(!A_LIST.includes(f), `${f} is used by the db job and must not be in the DB-free list`);
});

// ---- a test's own inputs: changing one alone runs a job that runs that test ----
const DB_LINE_TESTS = [
  'check-migration-drift', 'mask-db-urls', 'check-console-deploy-env', 'smoke-console', 'rollback-console', 'strip-deploy-env',
  'bus-allowlist', 'bus-policy', 'bus-policy-cli', 'register-tick', 'dev-roles', 'entry-guard',
].map((n) => `${S}${n}.test.mjs`);

function readPaths(testFile) {
  const text = readFileSync(join(root, testFile), 'utf8');
  const tracked = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).stdout.split('\0').filter(Boolean);
  const found = new Set();
  for (const line of text.split('\n')) {
    if (!/readFileSync|readdirSync|readText|existsSync|statSync|readFile\(|read\(|\bnew URL\(/.test(line)) continue;
    for (const m of line.matchAll(/['"`]([^'"`\n$]+)['"`]/g)) {
      let p = m[1];
      if (p.startsWith('./') || p.startsWith('../')) p = posix.normalize(posix.join(dirname(testFile), p));
      if (!/^(\.github|\.claude|db|docs|infra|packages|services|apps|config|tools)\//.test(p)) continue;
      if (tracked.includes(p)) found.add(p);
      else {
        const under = tracked.filter((t) => t.startsWith(p.endsWith('/') ? p : p + '/')).sort();
        if (under.length) found.add(under[0]);
      }
    }
  }
  return [...found].sort();
}

test('a path a db-line test reads, changed alone, turns on a job that runs that test', () => {
  const jobsOf = (f) => ['infra', 'db'].filter((j) => lineFiles(j).includes(f));
  let checked = 0;
  for (const t of DB_LINE_TESTS) {
    const jobs = jobsOf(t);
    assert.ok(jobs.length >= 1, `${t} runs in no job`);
    const paths = readPaths(t);
    for (const p of paths) {
      const o = run([p]);
      const ok = o.all === 'true' || jobs.some((j) => o[j] === 'true');
      assert.ok(ok, `${t} reads ${p}, but changing it turns on ${on(o)} and the test runs in ${jobs}`);
      checked++;
    }
  }
  assert.ok(checked >= 12, `only ${checked} paths found; the scan is broken`);
  // two examples from the plan
  assert.equal(run(['db/scripts/roles-expected.mjs']).db, 'true');
  assert.equal(run(['docs/GO-LIVE.md']).infra, 'true');
});
