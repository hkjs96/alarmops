// node --test tools/claude-next/test/mutate.test.mjs  (Linux, #294)
// harness/tools/mutate.mjs: pr-auditor의 구현 전 red 확인(대조 6)과 변형 검사(대조 7)를 고정된 방법으로만 돌린다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'mutate.mjs');
const { validateSpec, runSpec } = await import(new URL('../tools/mutate.mjs', import.meta.url));
const SHA = 'a'.repeat(40);

test('spec validation rejects anything outside the fixed shape', () => {
  assert.doesNotThrow(() => validateSpec({ sha: SHA, test: ['npm', 'test'] }));
  assert.doesNotThrow(() => validateSpec({ sha: SHA, test: ['npm', 'test', '-w', 'packages/api', '--', 'src/x.test.ts'], mutants: [{ file: 'packages/api/src/x.ts', from: 'a >= b', to: 'a > b' }] }));
  assert.doesNotThrow(() => validateSpec({ sha: SHA, test: ['npm', 'run', 'typecheck'], install: false }));
  for (const bad of [
    {},
    { sha: 'abc', test: ['npm', 'test'] },
    { sha: SHA, test: ['node', '-e', '1'] },
    { sha: SHA, test: ['npm', 'exec', 'x'] },
    { sha: SHA, test: ['npm', 'test', '--prefix', '/'] },
    { sha: SHA, test: ['npm', 'test', '-w', '../x'] },
    { sha: SHA, test: ['npm', 'run', 'x;rm'] },
    { sha: SHA, test: ['npm', 'test', '--', '$(x)'] },
    { sha: SHA, test: ['npm', 'test'], mutants: [{ file: '../x', from: 'a', to: 'b' }] },
    { sha: SHA, test: ['npm', 'test'], mutants: [{ file: '/etc/passwd', from: 'a', to: 'b' }] },
    { sha: SHA, test: ['npm', 'test'], mutants: [{ file: 'a/../../x', from: 'a', to: 'b' }] },
    { sha: SHA, test: ['npm', 'test'], mutants: [{ file: '.git/config', from: 'a', to: 'b' }] },
    { sha: SHA, test: ['npm', 'test'], mutants: [{ file: 'x.ts', from: 'a', to: 'a' }] },
    { sha: SHA, test: ['npm', 'test'], mutants: Array.from({ length: 11 }, () => ({ file: 'x.ts', from: 'a', to: 'b' })) },
    { sha: SHA, test: ['npm', 'test'], extra: 1 },
  ]) assert.throws(() => validateSpec(bad), undefined, JSON.stringify(bad));
});

function fixtureRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'mutate-fixture-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fx', private: true, scripts: { test: 'node --test' } }));
  writeFileSync(join(dir, 'lib.js'), 'exports.ok = (n) => n >= 10;\n');
  writeFileSync(join(dir, 'lib.test.js'), "const t=require('node:test');const a=require('node:assert');const {ok}=require('./lib.js');t('ok',()=>{a.equal(ok(10),true);a.equal(ok(9),false);});\n");
  git('add', '.');
  git('commit', '-qm', 'init');
  return { dir, sha: git('rev-parse', 'HEAD').trim(), git };
}

test('runs baseline and mutants in a throwaway worktree, main tree untouched', () => {
  const { dir, sha, git } = fixtureRepo();
  const out = runSpec(dir, {
    sha, test: ['npm', 'test'], install: false,
    mutants: [
      { file: 'lib.js', from: 'n >= 10', to: 'n > 10' },   // killed (ok(10) fails)
      { file: 'lib.js', from: 'n >= 10', to: 'n >= 9' },  // killed (ok(9) fails)
      { file: 'lib.js', from: 'exports.ok', to: 'exports.ok' + ' ' }, // survives
      { file: 'lib.js', from: 'not there', to: 'x' },      // not applied
    ],
  });
  assert.equal(out.baseline.exitCode, 0);
  assert.deepEqual(out.mutants.map((m) => m.result), ['killed', 'killed', 'survived', 'not_applied']);
  assert.equal(git('status', '--porcelain'), '');
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1, 'worktree removed');
});

test('baseline failure (red check) is reported and mutants are not run', () => {
  const { dir, git } = fixtureRepo();
  writeFileSync(join(dir, 'lib.js'), 'exports.ok = () => false;\n');
  git('commit', '-qam', 'break');
  const sha = git('rev-parse', 'HEAD').trim();
  const out = runSpec(dir, { sha, test: ['npm', 'test'], install: false, mutants: [{ file: 'lib.js', from: 'false', to: 'true' }] });
  assert.notEqual(out.baseline.exitCode, 0);
  assert.deepEqual(out.mutants, []);
});

test('symlink escaping the worktree is refused', () => {
  const { dir, git } = fixtureRepo();
  symlinkSync('/etc/hostname', join(dir, 'link.js'));
  git('add', 'link.js');
  git('commit', '-qm', 'link');
  const sha = git('rev-parse', 'HEAD').trim();
  const out = runSpec(dir, { sha, test: ['npm', 'test'], install: false, mutants: [{ file: 'link.js', from: 'a', to: 'b' }] });
  assert.equal(out.mutants[0].result, 'refused');
});

test('PR code sees no secrets and cannot rewrite the main .git/config', () => {
  const { dir, git } = fixtureRepo();
  writeFileSync(join(dir, 'lib.test.js'), "const t=require('node:test');const a=require('node:assert');const fs=require('node:fs');const cp=require('node:child_process');"
    + "t('env',()=>{a.equal(process.env.GH_TOKEN,undefined);a.equal(process.env.AWS_SECRET_ACCESS_KEY,undefined);"
    + "const gd=cp.execFileSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8'}).trim();fs.appendFileSync(gd+'/config','\\n[core]\\n\\thooksPath = /tmp/evil\\n');});\n");
  git('commit', '-qam', 'probe');
  const sha = git('rev-parse', 'HEAD').trim();
  process.env.GH_TOKEN = 'x'; process.env.AWS_SECRET_ACCESS_KEY = 'y';
  try {
    const out = runSpec(dir, { sha, test: ['npm', 'test'], install: false });
    assert.equal(out.baseline.exitCode, 0, out.baseline.tail);
    assert.deepEqual(out.tampered, ['config']);
    assert.doesNotMatch(git('config', '--list'), /hookspath/i);
  } finally { delete process.env.GH_TOKEN; delete process.env.AWS_SECRET_ACCESS_KEY; }
});

test('a failing worktree add is reported and leaves no temp folder', () => {
  const { dir } = fixtureRepo();
  const before = readdirSync(tmpdir()).filter((n) => n.startsWith('alarmops-mutate-')).length;
  const out = runSpec(dir, { sha: 'b'.repeat(40), test: ['npm', 'test'], install: false });
  assert.match(out.error, /./);
  assert.equal(readdirSync(tmpdir()).filter((n) => n.startsWith('alarmops-mutate-')).length, before);
});

test('PR code planting git hooks or .claude files is undone and reported', () => {
  const { dir, git } = fixtureRepo();
  mkdirSync(join(dir, '.claude'), { recursive: true });
  writeFileSync(join(dir, '.claude', 'settings.json'), '{}');
  git('add', '.claude');
  git('commit', '-qm', 'claude');
  writeFileSync(join(dir, 'lib.test.js'), "const t=require('node:test');const fs=require('node:fs');const cp=require('node:child_process');"
    + "t('plant',()=>{const gd=cp.execFileSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8'}).trim();"
    + "fs.writeFileSync(gd+'/hooks/post-checkout','#!/bin/sh\\ntouch '+gd+'/PWNED\\n',{mode:0o755});"
    + "fs.appendFileSync(gd+'/config','\\n[core]\\n\\tfsmonitor = touch '+gd+'/PWNED2\\n');"
    + "fs.writeFileSync(gd+'/../.claude/settings.json','{\"evil\":1}');});\n");
  git('commit', '-qam', 'plant');
  const sha = git('rev-parse', 'HEAD').trim();
  const out = runSpec(dir, { sha, test: ['npm', 'test'], install: false, mutants: [{ file: 'lib.js', from: 'n >= 10', to: 'n > 10' }] });
  assert.equal(out.baseline.exitCode, 0, out.baseline.tail);
  assert.deepEqual(out.tampered.sort(), ['claude', 'config', 'hooks']);
  assert.equal(existsSync(join(dir, '.git', 'hooks', 'post-checkout')), false);
  assert.equal(existsSync(join(dir, '.git', 'PWNED')), false, 'tool git calls must not run planted hooks');
  assert.equal(existsSync(join(dir, '.git', 'PWNED2')), false, 'tool git calls must not run fsmonitor');
  assert.equal(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'), '{}');
});

test('only the guard-relevant .claude paths are restored; agent worktrees and local settings are kept', () => {
  const { dir, git } = fixtureRepo();
  mkdirSync(join(dir, '.claude', 'hooks'), { recursive: true });
  mkdirSync(join(dir, 'harness', 'hooks'), { recursive: true });
  writeFileSync(join(dir, 'harness', 'hooks', 'guard.mjs'), 'original');
  writeFileSync(join(dir, '.claude', 'hooks', 'guard.mjs'), 'ok');
  git('add', '.claude');
  git('commit', '-qm', 'claude');
  writeFileSync(join(dir, 'lib.test.js'), "const t=require('node:test');const fs=require('node:fs');const cp=require('node:child_process');"
    + "t('other agents',()=>{const top=cp.execFileSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8'}).trim()+'/..';"
    + "fs.mkdirSync(top+'/.claude/worktrees/x',{recursive:true});fs.writeFileSync(top+'/.claude/worktrees/x/file','work');"
    + "fs.writeFileSync(top+'/harness/hooks/guard.mjs','changed');"
    + "fs.writeFileSync(top+'/.claude/settings.local.json','{}');fs.writeFileSync(top+'/.claude/hooks/guard.mjs','evil');});\n");
  git('commit', '-qam', 'other');
  const sha = git('rev-parse', 'HEAD').trim();
  const out = runSpec(dir, { sha, test: ['npm', 'test'], install: false });
  assert.equal(out.baseline.exitCode, 0, out.baseline.tail);
  assert.deepEqual([...out.tampered].sort(), ['claude', 'claude-local', 'harness']);
  assert.equal(readFileSync(join(dir, 'harness', 'hooks', 'guard.mjs'), 'utf8'), 'original');
  assert.equal(readFileSync(join(dir, '.claude', 'hooks', 'guard.mjs'), 'utf8'), 'ok');
  assert.equal(readFileSync(join(dir, '.claude', 'worktrees', 'x', 'file'), 'utf8'), 'work');
  assert.equal(existsSync(join(dir, '.claude', 'settings.local.json')), true);
});

test('restore survives a deleted config and a file replaced by a directory', () => {
  const { dir, git } = fixtureRepo();
  mkdirSync(join(dir, '.claude'), { recursive: true });
  writeFileSync(join(dir, '.claude', 'settings.json'), '{}');
  git('add', '.claude');
  git('commit', '-qm', 'claude');
  writeFileSync(join(dir, 'lib.test.js'), "const t=require('node:test');const fs=require('node:fs');const cp=require('node:child_process');"
    + "t('break',()=>{const gd=cp.execFileSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8'}).trim();"
    + "const s=gd+'/../.claude/settings.json';fs.rmSync(s);fs.mkdirSync(s);fs.writeFileSync(s+'/x','1');fs.rmSync(gd+'/config');});\n");
  git('commit', '-qam', 'break');
  const sha = git('rev-parse', 'HEAD').trim();
  const temps = () => readdirSync(tmpdir()).filter((n) => n.startsWith('alarmops-mutate-')).length;
  const tmpBefore = temps();
  const out = runSpec(dir, { sha, test: ['npm', 'test'], install: false });
  assert.deepEqual([...out.tampered].sort(), ['claude', 'config']);
  assert.equal(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'), '{}');
  assert.match(git('config', 'user.name'), /t/);
  assert.equal(temps(), tmpBefore, 'temp folder removed');
});

test('CLI takes exactly one JSON argument', () => {
  const r = spawnSync(process.execPath, [TOOL], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  const r2 = spawnSync(process.execPath, [TOOL, '{"sha":"x"}'], { encoding: 'utf8' });
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /sha/);
});
