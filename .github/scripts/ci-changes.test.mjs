// node --test .github/scripts/ci-changes.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

const script = fileURLToPath(new URL('./ci-changes.sh', import.meta.url));

function run(files, env = { EVENT_NAME: 'pull_request' }) {
  const r = spawnSync('bash', [script, '--stdin'], {
    input: files.map((f) => `${f}\0`).join(''),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
}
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
const on = (o) => Object.keys(o).filter((k) => o[k] === 'true' && k !== 'all' && k !== 'docs_only').sort();
const ALL = ['db', 'e2e', 'e2e_live', 'engine', 'infra', 'test'];

test('infra only: infra job only', () => {
  const o = run(['infra/test/test_templates.py', 'infra/test/fixtures/x.json']);
  assert.deepEqual(on(o), ['infra']);
  assert.equal(o.all, 'false');
});

test('infra/aws and the customer template also run engine (engine tests read them)', () => {
  assert.deepEqual(on(run(['infra/aws/central.yaml'])), ['engine', 'infra']);
  assert.deepEqual(on(run(['infra/aws/central-bootstrap.yaml'])), ['engine', 'infra']);
  assert.deepEqual(on(run(['infra/customer-stack/template.yaml'])), ['engine', 'infra']);
  assert.deepEqual(on(run(['infra/aws/deploy-role-policy.md'])), ['engine', 'infra']);
});

test('infra outside aws/customer-stack stays infra only', () => {
  assert.deepEqual(on(run(['infra/test/test_templates.py'])), ['infra']);
});

test('docs only: nothing runs', () => {
  const o = run(['docs/DATA-MODEL.md', 'README.md', 'docs/ui/x.png', '.claude/worktrees/agent-x/file.ts']);
  assert.deepEqual(on(o), []);
  assert.equal(o.docs_only, 'true');
});

test('the doc the infra tests read still runs infra', () => {
  assert.deepEqual(on(run(['docs/SETUP-PROD-DB.md'])), ['infra']);
});

test('console only: test, e2e, e2e_live', () => {
  assert.deepEqual(on(run(['apps/console/src/app/page.tsx'])), ['e2e', 'e2e_live', 'test']);
});

test('store-sql adds db', () => {
  assert.deepEqual(on(run(['packages/store-sql/src/x.ts'])), ['db', 'e2e', 'e2e_live', 'test']);
});

test('alarm-engine: engine and infra (infra tests read its sources)', () => {
  assert.deepEqual(on(run(['services/alarm-engine/src/alarm_engine/events.py'])), ['engine', 'infra']);
});

test('ingest: npm tests only', () => {
  assert.deepEqual(on(run(['services/ingest/src/index.ts'])), ['test']);
});

test('db migrations: db, engine, test, e2e_live but not mock e2e', () => {
  assert.deepEqual(on(run(['db/prisma/migrations/0002/migration.sql'])), ['db', 'e2e_live', 'engine', 'test']);
});

test('workflow, lockfile, tsconfig changes run everything', () => {
  for (const f of ['.github/workflows/ci.yml', 'package-lock.json', 'package.json', 'tsconfig.base.json', 'apps/console/tsconfig.json', '.github/scripts/ci-changes.sh', '.github/scripts/ci-changes.test.mjs', '.github/scripts/ci_base.py', '.github/scripts/deploy_gate.py']) {
    const o = run(['docs/a.md', f]);
    assert.deepEqual(on(o), ALL, f);
    assert.equal(o.all, 'true');
  }
});

test('register-tick.mjs runs infra and db; tick-cron-guards.test.mjs runs db; docs/API-CONTRACT.md runs db, engine, infra and test', () => {
  assert.deepEqual(on(run(['.github/scripts/register-tick.mjs'])), ['db', 'infra']);
  assert.deepEqual(on(run(['.github/scripts/register-tick.test.mjs'])), ['db', 'infra']);
  assert.ok(on(run(['db/scripts/tick-cron-guards.test.mjs'])).includes('db'));
  assert.deepEqual(on(run(['docs/API-CONTRACT.md'])), ['db', 'engine', 'infra', 'test']); // + infra: test_identity_secrets_422.py (#422)
});

test('empty diff runs everything (fail-safe)', () => {
  assert.deepEqual(on(run([])), ALL);
});

// [기존 기대 변경 #434] tools/docs-site/build.mjs used to be the unmapped example; it is now mapped to infra, so the
// fail-safe is shown with a path that is mapped nowhere.
test('unmapped path runs everything (fail-safe)', () => {
  assert.deepEqual(on(run(['newtopdir/x.txt'])), ALL);
});

test('workflow_dispatch and unknown events run everything', () => {
  for (const EVENT_NAME of ['workflow_dispatch', 'schedule', '']) {
    assert.deepEqual(on(run(['docs/a.md'], { EVENT_NAME })), ALL, EVENT_NAME);
  }
});

test('push uses the path table', () => {
  assert.deepEqual(on(run(['infra/aws/central.yaml'], { EVENT_NAME: 'push', BASE_SHA: 'aa', HEAD_SHA: 'bb' })), ['engine', 'infra']);
});

test('push without a previous commit runs everything', () => {
  for (const BASE_SHA of ['', '0000000000000000000000000000000000000000']) {
    assert.deepEqual(on(run(['docs/a.md'], { EVENT_NAME: 'push', BASE_SHA, HEAD_SHA: 'bb' })), ALL, BASE_SHA);
  }
});

test('git diff failure runs everything', () => {
  const r = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, EVENT_NAME: 'pull_request', BASE_SHA: 'deadbeef', HEAD_SHA: 'cafebabe' },
  });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^all=true$/m);
});

// [기존 기대 변경 #434] the harness files below are now mapped to infra only; new .claude paths stay unmapped (next test).
test('known .claude harness files turn on infra only', () => {
  for (const f of ['.claude/agents/backend.md', '.claude/hooks/guard.mjs', '.claude/settings.json', '.claude/skills/spec-check/SKILL.md', '.claude/tools/mutate.mjs', '.claude/workflows/dev-process.js']) {
    const o = run([f]);
    assert.deepEqual(on(o), ['infra'], f);
    assert.equal(o.all, 'false', f);
  }
});

test('markdown inside an area follows the area rule', () => {
  assert.deepEqual(on(run(['infra/aws/deploy-role-policy.md'])), ['engine', 'infra']);
  assert.deepEqual(on(run(['services/alarm-engine/README.md'])), ['engine', 'infra']);
  assert.deepEqual(on(run(['apps/console/README.md'])), ['e2e', 'e2e_live', 'test']);
  assert.deepEqual(on(run(['docs/specs/alarm-rules.md'])), ['engine']);
  assert.deepEqual(on(run(['packages/api/test/fixtures/offboard-account.command.json'])), ['e2e', 'e2e_live', 'engine', 'test']);
  assert.deepEqual(on(run(['tools/vercel-cli/package-lock.json'])), ['infra']);
});

// Real git: a rename out of a watched folder into docs/ must still run the old area; so must a delete.
function repoWith(change) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-changes-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  mkdirSync(join(dir, 'infra/aws'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'infra/aws/central.yaml'), 'Resources: {}\n'.repeat(20));
  writeFileSync(join(dir, 'README.md'), 'x\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  change(dir, git);
  git('add', '-A'); git('commit', '-q', '-m', 'change');
  const head = git('rev-parse', 'HEAD');
  const r = spawnSync('bash', [script], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, EVENT_NAME: 'pull_request', BASE_SHA: base, HEAD_SHA: head } });
  assert.equal(r.status, 0, r.stderr);
  return Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
}

test('rename from infra/ to docs/ still runs infra (old path is judged)', () => {
  const o = repoWith((dir, git) => git('mv', 'infra/aws/central.yaml', 'docs/central.yaml'));
  assert.deepEqual(on(o), ['engine', 'infra']);
});

test('delete of an infra file runs infra', () => {
  const o = repoWith((dir, git) => git('rm', '-q', 'infra/aws/central.yaml'));
  assert.deepEqual(on(o), ['engine', 'infra']);
});

test('docs-only change in real git runs nothing', () => {
  const o = repoWith((dir) => writeFileSync(join(dir, 'README.md'), 'y\n'));
  assert.deepEqual(on(o), []);
});

// Every docs/ path a test reads must turn on the job that runs that test.
test('docs/ paths read by tests turn on the right job', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const areas = [ // [test folder, job that runs it]
    ['infra/test', 'infra'],
    ['services/alarm-engine/tests', 'engine'],
    ['services/ingest/test', 'test'],
    ['packages', 'test'],
    ['apps/console/src', 'test'],
    ['.github/scripts', 'infra'], // the script tests (check-config.test.mjs reads docs/SETUP-VERCEL.md and docs/CONFIG-VARIABLES.md)
    ['db/scripts', 'test'], // db/package.json `test` (demo-data tests) runs in the npm test job
  ];
  const walk = (d) => readdirSync(d).flatMap((n) => {
    if (n === 'node_modules' || n === '.next' || n === '__pycache__') return [];
    const f = join(d, n);
    return statSync(f).isDirectory() ? walk(f) : [f];
  });
  const readsFile = /read_text|read_bytes|open\(|readFileSync|Path\(|parents\[|new URL\(|\bread\(|\bREPO\b|\bROOT\b/;
  const found = [];
  for (const [dir, job] of areas) {
    for (const f of walk(join(root, dir))) {
      if (!/\.(py|ts|tsx|mjs)$/.test(f)) continue;
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (!readsFile.test(line)) continue;
        // also the root files tests read (CLAUDE.md, .gitignore), e.g. REPO / "CLAUDE.md"
        const docsM = line.match(/docs\/[\w./-]+\.\w+/);
        const partsM = line.match(/"docs"((?:\s*\/\s*"[\w.-]+")+)/);
        const rootM = line.match(/\/\s*"(CLAUDE\.md|\.gitignore)"/); // REPO / "CLAUDE.md"
        let path;
        if (docsM) path = docsM[0];
        else if (partsM) path = 'docs' + [...partsM[1].matchAll(/"([\w.-]+)"/g)].map((x) => '/' + x[1]).join('');
        else if (rootM) path = rootM[1];
        else continue;
        found.push([relative(root, f), path, job]);
      }
    }
  }
  assert.ok(found.length >= 1, 'the grep must find at least docs/specs/alarm-rules.md');
  for (const [file, path, job] of found) {
    assert.ok(on(run([path])).includes(job), `${path} (read by ${file}) must turn on ${job}`);
  }
});

test('push range: linear runs the table, force push runs everything', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-push-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const runPush = (BASE_SHA, HEAD_SHA) => {
    const r = spawnSync('bash', [script], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, EVENT_NAME: 'push', BASE_SHA, HEAD_SHA } });
    assert.equal(r.status, 0, r.stderr);
    return Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
  };
  git('init', '-q', '-b', 'main');
  mkdirSync(join(dir, 'infra'), { recursive: true });
  writeFileSync(join(dir, 'README.md'), 'x\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(dir, 'infra/a.yaml'), 'a\n');
  git('add', '-A'); git('commit', '-q', '-m', 'one');
  const one = git('rev-parse', 'HEAD');
  assert.deepEqual(on(runPush(base, one)), ['infra']);
  git('checkout', '-q', base);
  writeFileSync(join(dir, 'README.md'), 'y\n');
  git('commit', '-qam', 'other');
  const other = git('rev-parse', 'HEAD');
  assert.deepEqual(on(runPush(one, other)), ALL);
});

// #252: the outer check once piped the answer into `grep -q` under pipefail; when grep exited before printf had written
// everything, a correct answer was thrown away and every job ran. A grep that exits at once makes that race likely
// (about 1 in 4 with the old code), so 60 runs make the old code fail with near certainty. The script must not need grep here.
test('a complete answer is never discarded because a helper exits early (#252)', () => {
  const shim = mkdtempSync(join(tmpdir(), 'ci-shim-'));
  writeFileSync(join(shim, 'grep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  for (let i = 0; i < 60; i++) {
    const r = spawnSync('bash', [script, '--stdin'], {
      input: 'apps/console/src/app/page.tsx\0',
      encoding: 'utf8',
      env: { PATH: `${shim}:${process.env.PATH}`, EVENT_NAME: 'pull_request' },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '', `run ${i}: ${r.stderr}`);
    const o = Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
    assert.deepEqual(on(o), ['e2e', 'e2e_live', 'test'], `run ${i}`);
  }
});

// Docs and root files that tests read (found by grepping the tests; see the guard test above).
test('docs and root files read by tests turn on the jobs that run those tests', () => {
  assert.deepEqual(on(run(['docs/SETUP-SUPABASE.md'])), ['test']);          // db/scripts/demo-data.test.mjs (npm test)
  assert.deepEqual(on(run(['docs/GO-LIVE.md'])), ['infra', 'test']);        // infra tests + demo-data.test.mjs
  assert.deepEqual(on(run(['docs/decisions/DECISIONS.md'])), ['infra']);    // test_replica_check.py, test_pr_risk.py
  assert.deepEqual(on(run(['docs/API-CONTRACT.md'])), ['db', 'engine', 'infra', 'test']); // test_periodic_sync_repo_checks.py, db/scripts/test-tick-cron.mjs (test:db), infra/test/test_identity_secrets_422.py
  assert.deepEqual(on(run(['CLAUDE.md'])), ['infra']);                      // test_pr_risk.py
  assert.deepEqual(on(run(['.gitignore'])), ['infra']);                     // test_rehearsal_harness.py
});

test('docs that no test reads still run nothing', () => {
  const o = run(['docs/DATA-MODEL.md', 'docs/ui/x.md', 'README.md']);
  assert.deepEqual(on(o), []);
  assert.equal(o.docs_only, 'true');
});

// The preflight-db tests read packages/core sources as text, so a change there must run the infra job (which runs them).
test('packages/core/src/tick.ts alone turns on infra', () => {
  assert.ok(on(run(['packages/core/src/tick.ts'])).includes('infra'));
});

test('packages/core/src/dbTls.ts alone turns on infra', () => {
  assert.ok(on(run(['packages/core/src/dbTls.ts'])).includes('infra'));
});

test('every packages/ path read by a .github/scripts/*.test.mjs turns on infra', () => {
  const dir = fileURLToPath(new URL('./', import.meta.url));
  const self = fileURLToPath(import.meta.url);
  const found = [];
  for (const n of readdirSync(dir).filter((x) => x.endsWith('.test.mjs'))) {
    const f = join(dir, n);
    if (f === self) continue;
    for (const m of readFileSync(f, 'utf8').matchAll(/\bpackages\/[\w./-]+\.\w+/g)) found.push([n, m[0]]);
  }
  assert.ok(found.some(([, p]) => p === 'packages/core/src/tick.ts'), 'preflight-db.test.mjs reads tick.ts');
  assert.ok(found.some(([, p]) => p === 'packages/core/src/dbTls.ts'), 'preflight-db.test.mjs reads dbTls.ts');
  for (const [n, p] of found) assert.ok(on(run([p])).includes('infra'), `${p} (read by ${n}) must turn on infra`);
});

// #394: the harness hook tests (tools/claude-next/test) run in the infra job, so a harness change must turn it on.
test('PoC tooling alone runs infra, while combined changes keep their other checks', () => {
  for (const name of ['check.mjs', 'check.test.mjs', 'database.mjs']) {
    assert.deepEqual(on(run(['tools/poc/' + name])), ['infra']);
  }
  assert.deepEqual(on(run(['tools/poc/check.mjs', 'apps/console/src/app/page.tsx'])),
    ['e2e', 'e2e_live', 'infra', 'test']);
});

test('tools/claude-next turns on infra only (the infra job runs the hook tests)', () => {
  assert.deepEqual(on(run(['tools/claude-next/hooks/guard.mjs'])), ['infra']);
  assert.deepEqual(on(run(['tools/claude-next/test/hooks.test.mjs'])), ['infra']);
  assert.deepEqual(on(run(['tools/claude-next/README.md'])), ['infra']);
  assert.deepEqual(on(run(['tools/claude-next/apply.sh'])), ['infra']);
});

test('.claude/hooks and .claude/tools changes include infra (they run everything: unmapped)', () => {
  for (const f of ['.claude/hooks/guard.mjs', '.claude/hooks/readonly-bash.mjs', '.claude/tools/mutate.mjs']) {
    assert.ok(on(run([f])).includes('infra'), f);
  }
});

// #422: infra/test/test_identity_secrets_422.py reads these docs, so a change to any of them must run the infra job.
test('docs read by test_identity_secrets_422.py run the infra job', () => {
  assert.deepEqual(on(run(['docs/SETUP-GOOGLE-SSO.md'])), ['infra']);
  assert.deepEqual(on(run(['docs/API-CONTRACT.md'])), ['db', 'engine', 'infra', 'test']);
  for (const f of ['docs/GO-LIVE.md', 'docs/CONFIG-VARIABLES.md', 'docs/SETUP-VERCEL.md', 'docs/qa/rehearsal-e2e.md']) {
    assert.ok(on(run([f])).includes('infra'), f);
  }
});

// #434: paths that used to fall into the unmapped fail-safe but have a known owner.
test('services/monitor files turn on db, infra and test', () => {
  for (const f of ['services/monitor/src/repo.ts', 'services/monitor/test/pg/monitor.pg.test.ts', 'services/monitor/README.md', 'services/monitor/package.json']) {
    const o = run([f]);
    assert.deepEqual(on(o), ['db', 'infra', 'test'], f);
    assert.equal(o.all, 'false', f);
  }
});

test('services/monitor/tsconfig.json is a shared file: everything runs (shared rule wins)', () => {
  const { out, err } = runRaw(['services/monitor/tsconfig.json']);
  assert.match(err, /shared file changed/);
  assert.equal(out.all, 'true');
});

test('tools/docs-site files turn on infra only', () => {
  for (const f of ['tools/docs-site/build.mjs', 'tools/docs-site/package-lock.json']) {
    assert.deepEqual(on(run([f])), ['infra'], f);
  }
});

test('.github CODEOWNERS, dependabot and PR template turn on infra only', () => {
  for (const f of ['.github/CODEOWNERS', '.github/dependabot.yml', '.github/pull_request_template.md']) {
    assert.deepEqual(on(run([f])), ['infra'], f);
  }
});

test('.claude/worktrees stays ignored: nothing runs, docs_only', () => {
  const o = run(['.claude/worktrees/x/README.md']);
  assert.deepEqual(on(o), []);
  assert.equal(o.docs_only, 'true');
});

test('new .claude paths stay unmapped: everything runs', () => {
  for (const f of ['.claude/newdir/x.md', '.claude/settings.local.json']) {
    const o = run([f]);
    assert.equal(o.all, 'true', f);
    assert.deepEqual(on(o), ALL, f);
  }
});

test('a new top-level directory reports exactly one unmapped line and runs everything', () => {
  const { out, err } = runRaw(['newtopdir/x.txt']);
  assert.equal(err, 'ci-changes: unmapped path: newtopdir/x.txt -> running everything\n');
  assert.equal(out.all, 'true');
  assert.deepEqual(on(out), ALL);
});

test('a new root file is unmapped: everything runs', () => {
  const { out, err } = runRaw(['newrootfile.txt']);
  assert.match(err, /unmapped path: newrootfile\.txt/);
  assert.equal(out.all, 'true');
});

// Every tracked path must be judged: either a shared file (runs everything on purpose) or mapped. Shared files are found
// by peeling them off one at a time from the stderr message, so the test does not copy the rule list.
test('every tracked path is either shared or mapped (no unmapped fail-safe)', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const ls = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  assert.equal(ls.status, 0, ls.stderr);
  let rest = ls.stdout.split('\0').filter(Boolean);
  const shared = [];
  const unmapped = [];
  const limit = rest.length;
  for (let i = 0; i < limit; i++) {
    const { err } = runRaw(rest);
    const m = err.match(/shared file changed: (.+) -> running everything\n/) || err.match(/unmapped path: (.+) -> running everything\n/);
    if (!m) break;
    (err.includes('shared file changed') ? shared : unmapped).push(m[1]);
    rest = rest.filter((f) => f !== m[1]);
  }
  assert.deepEqual(unmapped, [], 'tracked paths that match no rule');
  assert.ok(rest.length > 0);
  assert.ok(shared.includes('.github/workflows/ci.yml'), 'ci.yml is shared');
  assert.ok(shared.includes('package.json'), 'package.json is shared');
  const { out, err } = runRaw(rest);
  assert.equal(out.all, 'false');
  assert.ok(!err.includes('running everything'), err);
});
