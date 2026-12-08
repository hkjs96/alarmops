#!/usr/bin/env node
// pr-auditor의 구현 전 red 확인(대조 6)과 변형 검사(대조 7)를 고정된 방법으로만 돌린다 (#294).
//   node <project>/.claude/tools/mutate.mjs '<json spec>'
//   spec: { "sha": "<40자 커밋>", "test": ["npm","test","-w","packages/api","--","src/x.test.ts"],
//           "mutants": [{ "file": "packages/api/src/x.ts", "from": "a >= b", "to": "a > b" }], "install": true }
// 임시 폴더에 그 커밋의 worktree를 만들고(메인 작업 트리는 건드리지 않음), npm ci → 기준 실행 → 변형마다 한 곳을
// 바꿔 실행하고 되돌린 뒤, 끝나면 worktree를 지운다. 기준이 실패하면(red 확인) 변형은 돌리지 않는다.
// 명령은 셸 없이 실행한다. 테스트 자체는 PR 코드라 CI처럼 임의 코드가 돈다(이 도구가 막지 않는다).
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync, lstatSync } from 'node:fs';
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
  else if (t[1] === 'run' && /^[\w:.-]+$/.test(t[2] ?? '')) i = 3;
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

function run(cwd, argv) {
  // NODE_TEST_CONTEXT가 남아 있으면 안쪽 node --test가 바깥 실행기에 보고만 하고 실패해도 0으로 끝난다.
  const env = { ...process.env, CI: '1' };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', timeout: 15 * 60 * 1000, maxBuffer: 64 << 20, env });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  return { exitCode: r.status ?? -1, signal: r.signal ?? null, tail: text.split('\n').slice(-40).join('\n') };
}

export function runSpec(repo, spec) {
  validateSpec(spec);
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try { git('cat-file', '-e', `${spec.sha}^{commit}`); } catch { git('fetch', '-q', 'origin', spec.sha); }
  const base = mkdtempSync(join(tmpdir(), 'alarmops-mutate-'));
  const wt = join(base, 'wt');
  const out = { sha: spec.sha, test: spec.test, install: null, baseline: null, mutants: [] };
  git('worktree', 'add', '--detach', '-q', wt, spec.sha);
  try {
    if (spec.install !== false) {
      out.install = run(wt, ['npm', 'ci', '--no-audit', '--no-fund']);
      if (out.install.exitCode !== 0) return out;
    }
    out.baseline = run(wt, spec.test);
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
      const r = run(wt, spec.test);
      execFileSync('git', ['-C', wt, 'checkout', '--', m.file], { stdio: 'ignore' });
      out.mutants.push({ ...m, result: r.exitCode === 0 ? 'survived' : 'killed', exitCode: r.exitCode, tail: r.tail });
    }
    return out;
  } finally {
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
