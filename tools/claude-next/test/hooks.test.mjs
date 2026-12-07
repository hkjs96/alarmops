// node --test tools/claude-next/test/hooks.test.mjs  (Linux에서 실행, #289)
// 대상은 tools/claude-next/hooks/guard.mjs 이다(.claude 원본 아님). 1단계 범위(#293): readonly-bash 는 바꾸지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks');

function run(hook, args, payload) {
  const r = spawnSync(process.execPath, [join(HOOKS, hook), ...args], { input: JSON.stringify(payload), encoding: 'utf8' });
  return { code: r.status, err: r.stderr };
}
const guardBash = (command) => run('guard.mjs', [], { tool_name: 'Bash', tool_input: { command } });
const guardTool = (tool_name, file_path) => run('guard.mjs', [], { tool_name, tool_input: { file_path } });

const ok = (r, why) => assert.equal(r.code, 0, `${why ?? 'should pass'}: ${r.err}`);
const denied = (r, why) => assert.equal(r.code, 2, why ?? 'should be blocked');

// ---------------- guard ----------------
test('guard: allowed commands that merely mention main', () => {
  ok(guardBash('git push -u origin fix/x && git log origin/main'));
  ok(guardBash('git push -u origin fix/remove-main-link'));
  ok(guardBash('git push -u origin chore/claude-next'));
  ok(guardBash('git commit -m "main 푸시 오탐 수정"'));
  ok(guardBash('git commit -F msg.txt && git push -u origin feat/x'));
  ok(guardBash('git fetch origin main && git log origin/main..HEAD'));
  ok(guardBash('git log origin/main'));
  ok(guardBash('git push -u origin fix/x 2>&1'));
  ok(guardBash('git commit -m "main 푸시 메모" && git push -u origin fix/x'));
  ok(guardBash('git push -u origin fix/x && git log origin/main'));
  ok(guardBash('git push origin fix/heads-main'));
  ok(guardBash('git push origin fix/main.js'));
  ok(guardBash('git push origin main.js'));
  ok(guardBash('git push origin main-fix 2>&1'));
  ok(guardBash('git commit -m "main 푸시 메모" && git log origin/main..HEAD'));
  ok(guardBash('git status\r\ngit push -u origin fix/x\r\n'));
  ok(guardBash('git push origin fix/main-menu'));
  ok(guardBash('git push origin main-fix'));
  ok(guardBash('git commit -F /tmp/main-푸시-msg.txt'));
  ok(guardBash('git push -u origin fix/x 2>&1 | tail -3'));
});

test('guard: pushes to main/master are blocked', () => {
  for (const c of [
    'git push origin main',
    'git push origin HEAD:main',
    'git push --force origin main',
    'git push origin master',
    'git push origin fix/x:main',
    'git push origin HEAD:refs/heads/main',
    'git push origin refs/heads/main',
    'git push origin +main',
    'git status && git push origin main',
    'git push -u origin fix/x; git push origin main',
    'git push origin main || true',
    'echo hi | git push origin main',
    'git push origin main feat/x',
    'git push origin feat/x main',
    'git -C /home/user/alarmops push origin main',
    'git -c core.x=y push origin main',
    'git --git-dir=/x/.git push origin main',
    'git --git-dir /x/.git push origin main',
    '(git push origin main)',
    '{ git push origin main; }',
    'GIT_TRACE=1 git push origin main',
    'git push origin :main',
    'git push origin x:refs/heads/main',
    'git push origin HEAD:master',
    'git push --all origin',
    'git push --mirror origin',
    'git push --delete origin main',
    'git push -u origin main',
    'git push origin main --force',
    'bash -c "git push origin main"',
    'git push origin "main"',
    '$(git push origin main)',
    'if true; then git push origin main; fi',
    'time git push origin main',
    'env git push origin main',
    'command git push origin main',
    'sudo git push origin main',
    '/usr/bin/git push origin main',
    '"git" push origin main',
    'git.exe push origin main',
    'git push origin main 2>&1',
    'git push origin main &',
    'git push origin main >/dev/null',
    'git push origin main # 메모',
    'git push origin main:main fix/x',
    'git push origin HEAD:heads/main',
    'git push origin main #\u2028x',
    'git push origin main #\u2029x',
    'git push origin HEAD:heads/master',
    "git push -o 'a;b' origin main",
    "git push origin 'x|y' main",
    'git push --push-option="a&&b" origin main',
    'git push origin main>/dev/null',
    'git push origin main>>log',
    'git push origin main</dev/null',
    'git push origin HEAD:main>/dev/null',
    "git push origin 'main'>x",
    'git push origin main;',
    'git push origin x:refs/heads/main',
    'git push origin refs/heads/master',
    'git push 2>&1 origin main',
    'git push >/dev/null origin main',
    'git push 2>/dev/null origin main',
    'git push </dev/null origin main',
    'git push &>/dev/null origin main',
    'git push > /dev/null origin main',
    'git status\r\ngit push origin main\r\n',
    'git push origin main\r\n',
    'git push origin $(echo main)',
    'GIT_SSH_COMMAND="ssh -i k" git push origin main',
    'sh -c "git push origin $B"',
    'eval "git push origin $B"',
    'echo origin main | xargs git push',
    'git push origin `echo main`',
  ]) denied(guardBash(c), c);
});

test('guard: other rules unchanged', () => {
  denied(guardBash('git push --force origin fix/x'), 'force');
  denied(guardBash('git push -f origin fix/x'), 'force -f');
  ok(guardBash('git push --force-with-lease origin fix/x'));
  denied(guardBash('git reset --hard HEAD~1'));
  denied(guardBash('git clean -fd'));
  denied(guardBash('npx prisma db push'));
  denied(guardBash('cat .env'));
  ok(guardBash('cat .env.example'));
  denied(guardBash('cat ~/.aws/credentials'));
  denied(guardBash('aws s3 ls --profile prod-admin'));
  denied(guardBash('aws s3 ls --profile cust-acme'));
  denied(guardBash('sam deploy'));
  denied(guardBash('aws sso login'));
  denied(guardBash('rm -rf /'));
  ok(guardBash('git status'));
});

test('guard: file tools', () => {
  denied(guardTool('Read', '/x/.env'));
  ok(guardTool('Read', '/x/.env.example'));
  denied(guardTool('Edit', '/x/.claude/hooks/guard.mjs'));
  denied(guardTool('Write', '/x/.claude/settings.json'));
  ok(guardTool('Read', '/x/.claude/settings.json'));
  denied(guardTool('Read', '/x/key.pem'));
});

test('guard: unreadable input fails closed', () => {
  const r = spawnSync(process.execPath, [join(HOOKS, 'guard.mjs')], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 2);
});

