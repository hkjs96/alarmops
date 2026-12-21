#!/usr/bin/env node
// pr-auditor의 구현 전 red 확인(대조 6)과 변형 검사(대조 7)를 고정된 방법으로만 돌린다 (#294).
//   node <project>/harness/tools/mutate.mjs '<json spec>'
//   spec: { "sha": "<40자 커밋>", "test": ["npm","test","-w","packages/api","--","src/x.test.ts"],
//           "mutants": [{ "file": "packages/api/src/x.ts", "from": "a >= b", "to": "a > b" }], "install": true }
// 임시 폴더에 그 커밋의 worktree를 만들고(메인 작업 트리는 건드리지 않음), npm ci → 기준 실행 → 변형마다 한 곳을
// 바꿔 실행하고 되돌린 뒤, 끝나면 worktree를 지운다. 기준이 실패하면(red 확인) 변형은 돌리지 않는다.
// 명령은 셸 없이, 허용 목록 환경(토큰·키 없음)과 임시 HOME으로 실행하고 15분이 넘으면 프로세스 그룹째 끝낸다.
// 테스트 자체는 PR 코드라 CI처럼 임의 코드가 돈다. 메인 .git/config가 바뀌면 되돌리고 `tampered`에 남긴다.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, readlinkSync, statSync, writeFileSync, rmSync, realpathSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEYS = new Set(['sha', 'test', 'mutants', 'install']);
const fail = (msg) => { throw new Error(msg); };

function validateTest(t) {
  if (!Array.isArray(t) || t.length < 2 || t.length > 12 || t.some((x) => typeof x !== 'string')) fail('test must be an npm argv array');
  if (t[0] !== 'npm') fail('test must start with npm');
  let i;
  if (t[1] === 'test') i = 2;
  else if (t[1] === 'run' && /^[A-Za-z0-9_][\w:.-]*$/.test(t[2] ?? '')) i = 3;
  else fail('test must be `npm test` or `npm run <script>`');
  if (t[i] === '-w' || t[i] === '--workspace') {
    if (!/^((apps|packages|services)\/\w[\w.-]*|db)$/.test(t[i + 1] ?? '')) fail('workspace must be apps/<x>, packages/<x>, services/<x> or db');
    i += 2;
  }
  if (i < t.length) {
    if (t[i] !== '--') fail('only `-- <test paths>` may follow');
    for (const a of t.slice(i + 1)) {
      if (!/^\w[\w./-]*$/.test(a) || a.split('/').includes('..')) fail(`bad test path ${a}`);
    }
  }
}

export function validateSpec(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) fail('spec must be a JSON object');
  for (const k of Object.keys(s)) if (!KEYS.has(k)) fail(`unknown key ${k}`);
  if (typeof s.sha !== 'string' || !/^[0-9a-f]{40}$/.test(s.sha)) fail('sha must be a full 40-character commit id');
  validateTest(s.test);
  if (s.install !== undefined && typeof s.install !== 'boolean') fail('install must be true or false');
  const ms = s.mutants ?? [];
  if (!Array.isArray(ms) || ms.length > 10) fail('mutants must be an array of at most 10');
  for (const m of ms) {
    if (!m || typeof m !== 'object' || Object.keys(m).sort().join() !== 'file,from,to') fail('each mutant is {file, from, to}');
    if (![m.file, m.from, m.to].every((x) => typeof x === 'string')) fail('mutant fields must be strings');
    if (!m.from || m.from === m.to || m.from.length > 2000 || m.to.length > 2000) fail('mutant from/to must differ, 1..2000 chars');
    const parts = m.file.split('/');
    if (isAbsolute(m.file) || m.file.includes('\\') || parts.some((p) => p === '' || p === '.' || p === '..' || p === '.git' || p === 'node_modules')) {
      fail(`bad mutant file ${m.file}`);
    }
  }
  return s;
}

// PR 코드에 넘기는 환경은 허용 목록만(토큰·AWS 키를 넘기지 않는다, #301 security 권고). 프록시·CA는 npm ci에 필요하다
// (이 환경의 프록시 주소에 인증 정보가 있으면 PR 코드에도 보인다. 알고 쓰는 선택이다).
// HOME·TMPDIR·npm 캐시는 실행마다 임시 폴더라 실제 ~/.npm을 오염시키지 않는다.
// NODE_TEST_CONTEXT는 넘기지 않는다(남아 있으면 안쪽 node --test가 실패해도 0으로 끝난다).
const ENV_KEEP = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'TERM', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy',
  'npm_config_https_proxy', 'npm_config_proxy', 'npm_config_noproxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'];
function keptEnv(extra) {
  const env = { ...extra };
  for (const k of ENV_KEEP) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}
const childEnv = (base) => keptEnv({ CI: '1', HOME: join(base, 'home'), TMPDIR: join(base, 'home'), npm_config_cache: join(base, 'npm-cache') });
// 도구 자신의 git 호출: 토큰 없는 환경, hook·fsmonitor 끔(PR 코드가 .git/config·.git/hooks를 바꿔도 실행되지 않게).
const gitEnv = () => keptEnv({ HOME: process.env.HOME || tmpdir() });
const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const gitIn = (dir, ...a) => execFileSync('git', [...GIT_SAFE, '-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: gitEnv() });

// 한 번 실행 전체 예산. 실행마다 남은 시간(최대 15분)으로 coreutils timeout을 건다(프로세스 그룹째 종료).
const BUDGET_MS = 40 * 60 * 1000;
function run(cwd, argv, base, deadline) {
  const left = Math.floor((deadline - Date.now()) / 1000);
  if (left < 30) return { exitCode: -1, timedOut: true, tail: 'skipped: time budget used up' };
  const r = spawnSync('timeout', ['-k', '10', String(Math.min(900, left)), ...argv], { cwd, encoding: 'utf8', maxBuffer: 64 << 20, env: childEnv(base) });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const exitCode = r.status ?? -1;
  return { exitCode, timedOut: exitCode === 124 || exitCode === 137, tail: text.split('\n').slice(-40).join('\n') };
}

// PR 코드는 같은 사용자로 돌기 때문에 메인 저장소의 .git/config·.git/hooks와 .claude의 가드 관련 경로를 바꿀 수 있다.
// 실행 전 내용을 떠 두고, 끝나면(정상·오류) 비교해 되돌리고 바뀐 것을 `tampered`에 남긴다.
// .claude는 가드가 의존하는 경로만 본다: 에이전트 worktree(.claude/worktrees)·settings.local.json은 다른 에이전트·허브가
// 실행 중에 정상적으로 바꾸므로 건드리지 않는다(#301 3차 검토).
const CLAUDE_GUARDED = ['settings.json', 'hooks', 'tools', 'agents', 'skills', 'workflows'];
function snap(p) {
  let st;
  try { st = lstatSync(p); } catch { return null; }
  if (st.isSymbolicLink()) return { link: readlinkSync(p) };
  if (st.isFile()) return { file: readFileSync(p) };
  if (st.isDirectory()) {
    const dir = new Map();
    for (const n of readdirSync(p)) dir.set(n, snap(join(p, n)));
    return { dir };
  }
  return { other: true };
}
const sameSnap = (a, b) => {
  if (!a || !b) return a === b;
  if (a.link !== undefined || b.link !== undefined) return a.link === b.link;
  if (a.file || b.file) return !!(a.file && b.file) && a.file.equals(b.file);
  if (a.dir && b.dir) return a.dir.size === b.dir.size && [...a.dir].every(([k, v]) => b.dir.has(k) && sameSnap(v, b.dir.get(k)));
  return false;
};
// Put p back to `want`. Returns true if anything differed. Type changes (file ↔ directory) are removed first.
function restore(p, want) {
  const now = snap(p);
  if (sameSnap(now, want)) return false;
  if (want?.dir && now?.dir) {
    for (const n of now.dir.keys()) if (!want.dir.has(n)) rmSync(join(p, n), { recursive: true, force: true });
    for (const [n, v] of want.dir) restore(join(p, n), v);
    return true;
  }
  rmSync(p, { recursive: true, force: true });
  if (!want) return true;
  mkdirSync(dirname(p), { recursive: true });
  if (want.file) writeFileSync(p, want.file);
  else if (want.dir) { mkdirSync(p); for (const [n, v] of want.dir) restore(join(p, n), v); }
  // a symlink that changed is removed and not recreated
  return true;
}

function cleanupStale(repo) {
  const now = Date.now();
  for (const n of readdirSync(tmpdir())) {
    if (!n.startsWith('alarmops-mutate-')) continue;
    const p = join(tmpdir(), n);
    try { if (now - statSync(p).mtimeMs > 2 * 60 * 60 * 1000) rmSync(p, { recursive: true, force: true }); } catch { /* skip */ }
  }
  try { gitIn(repo, 'worktree', 'prune'); } catch { /* best effort */ }
}

export function runSpec(repo, spec) {
  validateSpec(spec);
  const deadline = Date.now() + BUDGET_MS;
  cleanupStale(repo);
  const commonDir = gitIn(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  const guarded = [
    ['config', join(commonDir, 'config')],
    ['hooks', join(commonDir, 'hooks')],
    ...CLAUDE_GUARDED.map((n) => ['claude', join(repo, '.claude', n)]),
    ...['hooks', 'tools'].map((n) => ['harness', join(repo, 'harness', n)]),
  ].map(([tag, p]) => ({ tag, p, want: snap(p) }));
  // settings.local.json은 허브가 실행 중에 바꿀 수 있어 되돌리지 않고, 바뀌면 알리기만 한다(pr-auditor가 확인).
  const localPath = join(repo, '.claude', 'settings.local.json');
  const localBefore = snap(localPath);
  const base = mkdtempSync(join(tmpdir(), 'alarmops-mutate-'));
  const wt = join(base, 'wt');
  const out = { sha: spec.sha, test: spec.test, install: null, baseline: null, mutants: [], tampered: [], error: null, restoreErrors: [] };
  // Each step on its own: one failure must not skip the others. Restore before any further git call.
  const finish = () => {
    try { if (!sameSnap(snap(localPath), localBefore)) out.tampered.push('claude-local'); } catch (e) { out.restoreErrors.push(`claude-local: ${e.message}`); }
    for (const g of guarded) {
      try { if (restore(g.p, g.want) && !out.tampered.includes(g.tag)) out.tampered.push(g.tag); } catch (e) { out.restoreErrors.push(`${g.tag}: ${e.message}`); }
    }
    try { gitIn(repo, 'worktree', 'remove', '--force', wt); } catch { /* removed below */ }
    try { rmSync(base, { recursive: true, force: true }); } catch (e) { out.restoreErrors.push(`temp: ${e.message}`); }
    try { gitIn(repo, 'worktree', 'prune'); } catch { /* best effort */ }
  };
  try {
    try { gitIn(repo, 'cat-file', '-e', `${spec.sha}^{commit}`); } catch { gitIn(repo, 'fetch', '-q', 'origin', spec.sha); }
    gitIn(repo, 'worktree', 'add', '--detach', '-q', wt, spec.sha);
    mkdirSync(join(base, 'home'));
    if (spec.install !== false) {
      out.install = run(wt, ['npm', 'ci', '--no-audit', '--no-fund'], base, deadline);
      if (out.install.exitCode !== 0) return out;
    }
    out.baseline = run(wt, spec.test, base, deadline);
    if (out.baseline.exitCode !== 0) return out;
    const root = realpathSync(wt);
    for (const m of spec.mutants ?? []) {
      const p = join(wt, m.file);
      let real;
      try {
        if (lstatSync(p).isSymbolicLink()) throw new Error('symlink');
        real = realpathSync(p);
        if (!real.startsWith(root + sep)) throw new Error('outside worktree');
      } catch (e) {
        out.mutants.push({ ...m, result: 'refused', reason: e.message });
        continue;
      }
      const src = readFileSync(real, 'utf8');
      if (src.split(m.from).length !== 2) {
        out.mutants.push({ ...m, result: 'not_applied', reason: '`from` must occur exactly once' });
        continue;
      }
      writeFileSync(real, src.replace(m.from, () => m.to));
      const r = run(wt, spec.test, base, deadline);
      writeFileSync(real, src); // restore without running git in a tree the PR code could have changed
      out.mutants.push({ ...m, result: r.timedOut ? 'timeout' : r.exitCode === 0 ? 'survived' : 'killed', exitCode: r.exitCode, tail: r.tail });
    }
    return out;
  } catch (e) {
    out.error = String(e?.message ?? e).split('\n')[0];
    return out;
  } finally {
    finish();
  }
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === self) {
  try {
    if (process.argv.length !== 3) fail("usage: node mutate.mjs '<json spec>'");
    let spec;
    try { spec = JSON.parse(process.argv[2]); } catch { fail('spec is not valid JSON'); }
    validateSpec(spec);
    const repo = execFileSync('git', ['-C', dirname(self), 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    process.stdout.write(`${JSON.stringify(runSpec(repo, spec), null, 2)}\n`);
  } catch (e) {
    process.stderr.write(`[mutate] ${e.message}\n`);
    process.exit(1);
  }
}
