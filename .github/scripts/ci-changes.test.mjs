// node --test .github/scripts/ci-changes.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, relative } from 'node:path';

const script = fileURLToPath(new URL('./ci-changes.sh', import.meta.url));

// `scr` lets the mutation tests (end of this file) run the same cases against a damaged copy of the script.
function run(files, env = { EVENT_NAME: 'pull_request' }, scr = script) {
  const r = spawnSync('bash', [scr, '--stdin'], {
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

// [기존 기대 변경 #455] docs/** and root README.md used to run nothing; they now run infra (tests scan them, see the C cases below).
// [기존 기대 변경 #460] .env.example now runs infra (the trust_anchor scan reads it). What still runs nothing: .claude/worktrees/**.
test('no-CI paths only: nothing runs', () => {
  const o = run(['.claude/worktrees/agent-x/file.ts']);
  assert.deepEqual(on(o), []);
  assert.equal(o.docs_only, 'true');
});

test('the doc the infra tests read still runs infra', () => {
  assert.deepEqual(on(run(['docs/SETUP-PROD-DB.md'])), ['infra']);
});

test('console only: test, e2e, e2e_live', () => {
  assert.deepEqual(on(run(['apps/console/src/app/page.tsx'])), ['e2e', 'e2e_live', 'test']);
});

// [기존 기대 변경 #455] + infra (infra tests read packages sources; see the B cases below)
test('store-sql adds db', () => {
  assert.deepEqual(on(run(['packages/store-sql/src/x.ts'])), ['db', 'e2e', 'e2e_live', 'infra', 'test']);
});

test('alarm-engine: engine and infra (infra tests read its sources)', () => {
  assert.deepEqual(on(run(['services/alarm-engine/src/alarm_engine/events.py'])), ['engine', 'infra']);
});

// [기존 기대 변경 #455] was ['test'] only: infra and db tests read services/ingest sources (A and B cases below)
test('ingest: test, db, infra', () => {
  assert.deepEqual(on(run(['services/ingest/src/index.ts'])), ['db', 'infra', 'test']);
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
  // [기존 기대 변경 #455] README.md inside an area also runs infra (the repo-wide .md scans of infra/test); the e2e values are unchanged
  assert.deepEqual(on(run(['apps/console/README.md'])), ['e2e', 'e2e_live', 'infra', 'test']);
  // [기존 기대 변경 #455] was ['engine']: + infra (the repo-wide docs scans of infra/test, C cases below)
  assert.deepEqual(on(run(['docs/specs/alarm-rules.md'])), ['engine', 'infra']);
  // [기존 기대 변경 #455] was ['e2e', 'e2e_live', 'engine', 'test']: + db, infra (packages/api rule, B cases; *.command.json fixture rule below)
  assert.deepEqual(on(run(['packages/api/test/fixtures/offboard-account.command.json'])), ['db', 'e2e', 'e2e_live', 'engine', 'infra', 'test']);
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

// [기존 기대 변경 #455] the file was README.md (now infra). [기존 기대 변경 #460] .env.example left this case (now infra, below);
// .claude/worktrees/** is the no-CI path left.
test('no-CI paths in real git run nothing', () => {
  const o = repoWith((dir) => {
    mkdirSync(join(dir, '.claude/worktrees/x'), { recursive: true });
    writeFileSync(join(dir, '.claude/worktrees/x/README.md'), 'y\n');
  });
  assert.deepEqual(on(o), []);
  assert.equal(o.docs_only, 'true');
});

test('a .env.example change alone in real git runs infra only', () => {
  const o = repoWith((dir) => writeFileSync(join(dir, '.env.example'), 'y\n'));
  assert.deepEqual(on(o), ['infra']);
  assert.equal(o.docs_only, 'false');
});

test('a README.md change in real git runs infra', () => {
  const o = repoWith((dir) => writeFileSync(join(dir, 'README.md'), 'y\n'));
  assert.deepEqual(on(o), ['infra']);
  assert.equal(o.docs_only, 'false');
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
  assert.deepEqual(on(run(['docs/SETUP-SUPABASE.md'])), ['infra', 'test']);  // [기존 기대 변경 #455] + infra; db/scripts/demo-data.test.mjs (npm test)
  assert.deepEqual(on(run(['docs/GO-LIVE.md'])), ['infra', 'test']);        // infra tests + demo-data.test.mjs
  assert.deepEqual(on(run(['docs/decisions/DECISIONS.md'])), ['infra']);    // test_replica_check.py, test_pr_risk.py
  assert.deepEqual(on(run(['docs/API-CONTRACT.md'])), ['db', 'engine', 'infra', 'test']); // test_periodic_sync_repo_checks.py, db/scripts/test-tick-cron.mjs (test:db), infra/test/test_identity_secrets_422.py
  assert.deepEqual(on(run(['CLAUDE.md'])), ['infra']);                      // test_pr_risk.py
  assert.deepEqual(on(run(['.gitignore'])), ['infra']);                     // test_rehearsal_harness.py
});

// [기존 기대 변경 #455] was "docs that no test reads still run nothing". Repo-wide scans (identity_secrets, bus_allowlist, trust_anchor) read every
// doc, so the C cases below say [infra] and docs_only=false.
test('docs that only the repo-wide scans read run infra only', () => {
  const o = run(['docs/DATA-MODEL.md', 'docs/ui/x.md', 'README.md']);
  assert.deepEqual(on(o), ['infra']);
  assert.equal(o.docs_only, 'false');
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

// [기존 기대 변경 #460] .env.example was ignored like .claude/worktrees; infra/test/test_trust_anchor_docs_135.py reads it.
test('.env.example alone runs infra only, not docs_only', () => {
  const o = run(['.env.example']);
  assert.deepEqual(on(o), ['infra']);
  assert.equal(o.docs_only, 'false');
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

// =====================================================================================================================
// #455: the table must follow what the tests actually read. Expected values below come from the acceptance criteria and from
// reading the tests (what each test file touches and which ci.yml job runs it), not from running ci-changes.sh.
// =====================================================================================================================
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SELF = '.github/scripts/ci-changes.test.mjs';
const trackedFiles = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).stdout.split('\0').filter(Boolean);
assert.ok(trackedFiles.length > 500, 'git ls-files found too few files');
const readTracked = (f) => readFileSync(join(ROOT, f), 'utf8');

const jobsCache = new Map();
function jobsOf(path) { // [on(output), all] for one changed path (cached; many checks ask about the same path)
  if (!jobsCache.has(path)) { const o = run([path]); jobsCache.set(path, { on: on(o), all: o.all === 'true' }); }
  return jobsCache.get(path);
}
const covers = (path, jobs) => { const j = jobsOf(path); return j.all || jobs.some((x) => j.on.includes(x)); };

// ---- fixed cases: [name, files, expected jobs | 'ALL', docs_only] --------------------------------------------------------
const CASES = [
  // A: infra tests read these two ingest sources as text (test_central_ingest_rejected_alarm.py)
  ['A eventbridge.ts', ['services/ingest/src/eventbridge.ts'], ['db', 'infra', 'test']],
  ['A lambda/runtime.ts', ['services/ingest/src/lambda/runtime.ts'], ['db', 'infra', 'test']],
  // B: packages and ingest
  ['B core', ['packages/core/src/x.ts'], ['db', 'e2e', 'e2e_live', 'infra', 'test']],
  ['B api', ['packages/api/src/x.ts'], ['db', 'e2e', 'e2e_live', 'infra', 'test']],
  ['B store-sql', ['packages/store-sql/src/x.ts'], ['db', 'e2e', 'e2e_live', 'infra', 'test']],
  ['B ingest index', ['services/ingest/src/index.ts'], ['db', 'infra', 'test']],
  // C: docs and root README
  ['C DATA-MODEL', ['docs/DATA-MODEL.md'], ['infra'], false],
  ['C specs/x.md', ['docs/specs/x.md'], ['infra'], false],
  ['C ui/x.png', ['docs/ui/x.png'], ['infra'], false],
  ['C ui/x.json', ['docs/ui/x.json'], ['infra'], false],
  ['C x.html', ['docs/x.html'], ['infra'], false],
  ['C README', ['README.md'], ['infra'], false],
  ['C alarm-rules', ['docs/specs/alarm-rules.md'], ['engine', 'infra']],
  ['C SETUP-SUPABASE', ['docs/SETUP-SUPABASE.md'], ['infra', 'test']],
  // [기존 기대 변경 #460] .env.example: was [] / docs_only
  ['D .env.example', ['.env.example'], ['infra'], false],
  // no-CI paths
  ['D worktrees', ['.claude/worktrees/x/README.md'], [], true],
  // E: rehearsal lib.test.mjs reads these as text
  ['E businessHours', ['packages/core/src/businessHours.ts'], ['db', 'e2e', 'e2e_live', 'infra', 'test']],
  ['E koreanHolidays', ['packages/core/src/koreanHolidays.ts'], ['db', 'e2e', 'e2e_live', 'infra', 'test']],
  // F: db/scripts/demo-data.test.mjs (job test) reads test_central_alerts.py as text; the other infra tests only run in infra
  ['F test_central_alerts', ['infra/test/test_central_alerts.py'], ['infra', 'test']],
  ['F other infra test', ['infra/test/test_templates.py'], ['infra']],
  ['F other infra test 2', ['infra/test/zz.py'], ['infra']],
  ['F infra fixture', ['infra/test/fixtures/x.json'], ['infra']],
  // dynamic reads: packages/api sqs-command-publisher.test.ts builds `../../../services/alarm-engine/tests/fixtures/${name}.command.json`,
  // test_command_contract.py builds .../packages/api/test/fixtures/{name}.command.json
  ...['stop-monitoring', 'set-monitoring-tag', 'offboard-account'].flatMap((n) => [
    [`dyn engine fixture ${n}`, [`services/alarm-engine/tests/fixtures/${n}.command.json`], ['engine', 'infra', 'test']],
    [`dyn api fixture ${n}`, [`packages/api/test/fixtures/${n}.command.json`], ['db', 'e2e', 'e2e_live', 'engine', 'infra', 'test']],
  ]),
  // e2e and e2e_live values are what they were before
  ['console page', ['apps/console/src/app/page.tsx'], ['e2e', 'e2e_live', 'test']],
  ['design-system', ['packages/design-system/src/x.ts'], ['e2e', 'e2e_live', 'test']],
  ['console README', ['apps/console/README.md'], ['e2e', 'e2e_live', 'infra', 'test']],
  // fail-safe
  ['fail-safe empty', [], 'ALL'],
  ['fail-safe unmapped', ['newtopdir/x.txt'], 'ALL'],
  ['fail-safe ci.yml', ['.github/workflows/ci.yml'], 'ALL'],
  ['fail-safe package.json', ['package.json'], 'ALL'],
  ['fail-safe tsconfig', ['tsconfig.base.json'], 'ALL'],
  ['fail-safe nested tsconfig', ['apps/console/tsconfig.json'], 'ALL'],
];

function caseFailures(scr) {
  const bad = [];
  for (const [name, files, want, docsOnly] of CASES) {
    const o = run(files, { EVENT_NAME: 'pull_request' }, scr);
    const got = on(o);
    const wantJobs = want === 'ALL' ? ALL : want;
    if (got.join() !== wantJobs.join()) bad.push(`${name}: want [${wantJobs}] got [${got}]`);
    else if (want === 'ALL' ? o.all !== 'true' : o.all !== 'false') bad.push(`${name}: all=${o.all}`);
    else if (docsOnly !== undefined && o.docs_only !== String(docsOnly)) bad.push(`${name}: docs_only=${o.docs_only}`);
  }
  return bad;
}

test('A, B, C, D, E, F and dynamic-read cases (and e2e values, fail-safe) give the Job sets the criteria name', () => {
  assert.deepEqual(caseFailures(script), []);
});

// Each case on its own is a real `pull_request` diff too: the same answer through real git.
test('the A and F cases also hold for a real git diff', () => {
  const o = repoWith((dir) => {
    mkdirSync(join(dir, 'services/ingest/src/lambda'), { recursive: true });
    writeFileSync(join(dir, 'services/ingest/src/eventbridge.ts'), 'x\n');
    writeFileSync(join(dir, 'services/ingest/src/lambda/runtime.ts'), 'x\n');
  });
  assert.deepEqual(on(o), ['db', 'infra', 'test']);
  assert.equal(o.all, 'false');
});

// A specific rule must never run less than the general rule of its area: when a test reads one file, that file's job set has to
// include what a change anywhere else in the area already runs (a specific rule once dropped infra from its area; #434, #455).
test('every specific rule runs at least what the general rule of its area runs', () => {
  const pairs = [
    ['packages/core/src/tick.ts', 'packages/core/src/zz.ts'],
    ['packages/core/src/dbTls.ts', 'packages/core/src/zz.ts'],
    ['packages/core/src/businessHours.ts', 'packages/core/src/zz.ts'],
    ['packages/core/src/koreanHolidays.ts', 'packages/core/src/zz.ts'],
    ['infra/test/test_central_alerts.py', 'infra/test/zz.py'],
    ['packages/api/test/fixtures/offboard-account.command.json', 'packages/api/src/zz.ts'],
    ['packages/api/test/fixtures/stop-monitoring.command.json', 'packages/api/src/zz.ts'],
    ['packages/api/test/fixtures/set-monitoring-tag.command.json', 'packages/api/src/zz.ts'],
    ['services/alarm-engine/tests/fixtures/offboard-account.command.json', 'services/alarm-engine/src/zz.py'],
    ['services/alarm-engine/tests/fixtures/stop-monitoring.command.json', 'services/alarm-engine/src/zz.py'],
    ['services/alarm-engine/tests/fixtures/set-monitoring-tag.command.json', 'services/alarm-engine/src/zz.py'],
    ['services/ingest/src/eventbridge.ts', 'services/ingest/src/zz.ts'],
    ['services/ingest/src/lambda/runtime.ts', 'services/ingest/src/zz.ts'],
    ...['docs/specs/alarm-rules.md', 'docs/SETUP-PROD-DB.md', 'docs/GO-LIVE.md', 'docs/SETUP-SUPABASE.md', 'docs/decisions/DECISIONS.md',
      'docs/qa/rehearsal-e2e.md', 'docs/API-CONTRACT.md', 'docs/SETUP-GOOGLE-SSO.md', 'docs/SETUP-VERCEL.md', 'docs/CONFIG-VARIABLES.md'].map((d) => [d, 'docs/zz.md']),
  ];
  for (const [specific, general] of pairs) {
    const s = jobsOf(specific); const g = jobsOf(general);
    const sOn = s.all ? ALL : s.on; const gOn = g.all ? ALL : g.on;
    assert.ok(gOn.length > 0, `${general}: the general rule must run something`);
    for (const j of gOn) assert.ok(sOn.includes(j), `${specific} runs [${sOn}] but ${general} runs ${j}`);
  }
});

// ---- ci.yml: which job runs which test file -------------------------------------------------------------------------------
const JOB_FLAG = { test: 'test', e2e: 'e2e', 'e2e-live': 'e2e_live', engine: 'engine', db: 'db', infra: 'infra' };

function ciCommandLines(text) { // [{ flag, line }] for every non-comment line inside one of the six jobs
  const out = [];
  let flag = null; let inJobs = false;
  for (const raw of text.split('\n')) {
    if (/^jobs:\s*$/.test(raw)) { inJobs = true; continue; }
    if (!inJobs) continue;
    const m = raw.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (m) { flag = JOB_FLAG[m[1]] ?? null; continue; }
    if (!flag || /^\s*#/.test(raw)) continue;
    out.push({ flag, line: raw.replace(/^\s*(-\s+)?(run:\s*)?/, '') });
  }
  return out;
}
function globToRe(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { i++; if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { const j = g.indexOf('}', i); re += '(?:' + g.slice(i + 1, j).split(',').map((x) => x.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|') + ')'; i = j; }
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}
const expandGlob = (g) => { const re = globToRe(g.replace(/^\.\//, '')); return trackedFiles.filter((f) => re.test(f)); };
const stripCommandTail = (s) => s.split(/&&|\|\||;|\|/)[0].trim();

const workspaceDirs = (() => {
  const pkg = JSON.parse(readTracked('package.json'));
  return pkg.workspaces.flatMap((w) => (w.endsWith('/*') ? trackedFiles.filter((f) => f.startsWith(w.slice(0, -1)) && f.endsWith('/package.json') && f.split('/').length === 3).map((f) => f.slice(0, -'/package.json'.length)) : [w]));
})();
const pkgOf = (dir) => JSON.parse(readTracked(dir ? `${dir}/package.json` : 'package.json'));
function vitestFiles(dir, config) {
  const cfgPath = `${dir}/${config ?? 'vitest.config.ts'}`;
  let include = ['**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}']; let exclude = ['node_modules/**', 'dist/**'];
  if (trackedFiles.includes(cfgPath)) {
    const t = readTracked(cfgPath);
    const arr = (k) => { const m = t.match(new RegExp(`\\b${k}:\\s*\\[([^\\]]*)\\]`)); return m ? [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]) : null; };
    include = arr('include') ?? include; exclude = arr('exclude') ?? exclude;
  }
  const inc = include.map(globToRe); const exc = exclude.map(globToRe);
  return trackedFiles.filter((f) => f.startsWith(dir + '/')).map((f) => f.slice(dir.length + 1)).filter((r) => inc.some((re) => re.test(r)) && !exc.some((re) => re.test(r))).map((r) => `${dir}/${r}`);
}
// the test files an npm script runs. dir '' is the root package.json.
function npmScriptTests(name, dir, depth = 0) {
  const script = pkgOf(dir).scripts?.[name];
  if (!script || depth > 3) return [];
  const files = [];
  for (const part of script.split('&&').map((x) => x.trim())) {
    let m;
    if ((m = part.match(/^npm run (\S+) --workspaces\b/))) { for (const w of workspaceDirs) files.push(...npmScriptTests(m[1], w, depth + 1)); }
    else if ((m = part.match(/^vitest run(?:\s+-c\s+(\S+))?/))) files.push(...vitestFiles(dir, m[1]));
    else if ((m = part.match(/^node --test\s+(.*)$/))) for (const t of m[1].split(/\s+/).filter((x) => x && !x.startsWith('-'))) files.push(...expandGlob(dir ? `${dir}/${t}` : t));
    else if ((m = part.match(/^cd (\S+)$/))) { /* the next part runs there */ }
  }
  const cd = script.match(/\bcd (\S+) &&\s*python -m pytest/);
  if (cd) files.push(...trackedFiles.filter((f) => f.startsWith(cd[1].replace(/\/$/, '') + '/') && /(^|\/)test_[^/]*\.py$/.test(f)));
  return files;
}
const wsByName = (n) => workspaceDirs.find((d) => pkgOf(d).name === n);

// Map<test file, Set<job flag>>, taken from the run lines of ci.yml
function testJobMap(ciText) {
  const map = new Map();
  const add = (files, flag) => { for (const f of files) { if (!map.has(f)) map.set(f, new Set()); map.get(f).add(flag); } };
  for (const { flag, line } of ciCommandLines(ciText)) {
    let m;
    if ((m = line.match(/\bnode --test\b(.*)$/))) add(stripCommandTail(m[1]).split(/\s+/).filter((x) => x && !x.startsWith('-')).flatMap(expandGlob), flag);
    if ((m = line.match(/python -m unittest discover -s (\S+)/))) add(trackedFiles.filter((f) => f.startsWith(m[1].replace(/\/$/, '') + '/') && /(^|\/)test[^/]*\.py$/.test(f)), flag);
    if (/\bnpm test\b/.test(line)) add(npmScriptTests('test', ''), flag);
    for (const r of line.matchAll(/\bnpm run (test[\w:-]*)((?:\s+(?:-w\s+\S+|--workspaces|--if-present))*)/g)) {
      const w = r[2].match(/-w\s+(\S+)/);
      if (w) add(npmScriptTests(r[1], wsByName(w[1])), flag);
      else if (/--workspaces/.test(r[2])) add(workspaceDirs.flatMap((d) => npmScriptTests(r[1], d)), flag);
      else add(npmScriptTests(r[1], ''), flag);
    }
  }
  return map;
}

// the test files this check looks at (the areas the criteria name). ci-changes.test.mjs itself is a shared file (a change runs everything).
const isTargetTest = (f) => f !== SELF && (
  (/^infra\/test\/test_[^/]*\.py$/.test(f)) ||
  (/^services\/[^/]+\/tests?\//.test(f) && /(\.test\.(ts|tsx|mjs)|\/test_[^/]*\.py)$/.test(f)) ||
  (/^packages\/[^/]+\//.test(f) && /\.test\.(ts|tsx|mjs)$/.test(f)) ||
  (/^apps\/console\/src\//.test(f) && /\.test\.(ts|tsx)$/.test(f)) ||
  (/^\.github\/scripts\/(rehearsal\/)?[^/]*\.test\.mjs$/.test(f)) ||
  (/^db\/scripts\/(test-[^/]*\.mjs|[^/]*\.test\.mjs)$/.test(f)) ||
  (/^tools\/poc\/([^/]*\/)?[^/]*\.test\.mjs$/.test(f)) ||
  (/^tools\/claude-next\/test\/[^/]*\.test\.mjs$/.test(f)));
const targetTests = trackedFiles.filter(isTargetTest);
const sourcesOf = (files) => new Map(files.map((f) => [f, readTracked(f)]));
const jobMap = testJobMap(readTracked('.github/workflows/ci.yml'));
const jobsOfTest = (f) => [...(jobMap.get(f) ?? [])].sort();

test('every test file of the target folders is run by a ci.yml job (anchors included)', () => {
  assert.ok(targetTests.length >= 250, `only ${targetTests.length} test files found`);
  const none = targetTests.filter((f) => jobsOfTest(f).length === 0);
  assert.deepEqual(none, [], 'test files no ci.yml run line reaches');
  assert.deepEqual(jobsOfTest('.github/scripts/dev-roles.test.mjs'), ['db']);
  assert.deepEqual(jobsOfTest('infra/test/test_templates.py'), ['infra']);
  assert.deepEqual(jobsOfTest('db/scripts/demo-data.test.mjs'), ['test']);
  assert.deepEqual(jobsOfTest('db/scripts/test-roles.mjs'), ['db']);
  assert.deepEqual(jobsOfTest('.github/scripts/rehearsal/lib.test.mjs'), ['infra']);
  const engineTests = targetTests.filter((f) => /^services\/alarm-engine\/tests\/.*\.py$/.test(f));
  assert.ok(engineTests.length >= 15, `${engineTests.length}`);
  for (const f of engineTests) assert.deepEqual(jobsOfTest(f), ['engine'], f);
});

// ---- paths a test reads -------------------------------------------------------------------------------------------------
const AREA_PREFIX = /^(services|packages|docs|infra|db|apps|config|tools|\.github|\.claude|harness)\//;
const ROOT_FILES = ['CLAUDE.md', 'README.md', '.gitignore'];
const WILD = '\u0000';
const READS = /read_text|read_bytes|\bopen\(|readFileSync|readFile\b|existsSync|statSync|\bread\w*\(|\bPath\(|\.parents\[|new URL\(|\bREPO\b|\bROOT\b|\bjoin\(|\bresolve\(|\brootDir\b/;
const IMPORT_LINE = /^\s*(import\s|from\s+\S+\s+import\s|export\s.*\sfrom\s|(const|let|var)\s.*=\s*require\()/;

// string literals of a line: [{ start, end, text }] (text has ${...} and f-string {...} already replaced by a wildcard)
function literalsOf(line, wildcards) {
  const out = [];
  const re = /(?<![A-Za-z0-9_])([fFrRbBuU]{0,2})(["'`])((?:\\.|(?!\2).)*?)\2/g;
  for (const m of line.matchAll(re)) {
    let body = m[3];
    if (wildcards) {
      if (m[2] === '`') body = body.replace(/\$\{[^}]*\}/g, WILD);
      else if (/f/i.test(m[1])) body = body.replace(/\{[^{}]*\}/g, WILD);
    }
    out.push({ start: m.index, end: m.index + m[0].length, text: body });
  }
  return out;
}
// candidate repo paths of one line. A run of literals separated only by "," or "/" is joined too: read("services", "monitor", "README.md"),
// REPO / "docs" / "GO-LIVE.md", parents[3] / "packages" / "api" / f"{name}.json".
function pathCandidates(line, testFile, wildcards = true) {
  const lits = literalsOf(line, wildcards);
  const cands = lits.map((l) => l.text);
  for (let i = 0; i < lits.length; i++) {
    let j = i; const parts = [lits[i].text];
    while (j + 1 < lits.length && /^\s*[,/]\s*$/.test(line.slice(lits[j].end, lits[j + 1].start))) { j++; parts.push(lits[j].text); }
    if (parts.length > 1) cands.push(parts.join('/').replace(/\/{2,}/g, '/'));
  }
  const out = [];
  for (let p of cands) {
    if (/^\.{1,2}\//.test(p)) { p = posix.normalize(posix.join(posix.dirname(testFile), p)); if (p.startsWith('..')) continue; }
    const stripped = p.replace(new RegExp(`^${WILD}+/?`), '');
    if (stripped !== p && (AREA_PREFIX.test(stripped) || ROOT_FILES.includes(stripped))) p = stripped;
    if (AREA_PREFIX.test(p) || ROOT_FILES.includes(p)) out.push(p);
  }
  return out;
}
const patternToRe = (p) => new RegExp('^' + p.split(/[\u0000*]/).map((x) => x.replace(/[.+^${}()|[\]\\?]/g, '\\$&')).join('[^/]*') + '$');
// -> [[testFile, trackedPath]]
function collectReads(sources, { wildcards = true } = {}) {
  const pairs = new Map();
  for (const [file, text] of sources) {
    for (const line of text.split('\n')) {
      if (/^\s*(#|\/\/|\*|\/\*)/.test(line) || IMPORT_LINE.test(line) || !READS.test(line)) continue;
      for (const cand of pathCandidates(line, file, wildcards)) {
        const hasWild = /[\u0000*]/.test(cand);
        const re = patternToRe(cand);
        // A wildcard that lands next to the test itself (dev-roles.test.mjs: read(`.github/scripts/${f}`) for a few listed siblings) is not
        // expanded: which sibling script belongs to which job is the business of script-test-jobs.test.mjs, not a read of every file there.
        for (const t of trackedFiles) if ((hasWild || t === cand) && re.test(t) && t !== file && !(hasWild && posix.dirname(t) === posix.dirname(file))) pairs.set(`${file}\t${t}`, [file, t]);
      }
    }
  }
  return [...pairs.values()];
}
function readFailures(pairs, jobs = jobsOfTest) {
  const bad = [];
  for (const [test_, path] of pairs) {
    const mine = typeof jobs === 'function' ? jobs(test_) : jobs;
    if (!covers(path, mine)) bad.push(`${test_} reads ${path}: it runs [${jobsOf(path).all ? 'ALL' : jobsOf(path).on}], the test runs in [${mine}]`);
  }
  return bad;
}
function lowerBound(pairs) { // the dynamic-read pairs the criteria name, and the size of the list
  const has = (t, p) => pairs.some(([a, b]) => a === t && b === p);
  for (const n of ['stop-monitoring', 'set-monitoring-tag', 'offboard-account']) {
    assert.ok(has('packages/api/test/sqs-command-publisher.test.ts', `services/alarm-engine/tests/fixtures/${n}.command.json`), `sqs-command-publisher.test.ts must be seen reading the engine fixture ${n}`);
    assert.ok(has('services/alarm-engine/tests/test_command_contract.py', `packages/api/test/fixtures/${n}.command.json`), `test_command_contract.py must be seen reading the api fixture ${n}`);
  }
  return true;
}

const readSources = sourcesOf(targetTests);
const readPairs = collectReads(readSources);

test('the read scan finds the dynamic and the multi-piece reads (lower bound)', () => {
  assert.ok(readPairs.length >= 150, `only ${readPairs.length} (test, path) pairs found`);
  assert.ok(lowerBound(readPairs));
  const reads = (p) => readPairs.some(([, b]) => b === p);
  for (const p of ['services/ingest/src/eventbridge.ts', 'services/ingest/src/lambda/runtime.ts', 'packages/core/src/businessHours.ts', 'packages/core/src/koreanHolidays.ts', 'infra/test/test_central_alerts.py', 'README.md']) {
    assert.ok(reads(p), `${p} must be found as read by a test`);
  }
  // comma-separated pieces are joined
  assert.ok(collectReads(new Map([['infra/test/test_x.py', 'p = read("services", "monitor", "README.md")\n']])).some(([, b]) => b === 'services/monitor/README.md'));
  // an interpolation in a template literal and in an f-string becomes a wildcard
  const dyn = collectReads(new Map([['packages/api/test/x.test.ts', 'const a = read(`../../../services/alarm-engine/tests/fixtures/${name}.command.json`);\n']]));
  assert.equal(dyn.length, 3);
});

test('a path a test reads, changed alone, runs a job that runs that test (or everything)', () => {
  assert.deepEqual(readFailures(readPairs), []);
});

test('turning wildcard handling off loses the dynamic reads (the lower bound catches it)', () => {
  assert.throws(() => lowerBound(collectReads(readSources, { wildcards: false })));
});

test('a new read of apps/console/src/lib/nav.ts in an infra test is caught', () => {
  const t = 'infra/test/test_pr_risk.py';
  const sources = new Map([[t, readTracked(t) + '\nNAV = (REPO / "apps/console/src/lib/nav.ts").read_text()\n']]);
  const bad = readFailures(collectReads(sources), (f) => jobsOfTest(f));
  assert.ok(bad.some((b) => b.includes('apps/console/src/lib/nav.ts')), bad.join('\n'));
  // and the same added line in an engine test is fine only if the path runs engine; it does not
  const e = 'services/alarm-engine/tests/test_command_contract.py';
  const bad2 = readFailures(collectReads(new Map([[e, readTracked(e) + '\nNAV = (REPO / "apps/console/src/lib/nav.ts").read_text()\n']])));
  assert.ok(bad2.some((b) => b.includes('apps/console/src/lib/nav.ts')));
});

// ---- directory scans inside tests -------------------------------------------------------------------------------------------
// A test that walks a directory reads files no literal names. Every such scan is listed here with the files it can reach; the files
// of an "enforced" scan must turn on a job that runs the test. A scan token that is not listed, or a listed entry whose scan is gone, fails.
const SCAN_TOKENS = ['rglob(', 'os.walk(', '.glob(', 'listdir(', 'scandir(', 'readdirSync(', 'opendirSync(', 'globSync', 'ls-files'];
const under = (prefix) => trackedFiles.filter((f) => f.startsWith(prefix));
const skipDirs = new Set(['.git', 'node_modules', '.claude', '.next', '__pycache__', 'test', 'tests']);
const SCAN_REGISTRY = [
  { file: 'infra/test/test_identity_secrets_422.py', tokens: ['os.walk('], why: 'every tracked .md/.sh/.yml/.yaml/.txt outside test, tests, .claude, node_modules',
    scope: () => trackedFiles.filter((f) => /\.(md|sh|yml|yaml|txt)$/.test(f) && !f.split('/').slice(0, -1).some((d) => skipDirs.has(d))) },
  { file: 'infra/test/test_bus_allowlist_docs.py', tokens: ['rglob('], why: 'docs/**/*.md and infra/**/*.md (not decisions, qa, research) and README.md',
    scope: () => trackedFiles.filter((f) => (/^(docs|infra)\/.*\.md$/.test(f) && !/^docs\/(decisions|qa|research)\//.test(f)) || f === 'README.md') },
  { file: 'infra/test/test_trust_anchor_docs_135.py', tokens: ['ls-files'], why: 'docs/**, the root *.md and .env.example are enforced',
    scope: () => trackedFiles.filter((f) => f.startsWith('docs/') || /^[^/]+\.md$/.test(f) || f === '.env.example'),
    gap: { why: 'the rest of git ls-files (apps, services, packages, infra non-md, other dotfiles ...) is a known gap: the scan only looks for a retired procedure name, and this check does not require those paths to run infra', examples: ['apps/console/src/lib/nav.ts'] } },
  { file: 'infra/test/test_central_config_deploy.py', tokens: ['.glob('], why: 'the entries of the infra node --test line of ci.yml (.github/scripts/*.test.mjs)',
    scope: () => trackedFiles.filter((f) => /^\.github\/scripts\/[^/]*\.test\.mjs$/.test(f) && jobsOfTest(f).includes('infra')) },
  { file: 'infra/test/test_event_patterns.py', tokens: ['.glob('], why: 'services/alarm-engine/src/alarm_engine/resource_types/*.py',
    scope: () => trackedFiles.filter((f) => /^services\/alarm-engine\/src\/alarm_engine\/resource_types\/[^/]*\.py$/.test(f)) },
  { file: 'infra/test/test_templates.py', tokens: ['.glob('], why: '.github/workflows/*.yml and *.yaml', scope: () => trackedFiles.filter((f) => /^\.github\/workflows\/[^/]*\.ya?ml$/.test(f)) },
  { file: 'infra/test/test_rehearsal_harness.py', tokens: ['rglob('], why: 'a temporary sandbox directory the test creates', scope: () => [] },
  { file: '.github/scripts/console-config.test.mjs', tokens: ['readdirSync('], why: 'the temporary working directory of the test', scope: () => [] },
  { file: '.github/scripts/dev-roles.test.mjs', tokens: ['readdirSync('], why: 'inside the fake script the test writes (HOME of the child)', scope: () => [] },
  { file: '.github/scripts/register-tick.test.mjs', tokens: ['readdirSync('], why: 'inside the fake script the test writes (HOME of the child)', scope: () => [] },
  { file: '.github/scripts/harness-ci.test.mjs', tokens: ['readdirSync('], why: 'tools/claude-next/test/*', scope: () => under('tools/claude-next/test/') },
  { file: '.github/scripts/preflight-db.test.mjs', tokens: ['readdirSync('], why: '.github/scripts/preflight-*.mjs', scope: () => trackedFiles.filter((f) => /^\.github\/scripts\/preflight-[^/]*\.mjs$/.test(f)) },
  { file: '.github/scripts/script-test-jobs.test.mjs', tokens: ['readdirSync(', 'ls-files'], why: '.github/scripts/** (all tracked files there)', scope: () => under('.github/scripts/') },
  { file: 'services/alarm-engine/tests/test_handler_remediation_aws.py', tokens: ['rglob('], why: 'services/alarm-engine/src/alarm_engine/**/*.py', scope: () => under('services/alarm-engine/src/') },
  { file: 'services/ingest/test/supabaseCa.test.ts', tokens: ['readdirSync('], why: 'services/ingest/src/**', scope: () => under('services/ingest/src/') },
  { file: 'services/monitor/test/supabaseCa.test.ts', tokens: ['readdirSync('], why: 'services/monitor/src/**', scope: () => under('services/monitor/src/') },
  { file: 'services/monitor/test/pg/digest.pg.test.ts', tokens: ['readdirSync('], why: 'db/prisma/migrations (job db: npm run test:sql)', scope: () => under('db/prisma/migrations/') },
  { file: 'services/monitor/test/pg/monitor.pg.test.ts', tokens: ['readdirSync('], why: 'db/prisma/migrations (job db: npm run test:sql)', scope: () => under('db/prisma/migrations/') },
  { file: 'apps/console/src/e2e-live-request.test.ts', tokens: ['readdirSync('], why: 'apps/console/e2e-live/*.ts', scope: () => under('apps/console/e2e-live/') },
  { file: 'apps/console/src/lib/contract.test.ts', tokens: ['readdirSync('], why: 'apps/console/src, apps/console/e2e and packages/design-system/src',
    scope: () => [...under('apps/console/src/'), ...under('apps/console/e2e/'), ...under('packages/design-system/src/')] },
  { file: 'apps/console/src/lib/session-ended.test.tsx', tokens: ['readdirSync('], why: 'apps/console/src/**', scope: () => under('apps/console/src/') },
  { file: 'db/scripts/demo-data.test.mjs', tokens: ['readdirSync('], why: 'db/prisma/migrations', scope: () => under('db/prisma/migrations/') },
  { file: 'db/scripts/demo-data.core.test.mjs', tokens: ['readdirSync('], why: 'db/prisma/migrations', scope: () => under('db/prisma/migrations/') },
  { file: 'db/scripts/demo-data.history.test.mjs', tokens: ['readdirSync('], why: 'db/prisma/migrations', scope: () => under('db/prisma/migrations/') },
  { file: 'db/scripts/test-msp-channel-guard.mjs', tokens: ['readdirSync('], why: 'db/prisma/migrations', scope: () => under('db/prisma/migrations/') },
  { file: 'packages/store-sql/test/bus-columns.sql.test.ts', tokens: ['readdirSync('], why: 'db/prisma/migrations', scope: () => under('db/prisma/migrations/') },
];
function scanTokensIn(text) { return SCAN_TOKENS.filter((t) => text.includes(t)); }
function scanProblems(sources, registry = SCAN_REGISTRY) {
  const bad = [];
  for (const [file, text] of sources) {
    const reg = registry.find((r) => r.file === file);
    for (const t of scanTokensIn(text)) if (!reg || !reg.tokens.includes(t)) bad.push(`${file}: scan "${t}" is not in the scan registry`);
  }
  for (const r of registry) {
    if (!sources.has(r.file)) { bad.push(`registry entry ${r.file}: the test file is gone or no longer a target`); continue; }
    const found = scanTokensIn(sources.get(r.file));
    for (const t of r.tokens) if (!found.includes(t)) bad.push(`registry entry ${r.file} "${t}": the scan is gone`);
    if (!r.why) bad.push(`registry entry ${r.file}: no reason`);
  }
  return bad;
}

test('every directory scan in a test is in the registry, and every registry entry still exists', () => {
  assert.deepEqual(scanProblems(readSources), []);
});

test('an unregistered rglob( in an infra test fails the registry check; so does a registry entry whose scan is gone', () => {
  const t = 'infra/test/test_pr_risk.py';
  const added = new Map(readSources); added.set(t, readSources.get(t) + '\nfor p in REPO.rglob("*.md"): pass\n');
  assert.ok(scanProblems(added).some((b) => b.includes(t) && b.includes('rglob(')));
  const removed = new Map(readSources); removed.set('infra/test/test_event_patterns.py', readSources.get('infra/test/test_event_patterns.py').replaceAll('.glob(', '.listing('));
  assert.ok(scanProblems(removed).some((b) => b.includes('test_event_patterns.py') && b.includes('gone')));
  const missing = new Map(readSources); missing.delete('infra/test/test_event_patterns.py');
  assert.ok(scanProblems(missing).some((b) => b.includes('test_event_patterns.py')));
});

test('every file a directory scan can reach turns on a job that runs the scanning test', () => {
  let checked = 0;
  for (const r of SCAN_REGISTRY) {
    const jobs = jobsOfTest(r.file);
    assert.ok(jobs.length > 0, `${r.file} runs in no job`);
    const bad = [];
    for (const f of r.scope()) { checked++; if (!covers(f, jobs)) bad.push(`${f} (runs [${jobsOf(f).on}], ${r.file} runs in [${jobs}])`); }
    assert.deepEqual(bad, [], `${r.file}: ${r.why}`);
  }
  assert.ok(checked > 1500, `only ${checked} paths checked`);
});

test('the trust_anchor scan: the part of git ls-files outside docs/**, root *.md and .env.example is a recorded gap, left out of the check', () => {
  const r = SCAN_REGISTRY.find((x) => x.file === 'infra/test/test_trust_anchor_docs_135.py');
  // [기존 기대 변경 #460] .env.example moved from the gap examples to the enforced files
  assert.ok(r.gap && r.gap.why);
  assert.ok(r.gap.examples.length >= 1);
  assert.ok(r.gap.examples.includes('apps/console/src/lib/nav.ts'));
  assert.ok(!r.gap.examples.includes('.env.example'));
  const enforced = new Set(r.scope());
  assert.ok(enforced.has('.env.example'));
  for (const e of r.gap.examples) { assert.ok(trackedFiles.includes(e), `${e} is not tracked any more`); assert.ok(!enforced.has(e), `${e} is enforced, so it is not a gap`); }
  assert.ok(enforced.has('docs/DATA-MODEL.md') && enforced.has('README.md') && enforced.has('CLAUDE.md'));
});

// ---- the deploy gates' path patterns -----------------------------------------------------------------------------------------
function gateRegex(workflow) {
  const m = readTracked(`.github/workflows/${workflow}`).match(/deploy_gate\.py\s+\S+\s+\S+\s+'([^']+)'/);
  assert.ok(m, `${workflow}: no deploy_gate.py path regex found`);
  return new RegExp(m[1]);
}
test('every file the deploy-central gate matches turns on infra (or everything)', () => {
  const rx = gateRegex('deploy-central.yml');
  const files = trackedFiles.filter((f) => rx.test(f));
  assert.ok(files.length >= 300, `${files.length}`);
  assert.deepEqual(files.filter((f) => !covers(f, ['infra'])), []);
});
test('every file the deploy-console gate matches turns on test (apps/, packages/) or infra (the rest), or everything', () => {
  const rx = gateRegex('deploy-console.yml');
  const files = trackedFiles.filter((f) => rx.test(f));
  assert.ok(files.length >= 500, `${files.length}`);
  assert.deepEqual(files.filter((f) => !covers(f, /^(apps|packages)\//.test(f) ? ['test'] : ['infra'])), []);
  // a pattern that is not found must fail, not pass with nothing to check
  assert.throws(() => { const t = 'no gate here'; assert.ok(t.match(/deploy_gate\.py\s+\S+\s+\S+\s+'([^']+)'/), 'no deploy_gate.py path regex found'); });
});

// ---- mutation checks: a damaged copy of ci-changes.sh must fail the cases above --------------------------------------------
const scriptText = readFileSync(script, 'utf8');
const armHeaders = () => { // [{ i, pattern }] case arms (4-space indent) in order, between the `case "$f" in` and its esac
  const lines = scriptText.split('\n');
  const start = lines.findIndex((l) => /case "\$f" in/.test(l));
  assert.ok(start >= 0, 'no case "$f" in found');
  const arms = [];
  for (let i = start + 1; i < lines.length && !/^\s*esac\b/.test(lines[i]); i++) {
    const m = lines[i].match(/^ {4}([^\s#][^)]*)\)/);
    if (m) arms.push({ i, pattern: m[1] });
  }
  return { lines, arms };
};
function armFor(path) { // the first arm whose pattern matches the path (what the script would use)
  const { lines, arms } = armHeaders();
  const probe = arms.map((a, n) => `case "$P" in ${a.pattern}) echo ${n}; exit;; esac`).join('\n');
  const r = spawnSync('bash', ['-c', probe], { encoding: 'utf8', env: { PATH: process.env.PATH, P: path } });
  const n = Number(r.stdout.trim());
  assert.ok(Number.isInteger(n) && r.stdout.trim() !== '', `no arm matches ${path}`);
  const line = lines[arms[n].i];
  return { lines, index: arms[n].i, line, single: /\bset_flags\b[^;]*;;/.test(line) };
}
function damaged(path, how, jobs = []) {
  const a = armFor(path);
  assert.ok(a.single, `the rule for ${path} must be one single line "pattern) set_flags ... ;;" (found: ${a.line.trim()})`);
  const lines = [...a.lines];
  if (how === 'delete') lines[a.index] = '';
  else if (how === 'only') lines[a.index] = a.line.replace(/set_flags\b[^;]*;;/, `set_flags ${jobs.join(' ')} ;;`);
  else if (how === 'none') lines[a.index] = a.line.replace(/set_flags\b[^;]*;;/, ': ;;');
  else if (how === 'drop') lines[a.index] = a.line.replace(/(set_flags\b)([^;]*);;/, (_, k, rest) => `${k}${rest.split(/\s+/).filter((w) => w && w !== jobs[0]).map((w) => ' ' + w).join('')} ;;`);
  const dir = mkdtempSync(join(tmpdir(), 'ci-mutant-'));
  const file = join(dir, 'ci-changes.sh');
  writeFileSync(file, lines.join('\n'));
  return { file, armIndex: a.index };
}
const mutants = [
  ['services/ingest rule set back to `set_flags test`', 'services/ingest/src/index.ts', 'only', ['test']],
  ['packages/core rule without infra', 'packages/core/src/x.ts', 'drop', ['infra']],
  ['packages/core rule without db', 'packages/core/src/x.ts', 'drop', ['db']],
  ['packages/store-sql rule without infra', 'packages/store-sql/src/x.ts', 'drop', ['infra']],
  ['docs/* rule back to no job', 'docs/zz.md', 'none'],
  ['test_central_alerts.py rule deleted', 'infra/test/test_central_alerts.py', 'delete', [], 'infra/test/zz.py'],
  ['alarm-engine stop-monitoring fixture rule deleted', 'services/alarm-engine/tests/fixtures/stop-monitoring.command.json', 'delete', [], 'services/alarm-engine/src/x.py'],
  ['alarm-engine set-monitoring-tag fixture rule deleted', 'services/alarm-engine/tests/fixtures/set-monitoring-tag.command.json', 'delete', [], 'services/alarm-engine/src/x.py'],
  ['packages/api fixture rule without engine (stop-monitoring)', 'packages/api/test/fixtures/stop-monitoring.command.json', 'drop', ['engine']],
  ['packages/api fixture rule without engine (set-monitoring-tag)', 'packages/api/test/fixtures/set-monitoring-tag.command.json', 'drop', ['engine']],
];
test('the unmodified script passes the cases the mutants are measured with', () => {
  assert.deepEqual(caseFailures(script), []);
});
for (const [name, path, how, jobs, generalPath] of mutants) {
  test(`mutant: ${name} fails the cases`, () => {
    if (generalPath) assert.notEqual(armFor(path).index, armFor(generalPath).index, `${path} needs its own rule, separate from the one for ${generalPath}`);
    const m = damaged(path, how, jobs);
    assert.ok(caseFailures(m.file).length > 0, `the cases still pass with: ${name}`);
  });
}
