// node --test .github/scripts/warn-self-check.test.mjs
// PR 본문 "자가 점검" 칸 경고(12/21 사용자 결정, docs/process/self-check.md). 경고만 내고 실패하지 않는다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const script = fileURLToPath(new URL('./warn-self-check.mjs', import.meta.url));
const template = readFileSync(fileURLToPath(new URL('../pull_request_template.md', import.meta.url)), 'utf8');

function run(env) {
  const summary = join(mkdtempSync(join(tmpdir(), 'wsc-')), 'summary.md');
  writeFileSync(summary, '');
  const r = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summary, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr, summary: readFileSync(summary, 'utf8') };
}
const warnings = (r) => r.out.split('\n').filter((l) => l.startsWith('::warning'));

const FILLED = [
  '## 무엇을', 'x', '',
  '## 자가 점검 (docs/process/self-check.md)',
  '1. 바꾼 이름이 문서에 반영됨: `git grep -n X -- docs` → docs/a.md:3 고침',
  '2. 사람 작업 변경: 사람 작업 변경 없음',
  '3. 밖으로 나가는 값: 새 출력 없음, 테스트 a.test.ts "no cause"',
  '4. 계약 먼저: 해당 없음: API 변경 없음',
  '5. 권한·격리 테스트: x.test.ts "403 for viewer"',
  '6. 경합·롤백 테스트: 해당 없음: DB 쓰기 없음',
  '7. D-60 기록: 아래 칸',
  '8. "후속" 문구: 없음 (git grep 0건)',
  '9. 화면 목적 문장: 해당 없음: 화면 변경 없음',
  '',
  '## 남은 위험', '- 없음',
].join('\n');

test('a fully filled self-check gives no warning', () => {
  const r = run({ PR_BODY: FILLED, PR_AUTHOR: 'someone' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(warnings(r), []);
});

test('missing section, empty body and null body warn once', () => {
  for (const body of ['## 무엇을\nx\n## 남은 위험\n- 없음', '', undefined]) {
    const r = run({ ...(body === undefined ? {} : { PR_BODY: body }), PR_AUTHOR: 'someone' });
    assert.equal(r.code, 0);
    assert.equal(warnings(r).length, 1, r.out);
    assert.match(warnings(r)[0], /자가 점검/);
    assert.match(r.summary, /자가 점검/);
  }
});

test('the untouched template warns for all nine items', () => {
  const r = run({ PR_BODY: template, PR_AUTHOR: 'someone' });
  assert.equal(r.code, 0);
  const w = warnings(r);
  assert.equal(w.length, 9, r.out);
  for (let i = 1; i <= 9; i++) assert.ok(w.some((l) => l.includes(`${i}번`)), `item ${i}`);
});

test('"확인함" only and a missing item warn, bare "해당 없음" does not; text inside HTML comments does not count', () => {
  const body = FILLED
    .replace(/^3\. .*$/m, '3. 밖으로 나가는 값: 확인함')
    .replace(/^6\. .*$/m, '6. 경합·롤백 테스트: 해당 없음')
    .replace(/^8\. .*$/m, '')
    .replace(/^5\. .*$/m, '5. 권한·격리 테스트: <!-- a.test.ts -->');
  const r = run({ PR_BODY: body, PR_AUTHOR: 'someone' });
  assert.equal(r.code, 0);
  const w = warnings(r);
  assert.deepEqual(w.map((l) => l.match(/([1-9])번/)[1]).sort(), ['3', '5', '8'], r.out);
});

test('the template label alone is empty even when written by hand', () => {
  const label = template.split('\n').find((l) => l.startsWith('4. '));
  const r = run({ PR_BODY: FILLED.replace(/^4\. .*$/m, label), PR_AUTHOR: 'someone' });
  assert.deepEqual(warnings(r).map((l) => l.match(/([1-9])번/)[1]), ['4'], r.out);
});

test('an item continued on the next lines counts as filled', () => {
  const body = FILLED.replace(/^1\. .*$/m, '1. 바꾼 이름이 문서에 반영됨:\n   - `git grep -n X` → docs/a.md:3 고침');
  assert.deepEqual(warnings(run({ PR_BODY: body, PR_AUTHOR: 'someone' })), []);
});

test('Dependabot is skipped', () => {
  const r = run({ PR_BODY: 'Bumps x from 1 to 2', PR_AUTHOR: 'dependabot[bot]' });
  assert.equal(r.code, 0);
  assert.deepEqual(warnings(r), []);
});

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'wsc-repo-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const put = (p, c) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), c); };
  git('init', '-q', '-b', 'main');
  put('README.md', 'a\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  for (const [p, c] of Object.entries(files)) put(p, c);
  git('add', '-A'); git('commit', '-q', '-m', 'change');
  return { dir, base, head: git('rev-parse', 'HEAD') };
}

test('a pull request that only changes .claude/ (human apply PR) is skipped; mixed changes are not', () => {
  const only = repo({ '.claude/hooks/guard.mjs': 'x' });
  let r = spawnSync(process.execPath, [script], { cwd: only.dir, encoding: 'utf8', env: { PATH: process.env.PATH, PR_BODY: '', PR_AUTHOR: 'someone', BASE_SHA: only.base, HEAD_SHA: only.head } });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('::warning')).length, 0, r.stdout);
  const mixed = repo({ '.claude/hooks/guard.mjs': 'x', 'src/a.ts': 'x' });
  r = spawnSync(process.execPath, [script], { cwd: mixed.dir, encoding: 'utf8', env: { PATH: process.env.PATH, PR_BODY: '', PR_AUTHOR: 'someone', BASE_SHA: mixed.base, HEAD_SHA: mixed.head } });
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('::warning')).length, 1, r.stdout);
});

test('the body and author are read from the event file (GITHUB_EVENT_PATH), also when very large', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wsc-ev-'));
  const ev = join(dir, 'event.json');
  writeFileSync(ev, JSON.stringify({ pull_request: { body: FILLED + '\n' + '가'.repeat(60000), user: { login: 'someone' } } }));
  let r = run({ GITHUB_EVENT_PATH: ev });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(warnings(r), [], r.out);
  writeFileSync(ev, JSON.stringify({ pull_request: { body: null, user: { login: 'someone' } } }));
  r = run({ GITHUB_EVENT_PATH: ev });
  assert.equal(warnings(r).length, 1, r.out);
  writeFileSync(ev, JSON.stringify({ pull_request: { body: '', user: { login: 'dependabot[bot]' } } }));
  assert.deepEqual(warnings(run({ GITHUB_EVENT_PATH: ev })), []);
});

test('moving a file into .claude/ is not a .claude-only change', () => {
  const mv = repo({ 'src/b.ts': 'b\n'.repeat(50) });
  const git = (...a) => spawnSync('git', ['-C', mv.dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
  const base = git('rev-parse', 'HEAD').stdout.trim();
  mkdirSync(join(mv.dir, '.claude'), { recursive: true });
  git('mv', 'src/b.ts', '.claude/b.ts');
  git('commit', '-q', '-m', 'move');
  const head = git('rev-parse', 'HEAD').stdout.trim();
  const r = spawnSync(process.execPath, [script], { cwd: mv.dir, encoding: 'utf8', env: { PATH: process.env.PATH, PR_BODY: '', PR_AUTHOR: 'someone', BASE_SHA: base, HEAD_SHA: head } });
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('::warning')).length, 1, r.stdout);
});

test('never fails: an unreadable git range still exits 0 and checks the body', () => {
  const r = run({ PR_BODY: FILLED, PR_AUTHOR: 'someone', BASE_SHA: 'nope', HEAD_SHA: 'nope' });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(warnings(r), []);
});

test('workflow-command injection in the body is escaped', () => {
  const body = FILLED.replace(/^3\. .*$/m, '3. 확인함\n::error::x');
  const r = run({ PR_BODY: body, PR_AUTHOR: 'someone' });
  assert.ok(!r.out.split('\n').some((l) => l.startsWith('::error')), r.out);
});
