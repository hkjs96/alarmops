// node --test .github/scripts/warn-test-edits.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const script = fileURLToPath(new URL('./warn-test-edits.mjs', import.meta.url));

// steps: list of {path: content} objects, one commit each, on top of a base commit that has an old test and src/a.ts.
function repo(steps) {
  const dir = mkdtempSync(join(tmpdir(), 'wte-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const put = (p, c) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); };
  git('init', '-q', '-b', 'main');
  put('infra/test/test_old.py', 'a\n');
  put('src/a.ts', 'a\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  for (const files of steps) {
    for (const [p, c] of Object.entries(files)) put(p, c);
    git('add', '-A'); git('commit', '-q', '-m', 'step');
  }
  const head = git('rev-parse', 'HEAD');
  const summary = mkdtempSync(join(tmpdir(), 'wte-sum-')) + '/summary.md';
  const r = spawnSync('node', [script], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, BASE_SHA: base, HEAD_SHA: head, GITHUB_STEP_SUMMARY: summary } });
  return { r, summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '' };
}

test('later commit edits an existing test file: warning, summary, exit 0', () => {
  const { r, summary } = repo([{ 'infra/test/test_new.py': 'n\n' }, { 'src/a.ts': 'b\n', 'infra/test/test_old.py': 'changed\n' }]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^::warning[^\n]*infra\/test\/test_old\.py/m);
  assert.match(summary, /infra\/test\/test_old\.py/);
});

test('edits in the first test-only commit itself are not flagged', () => {
  const { r } = repo([{ 'infra/test/test_old.py': 'changed\n' }, { 'src/a.ts': 'b\n' }]);
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /::warning/);
});

test('a test file added by the first test-only commit and changed by a later commit: warning (2nd-stage test)', () => {
  const { r } = repo([{ 'infra/test/test_new.py': 'n\n' }, { 'infra/test/test_new.py': 'n2\n', 'src/a.ts': 'b\n' }]);
  assert.match(r.stdout, /^::warning[^\n]*infra\/test\/test_new\.py/m);
  assert.match(r.stdout, /D-60/);
});

test('a later commit that only ADDS a new test file: no warning', () => {
  const { r } = repo([{ 'infra/test/test_new.py': 'n\n' }, { 'infra/test/test_more.py': 'm\n', 'src/a.ts': 'b\n' }]);
  assert.doesNotMatch(r.stdout, /::warning/);
});

test('no test-only commit: nothing to compare, no warning', () => {
  const { r } = repo([{ 'src/a.ts': 'b\n', 'infra/test/test_old.py': 'changed\n' }]);
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /::warning/);
});

test('a file name with a newline or :: cannot inject a workflow command', () => {
  const evil = 'infra/test/test_x\n::error::pwned,a:b%.py';
  const base = mkdtempSync(join(tmpdir(), 'wte-inj-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-C', base, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  mkdirSync(join(base, 'infra/test'), { recursive: true });
  writeFileSync(join(base, evil), 'a\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const b = git('rev-parse', 'HEAD');
  writeFileSync(join(base, 'infra/test/test_new.py'), 'n\n');
  git('add', '-A'); git('commit', '-q', '-m', 'tests');
  writeFileSync(join(base, evil), 'b\n');
  git('add', '-A'); git('commit', '-q', '-m', 'edit');
  const summary = mkdtempSync(join(tmpdir(), 'wte-sum-')) + '/s.md';
  const r = spawnSync('node', [script], { cwd: base, encoding: 'utf8', env: { PATH: process.env.PATH, BASE_SHA: b, HEAD_SHA: git('rev-parse', 'HEAD'), GITHUB_STEP_SUMMARY: summary } });
  assert.equal(r.status, 0);
  for (const line of r.stdout.split('\n').filter(Boolean)) assert.match(line, /^::warning /, `injected line: ${line}`);
  assert.match(r.stdout, /%0A/);
  assert.doesNotMatch(readFileSync(summary, 'utf8'), /^::error::/m);
});

test('missing environment does not fail the build', () => {
  const r = spawnSync('node', [script], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(r.status, 0);
});
