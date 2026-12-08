#!/usr/bin/env node
// pr-auditor의 구현 전 red 확인(대조 6)과 변형 검사(대조 7)를 고정된 방법으로만 돌린다 (#294).
//   node <project>/.claude/tools/mutate.mjs '<json spec>'
//   spec: { "sha": "<40자 커밋>", "test": ["npm","test","-w","packages/api","--","src/x.test.ts"],
//           "mutants": [{ "file": "packages/api/src/x.ts", "from": "a >= b", "to": "a > b" }], "install": true }
// 임시 폴더에 그 커밋의 worktree를 만들고(메인 작업 트리는 건드리지 않음), npm ci → 기준 실행 → 변형마다 한 곳을
// 바꿔 실행하고 되돌린 뒤, 끝나면 worktree를 지운다. 기준이 실패하면(red 확인) 변형은 돌리지 않는다.
// 명령은 셸 없이, 허용 목록 환경(토큰·키 없음)과 임시 HOME으로 실행하고 15분이 넘으면 프로세스 그룹째 끝낸다.
// 테스트 자체는 PR 코드라 CI처럼 임의 코드가 돈다. 메인 .git/config가 바뀌면 되돌리고 `tampered`에 남긴다.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync, realpathSync, lstatSync } from 'node:fs';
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

// PR 코드에 넘기는 환경은 허용 목록만(토큰·AWS 키를 넘기지 않는다, #301 security 권고). 프록시·CA는 npm ci에 필요하다.
// NODE_TEST_CONTEXT는 넘기지 않는다(남아 있으면 안쪽 node --test가 실패해도 0으로 끝난다).
const ENV_KEEP = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'TERM', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy',
  'npm_config_https_proxy', 'npm_config_proxy', 'npm_config_noproxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'];
function childEnv(home) {
  const env = { CI: '1', HOME: home, TMPDIR: home, npm_config_cache: join(process.env.HOME || home, '.npm') };
  for (const k of ENV_KEEP) if (process.env[k] !== undefined) env[k] = process.env[k];
  return env;
}

// coreutils timeout은 자기 프로세스 그룹 전체에 신호를 보내므로 손자 프로세스까지 끝낸다.
function run(cwd, argv, home) {
  const r = spawnSync('timeout', ['-k', '10', '900', ...argv], { cwd, encoding: 'utf8', maxBuffer: 64 << 20, env: childEnv(home) });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const exitCode = r.status ?? -1;
  return { exitCode, timedOut: exitCode === 124 || exitCode === 137, tail: text.split('\n').slice(-40).join('\n') };
}

// PR 코드는 같은 사용자로 돌기 때문에 메인 저장소 .git/config(core.hooksPath 등)나 .git/hooks를 바꿀 수 있다.
// 실행 전후를 비교해 config는 되돌리고, 바뀐 것을 결과에 남긴다.
function gitStateSnapshot(commonDir) {
  const cfg = readFileSync(join(commonDir, 'config'), 'utf8');
  let hooks = '';
  try { hooks = readdirSync(join(commonDir, 'hooks')).filter((n) => !n.endsWith('.sample')).sort().join(','); } catch { /* none */ }
  return { cfg, hooks };
}

function cleanupStale(repo) {
  const now = Date.now();
  for (const n of readdirSync(tmpdir())) {
    if (!n.startsWith('alarmops-mutate-')) continue;
    const p = join(tmpdir(), n);
    try { if (now - statSync(p).mtimeMs > 2 * 60 * 60 * 1000) rmSync(p, { recursive: true, force: true }); } catch { /* skip */ }
  }
  try { execFileSync('git', ['-C', repo, 'worktree', 'prune'], { stdio: 'ignore' }); } catch { /* best effort */ }
}

export function runSpec(repo, spec) {
  validateSpec(spec);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  cleanupStale(repo);
  const commonDir = git('rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  const before = gitStateSnapshot(commonDir);
  const base = mkdtempSync(join(tmpdir(), 'alarmops-mutate-'));
  const wt = join(base, 'wt');
  const home = join(base, 'home');
  const out = { sha: spec.sha, test: spec.test, install: null, baseline: null, mutants: [], tampered: [] };
  try {
    try { git('cat-file', '-e', `${spec.sha}^{commit}`); } catch { git('fetch', '-q', 'origin', spec.sha); }
    git('worktree', 'add', '--detach', '-q', wt, spec.sha);
    mkdirSync(home);
    if (spec.install !== false) {
      out.install = run(wt, ['npm', 'ci', '--no-audit', '--no-fund'], home);
      if (out.install.exitCode !== 0) return out;
    }
    out.baseline = run(wt, spec.test, home);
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
      const r = run(wt, spec.test, home);
      execFileSync('git', ['-C', wt, 'checkout', '--', m.file], { stdio: 'ignore' });
      out.mutants.push({ ...m, result: r.exitCode === 0 ? 'survived' : 'killed', exitCode: r.exitCode, tail: r.tail });
    }
    return out;
  } finally {
    const after = gitStateSnapshot(commonDir);
    if (after.cfg !== before.cfg) { writeFileSync(join(commonDir, 'config'), before.cfg); out.tampered.push('config'); }
    if (after.hooks !== before.hooks) out.tampered.push('hooks');
    try { git('worktree', 'remove', '--force', wt); } catch { /* removed below */ }
    rmSync(base, { recursive: true, force: true });
    try { git('worktree', 'prune'); } catch { /* best effort */ }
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
