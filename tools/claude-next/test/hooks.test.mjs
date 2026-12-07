// node --test tools/claude-next/test  (apply 전에 사람이 실행, #289)
// 대상은 tools/claude-next/hooks 의 파일이다(.claude 원본 아님).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks');
const MAIN_TREE = '/home/user/alarmops';

function run(hook, args, payload) {
  const r = spawnSync(process.execPath, [join(HOOKS, hook), ...args], { input: JSON.stringify(payload), encoding: 'utf8' });
  return { code: r.status, err: r.stderr };
}
const guardBash = (command) => run('guard.mjs', [], { tool_name: 'Bash', tool_input: { command } });
const guardTool = (tool_name, file_path) => run('guard.mjs', [], { tool_name, tool_input: { file_path } });
const ro = (profile, command) => run('readonly-bash.mjs', [profile], { tool_name: 'Bash', tool_input: { command } });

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

// ---------------- readonly-bash ----------------
let base, scratch, wt, outside, link;
before(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'claude-')));
  scratch = join(base, 'proj', 'sess', 'scratchpad');
  wt = join(scratch, 'wt-1');
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(wt, 'a.txt'), 'hello\n');
  outside = join(base, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'b.txt'), 'x\n');
  link = join(scratch, 'link');
  symlinkSync(outside, link);
});
after(() => rmSync(base, { recursive: true, force: true }));

test('readonly verify: scratchpad worktree commands allowed', () => {
  ok(ro('verify', `git worktree add --detach ${scratch}/wt-2 HEAD`));
  ok(ro('verify', `git worktree remove --force ${wt}`));
  ok(ro('verify', 'git worktree prune'));
  ok(ro('verify', `git -C ${wt} status`));
  ok(ro('verify', `git -C ${wt} diff`));
  ok(ro('verify', `git -C ${wt} apply ${scratch}/mut.patch`));
  ok(ro('verify', `git -C ${wt} checkout -- .`));
  ok(ro('verify', `sed -i 's/hello/bye/' ${wt}/a.txt`));
  ok(ro('verify', `sed -i 's/a/b/;s/c/d/' ${wt}/a.txt && git -C ${wt} diff`));
  ok(ro('verify', `perl -i -pe 's/hello/bye/' ${wt}/a.txt`));
});

test('readonly verify: main tree and other paths stay denied', () => {
  denied(ro('verify', `sed -i 's/a/b/' ${MAIN_TREE}/README.md`));
  denied(ro('verify', `perl -i -pe 's/a/b/' ${MAIN_TREE}/README.md`));
  denied(ro('verify', `git -C ${MAIN_TREE} checkout -- .`));
  denied(ro('verify', `git -C ${MAIN_TREE} apply x.patch`));
  denied(ro('verify', `git -C ${MAIN_TREE} diff`));
  denied(ro('verify', `git worktree add ${MAIN_TREE}/wt HEAD`));
  denied(ro('verify', `git worktree remove ${MAIN_TREE}`));
  denied(ro('verify', `sed -i 's/a/b/' ${outside}/b.txt`));
  denied(ro('verify', 'git apply x.patch'));
  denied(ro('verify', "sed -i 's/a/b/' a.txt"), 'relative path');
  denied(ro('verify', `sed -i 's/a/b/' ${wt}/a.txt ${MAIN_TREE}/README.md`), 'mixed files');
  denied(ro('verify', `sed -i 's/a/b/' ${wt}/a.txt; rm -rf ${MAIN_TREE}`), 'chained rm');
  denied(ro('verify', `sed -i 's/a/b/' ${wt}/a.txt > ${MAIN_TREE}/x`), 'redirect');
});

test('readonly verify: dotdot and symlink escapes denied', () => {
  denied(ro('verify', `sed -i 's/a/b/' ${wt}/../../../../../../..${MAIN_TREE}/README.md`));
  denied(ro('verify', `sed -i 's/a/b/' ${scratch}/../outside/b.txt`));
  denied(ro('verify', `git -C ${scratch}/wt-1/../../.. checkout -- .`));
  denied(ro('verify', `sed -i 's/a/b/' ${link}/b.txt`), 'symlink out of scratchpad');
  denied(ro('verify', `git -C ${link} checkout -- .`), 'symlink -C');
  denied(ro('verify', `git worktree add ${link}/wt HEAD`), 'symlink add');
});

test('readonly audit profile unchanged', () => {
  denied(ro('audit', `git worktree add ${scratch}/wt-2 HEAD`));
  denied(ro('audit', `sed -i 's/hello/bye/' ${wt}/a.txt`));
  denied(ro('audit', `git -C ${wt} checkout -- .`));
  denied(ro('audit', `git -C ${wt} status`));
  ok(ro('audit', 'git log --oneline -3 && git diff HEAD~1 | head'));
  ok(ro('audit', 'cat README.md | wc -l'));
  denied(ro('audit', 'npm test'));
  denied(ro('audit', 'echo x > a.txt'));
  denied(ro('audit', 'rm a.txt'));
});

test('readonly verify: existing behavior kept', () => {
  ok(ro('verify', 'npm test'));
  ok(ro('verify', 'node --test x'));
  ok(ro('verify', 'git log --oneline'));
  denied(ro('verify', 'git push origin x'));
  denied(ro('verify', 'rm -rf x'));
  denied(ro('verify', 'echo x > a.txt'));
  denied(ro('verify', 'sed -i s/a/b/ a.txt'));
  denied(ro('verify', 'aws s3 ls'));
  denied(ro('verify', 'cat .env'));
  denied(ro('verify', 'make deploy'));
});

test('readonly verify: scratchpad scripts cannot run commands or write elsewhere', () => {
  denied(ro('verify', `perl -i -pe 'system("rm -rf /")' ${wt}/a.txt`));
  denied(ro('verify', `perl -i -pe 's/a/system("x")/e' ${wt}/a.txt`));
  denied(ro('verify', `sed -i 's/a/b/w ${MAIN_TREE}/x' ${wt}/a.txt`));
  denied(ro('verify', `sed -i '1e id' ${wt}/a.txt`));
  denied(ro('verify', `git worktree add -b newbranch ${scratch}/wt-3 HEAD`));
  denied(ro('verify', `git -C ${wt} diff --output=${MAIN_TREE}/x`));
  denied(ro('verify', `git -C ${wt} commit -am x`));
});
