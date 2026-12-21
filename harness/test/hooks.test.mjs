// node --test tools/claude-next/test/hooks.test.mjs  (Linux에서 실행, #289)
// 대상은 harness/hooks/guard.mjs 이다. readonly-bash 자체의 거부 시험은 readonly.test.mjs(#294).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

// #294 후속(12/9): 강제 푸시 검사는 그 git push 명령 덩어리만 보고, -f는 소문자만.
test('guard: force push — later -F on the same line is not a force push', () => {
  for (const c of [
    'git push -u origin feat/x && git commit -F m.txt',
    'git push -u origin feat/x && grep -F x a',
    'git push -u origin feat/x; ls -F',
    'git push -u origin feat/x | grep -F remote',
    'git push -u origin feat/x 2>&1 | tail -f',
    'git push -u origin feat/x\ngit diff -f',
    'git push --force-with-lease origin feat/x',
    'git push --force-with-lease --force-if-includes origin feat/x',
    'git push --follow-tags origin feat/x',
    'git push -u origin feat/x && git log --format=%f -1',
    'git push -u origin feat/x 2>&1 | tail -3',
    'git push -u origin feat/x &>/dev/null && tail -f log',
    'git push -u origin feat/x |& grep -F remote',
    "git push -u origin 'feat/x' && git commit -F m.txt",
    'git -C /home/user/alarmops push -u origin feat/x 2>&1',
  ]) ok(guardBash(c), c);
});

test('guard: force push — every form is blocked', () => {
  for (const c of [
    'git push -f origin feat/x',
    'git push -uf origin feat/x',
    'git push -fu origin feat/x',
    'git push origin feat/x -f',
    'git push --force origin feat/x',
    'git push origin feat/x --force',
    'git push origin +feat/x',
    'git push origin +HEAD:feat/x',
    "git push origin '+feat/x'",
    'git -C /home/user/alarmops push -f origin feat/x',
    'git status && git push -f origin feat/x',
    'git commit -F m.txt && git push -f origin feat/x',
    'git push -u origin a; git push -f origin b',
    'git push --force-with-lease --force origin feat/x',
    // security 1차 검토 [차단] A: 리다이렉션·따옴표 안의 & | 뒤
    'git push origin feat/x 2>&1 --force',
    'git push origin feat/x >/dev/null 2>&1 -f',
    'git push &>/dev/null -f origin feat/x',
    "git push 'https://h/r.git?a=1&b=2' -f HEAD:feat/x",
    "git push -o 'ci.a=1|2' origin feat/x --force",
    'git push origin "a;b" -f',
    // [차단] B: git 대소문자
    'Git push -f origin feat/x',
    'GIT push --force origin feat/x',
    'GIT.EXE push -f origin feat/x',
    // [권고] C: 줄 잇기, 따옴표·이스케이프로 감싼 플래그, 값이 안 보이는 인자
    'git push origin feat/x \\\n  --force',
    'git push origin feat/x \\\r\n  -f',
    "git push '-f' origin feat/x",
    'git push "--force" origin feat/x',
    'git push origin \\+feat/x',
    "git push origin '+'feat/x",
    'git push origin ""+feat/x',
    "git push --for''ce origin feat/x",
    'F=-f; git push $F origin feat/x',
    'git push "$F" origin feat/x',
    'git push ${IFS}-f origin feat/x',
  ]) denied(guardBash(c), c);
});

// security 2차 검토 [권고] 1~3
test('guard: push words — >|, process substitution, brace expansion, split main', () => {
  for (const c of [
    'git push origin feat/x >| out.log --force',
    'git push <(echo a|cat) -f origin feat/x',
    'git push -{f,} origin feat/x',
    'git push origin feat/x --{force,}',
    'git push origin feat/x --forc{e,e}',
    "git push origin ma''in",
    'git push origin ma\\in',
    'git push origin HEAD:ma"in"',
    'git push origin ma{in,}',
    "git push origin 'refs/heads/'main",
    "git push --a''ll origin",
  ]) denied(guardBash(c), c);
  ok(guardBash('git push -u origin feat/x >| out.log'));
  ok(guardBash('(git push -u origin feat/x)'));
});

// security 3차 [권고]: 따옴표 안의 git push 글자는 그 따옴표 안만 보고, $·{·( 검사는 하지 않는다. --al·--mir 약어.
test('guard: git push text inside quotes', () => {
  for (const c of [
    'git commit -m "fix: git push 규칙 (#294)"',
    'git commit -m "docs: git push 설명"\ngit checkout main',
    'gh pr create --body "... git push {x} ..."',
    "echo 'git push $X (y)' && git push -u origin feat/x",
    'git commit -m "git push 오탐" && git push -u origin feat/x 2>&1',
  ]) ok(guardBash(c), c);
  for (const c of [
    'bash -c "git push -f origin feat/x"',
    "sh -c 'git push --force origin feat/x'",
    'bash -c "git push origin +feat/x; echo ok"',
    'git push --al origin',
    'git push --mir origin',
    'git push --mirro origin',
    // security 4차 [차단] 1: 따옴표 상태 오인(주석·$'…'·heredoc의 아포스트로피)
    "echo ok # it's\ngit push origin 'feat/x' -f",
    "echo $'it\\'s'; git push origin 'x' --force",
    "cat <<EOF\nit's\nEOF\ngit push origin \"x\" -f",
    // [차단] 2: 감싸는 명령 안의 리다이렉션·따옴표 안 구분자·'\\'' 관용구
    'ssh host "git push origin x 2>&1 --force"',
    'powershell -Command "git push &>/dev/null -f origin x"',
    "docker exec c \"git push 'a;b' -f\"",
    "ssh host 'git push origin '\\''x'\\'' -f'",
    'ssh host "git push origin main"',
  ]) denied(guardBash(c), c);
});

test('guard: main push — git is case-insensitive (Windows)', () => {
  denied(guardBash('Git push origin main'));
  denied(guardBash('GIT.EXE push origin main'));
  ok(guardBash('Git push -u origin feat/x'));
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
  denied(guardTool('Edit', '/x/.claude/tools/mutate.mjs'));
  denied(guardTool('Write', '/x/.claude/agents/security.md'));
  ok(guardTool('Read', '/x/.claude/settings.json'));
  denied(guardTool('Read', '/x/key.pem'));
});

test('guard: unreadable input fails closed', () => {
  const r = spawnSync(process.execPath, [join(HOOKS, 'guard.mjs')], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 2);
  for (const input of ['null', '42', '"x"']) {
    const n = spawnSync(process.execPath, [join(HOOKS, 'guard.mjs')], { input, encoding: 'utf8' });
    assert.equal(n.status, 2, input);
  }
});

// ---------------- read-only subagents through guard (#294) ----------------
// 서브에이전트 frontmatter hook은 클라우드 세션에서 돌지 않았다(#298 댓글). settings.json의 guard는 돌고,
// 입력의 agent_type으로 어느 서브에이전트인지 안다. guard가 readonly-bash.mjs를 같은 프로필로 부른다.
const asAgent = (agent_type, command) => run('guard.mjs', [], { tool_name: 'Bash', tool_input: { command }, agent_type, agent_id: 'a1' });

test('guard: pr-auditor gets the mutate profile (audit + mutate tool)', () => {
  denied(asAgent('pr-auditor', "sed -i 's/a/b/' hookcheck.txt"), 'sed -i');
  denied(asAgent('pr-auditor', 'echo x > f.txt'), 'redirect');
  denied(asAgent('pr-auditor', 'npm test'), 'npm test is verify only');
  denied(asAgent('pr-auditor', 'git commit -m x'), 'git write');
  const r = asAgent('pr-auditor', "sed -i 's/a/b/' f");
  assert.match(r.err, /readonly-bash:mutate/);
  ok(asAgent('pr-auditor', 'git log --oneline -3'));
  ok(asAgent('pr-auditor', 'git diff HEAD~1 -- src | head -50'));
});

test('guard: security and docs-auditor get the audit profile', () => {
  for (const a of ['security', 'docs-auditor']) {
    ok(asAgent(a, 'git log --oneline -3'), a);
    ok(asAgent(a, 'git diff HEAD~1 --stat'), a);
    denied(asAgent(a, "sed -i 's/a/b/' f"), a);
    denied(asAgent(a, 'echo x > f'), a);
    assert.match(asAgent(a, 'touch f').err, /readonly-bash:audit/);
  }
});

test('guard: a prefixed agent_type maps by its last segment', () => {
  denied(asAgent('project:security', 'touch f'));
  ok(asAgent('project:security', 'git log -1'));
  ok(asAgent('project:backend', 'touch f'));
});

test('guard: verifier gets the verify profile', () => {
  ok(asAgent('verifier', 'npm test'));
  denied(asAgent('verifier', "sed -i 's/a/b/' f"), 'sed -i');
  denied(asAgent('verifier', 'rm f'), 'rm');
});

test('guard: other sessions and agents keep their behavior', () => {
  ok(guardBash("sed -i 's/a/b/' f"), 'hub (no agent_type)');
  ok(asAgent('backend', "sed -i 's/a/b/' f"), 'code agent');
  ok(asAgent('qa-ux', 'echo "| x |" >> docs/qa/results.md'), 'qa-ux records results');
  denied(asAgent('backend', 'git push origin ' + 'ma' + 'in'), 'main push still blocked for agents');
});

test('guard: missing readonly-bash fails closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  copyFileSync(join(HOOKS, 'guard.mjs'), join(dir, 'guard.mjs'));
  const payload = { tool_name: 'Bash', tool_input: { command: 'git log' }, agent_type: 'pr-auditor' };
  const r = spawnSync(process.execPath, [join(dir, 'guard.mjs')], { input: JSON.stringify(payload), encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr);
  const hub = spawnSync(process.execPath, [join(dir, 'guard.mjs')], { input: JSON.stringify({ ...payload, agent_type: undefined }), encoding: 'utf8' });
  assert.equal(hub.status, 0, 'hub does not need readonly-bash');
});

test('guard: whoami diagnostic shows agent_type', () => {
  const sub = asAgent('pr-auditor', ': guard-whoami');
  denied(sub);
  assert.match(sub.err, /agent_type=pr-auditor/);
  const hub = guardBash(': guard-whoami');
  denied(hub);
  assert.match(hub.err, /agent_type=\(none\)/);
});

test('runtime harness paths reject edits but allow review', () => {
  denied(guardTool('Edit', '/repo/harness/hooks/guard.mjs'));
  denied(guardTool('Write', 'C:\\repo\\HARNESS\\tools\\mutate.mjs'));
  denied(guardTool('MultiEdit', 'harness/temp/../hooks/readonly-bash.mjs'));
  denied(run('guard.mjs', [], { tool_name: 'NotebookEdit', tool_input: { notebook_path: 'harness/hooks/guard.mjs' } }));
  ok(guardTool('Read', 'harness/tools/mutate.mjs'));
  ok(guardTool('Edit', 'harness/test/layout.test.mjs'));
});


// ---------------- #394: PR 병합은 대상 커밋(sha)을 고정해야 한다 ----------------
const SHA = 'a'.repeat(40);
const MERGE = 'repos/hkjs96/alarmops/pulls/392/merge';

test('guard: PR merge API without a pinned sha is blocked (#394)', () => {
  for (const c of [
    `gh api -X PUT ${MERGE}`,
    `gh api --method PUT ${MERGE}`,
    `gh api --method=PUT ${MERGE}`,
    `gh api -XPUT ${MERGE}`,
    `gh api -X put ${MERGE}`,
    `gh api -X PUT /${MERGE}`,
    `gh api -X PUT "${MERGE}"`,
    `gh api ${MERGE} -X PUT`,
    `gh api -X PUT ${MERGE} -f merge_method=squash`,
    `gh api -X PUT ${MERGE} -f sha=${SHA.slice(0, 7)}`,
    `gh api -X PUT ${MERGE} -f sha=`,
    `gh api -X PUT ${MERGE} -f sha=$HEAD_SHA`,
    `gh api -X PUT ${MERGE} -f sha=$(git rev-parse HEAD)`,
    `gh api -X PUT ${MERGE} -f commit_title=sha=${SHA}`,
    `gh api -X PUT ${MERGE} --input body.json`,
    `gh api -X "$METHOD" ${MERGE}`,
    `gh api -X PUT repos/o/r/pulls/$N/merge`,
    `gh api -X PUT repos/o/r/pulls/392/ccr/auto_merge`,
    `gh api -X PUT repos/o/r/pulls/392/ccr/auto_merge -f merge_method=squash`,
    `gh api -X PUT repos/o/r/pulls/392/auto_merge`,
    `gh api \\\n  -X PUT \\\n  ${MERGE}`,
    `gh api -X PUT \\\n  ${MERGE} \\\n  -f merge_method=squash`,
    `gh api --method \\\n  PUT ${MERGE}`,
    `gh api -X PUT ${MERGE} && echo -f sha=${SHA}`,
    `echo ok; gh api -X PUT ${MERGE}`,
    `gh pr merge 392`,
    `gh pr merge 392 --squash`,
    `gh pr merge 392 --squash --match-head-commit ${SHA.slice(0, 7)}`,
  ]) denied(guardBash(c), c);
});

test('guard: PR merge API with a pinned 40-char sha passes (#394)', () => {
  for (const c of [
    `gh api -X PUT ${MERGE} -f sha=${SHA}`,
    `gh api -X PUT ${MERGE} -F sha=${SHA}`,
    `gh api -X PUT ${MERGE} -f merge_method=squash -f sha=${SHA}`,
    `gh api -X PUT ${MERGE} -f sha=${SHA} -f merge_method=squash`,
    `gh api --method PUT ${MERGE} --field sha=${SHA}`,
    `gh api --method PUT ${MERGE} --raw-field sha=${SHA}`,
    `gh api -XPUT ${MERGE} -f sha=${SHA}`,
    `gh api -X PUT ${MERGE} -f "sha=${SHA}"`,
    `gh api -X PUT ${MERGE} -f 'sha=${SHA}'`,
    `gh api -X PUT ${MERGE} -f sha=${SHA.toUpperCase()}`,
    `gh api \\\n  -X PUT \\\n  ${MERGE} \\\n  -f merge_method=squash \\\n  -f sha=${SHA}`,
    `gh api -X PUT repos/o/r/pulls/392/ccr/auto_merge -f merge_method=squash -f sha=${SHA}`,
    `gh pr merge 392 --squash --match-head-commit ${SHA}`,
    `gh pr merge 392 --squash --match-head-commit=${SHA}`,
  ]) ok(guardBash(c), c);
});

test('guard: reads and non-merge calls on pulls are not blocked (#394)', () => {
  for (const c of [
    'gh api repos/hkjs96/alarmops/pulls/392',
    'gh api repos/hkjs96/alarmops/pulls/392 --jq .head.sha',
    `gh api ${MERGE}`,
    `gh api ${MERGE} -i`,
    `gh api -X GET ${MERGE}`,
    `gh api --method GET ${MERGE}`,
    `gh api ${MERGE} --jq .merged`,
    'gh api repos/hkjs96/alarmops/pulls/392/files --paginate',
    'gh api repos/hkjs96/alarmops/pulls -f title=t -f head=agent/x -f base=main -f body=b',
    'gh api -X PATCH repos/hkjs96/alarmops/pulls/392 -f title=t',
    'gh api -X DELETE repos/hkjs96/alarmops/pulls/392/ccr/auto_merge',
    'gh api -X PUT repos/hkjs96/alarmops/issues/392/labels -f labels[]=gate:ready',
    'gh pr view 392',
    'gh pr checks 392',
    'gh pr list --state merged',
    'git log --merges origin/main',
    'git merge --no-ff origin/main',
  ]) ok(guardBash(c), c);
});

test('guard: sha rule does not let a separate command supply the sha (#394)', () => {
  denied(guardBash(`gh api -X PUT ${MERGE}; echo sha=${SHA}`));
  denied(guardBash(`gh api -X PUT ${MERGE} | cat -f sha=${SHA}`));
  ok(guardBash(`gh api -X PUT ${MERGE} -f sha=${SHA} && gh api repos/o/r/pulls/392`));
  ok(guardBash(`gh api repos/o/r/pulls/392 && gh api -X PUT ${MERGE} -f sha=${SHA}`));
});

// ---------------- #394 review fixes (security [차단] 1, 2 and [권고]) ----------------
test('guard: -X=PUT and --method=PUT are read as PUT (#394)', () => {
  for (const c of [`gh api -X=PUT ${MERGE}`, `gh api -X=put ${MERGE}`, `gh api --method=PUT ${MERGE}`, `gh api ${MERGE} -X=PUT -f merge_method=squash`]) denied(guardBash(c), c);
  ok(guardBash(`gh api -X=PUT ${MERGE} -f sha=${SHA}`));
  ok(guardBash(`gh api --method=PUT ${MERGE} -f sha=${SHA}`));
  ok(guardBash(`gh api -X=GET ${MERGE}`));
});

test('guard: variable or command-substitution path with a possible PUT is blocked unless a literal sha is present (#394)', () => {
  for (const c of [
    'P=repos/o/r/pulls/1/merge; gh api -X PUT "$P"',
    'gh api -X PUT "$P"',
    'gh api -X PUT $(echo repos/o/r/pulls/1/merge)',
    'gh api -X PUT `echo repos/o/r/pulls/1/merge`',
    'gh api -X PUT "repos/o/r/pulls/${N}/merge"',
    'gh api --method PUT repos/o/r/pulls/$N/merge',
    'gh api -XPUT "$P" -f merge_method=squash',
    'gh api -X "$M" "$P"',
  ]) denied(guardBash(c), c);
  // decided behaviour: a literal 40-hex sha in the same call lets a variable path through (the pin still holds)
  ok(guardBash(`gh api -X PUT "$P" -f sha=${SHA}`));
  ok(guardBash(`P=repos/o/r/pulls/1/merge; gh api -X PUT "$P" -f sha=${SHA}`));
  // a variable sha does not count
  denied(guardBash('gh api -X PUT "$P" -f sha=$S'));
  // no PUT possible: GET or no method with a variable path, or a variable only in a field value or header
  ok(guardBash('gh api "$P"'));
  ok(guardBash('gh api -X GET "$P"'));
  ok(guardBash('gh api -X PUT repos/o/r/issues/1/labels -f "name=$X"'));
  ok(guardBash('gh api -X POST repos/o/r/issues/1/comments -F body=@"$F"'));
});

test('guard: GraphQL merge mutations are blocked (#394)', () => {
  for (const c of [
    `gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:"X"}) { clientMutationId } }'`,
    `gh api graphql -f query='mutation { enablePullRequestAutoMerge(input:{pullRequestId:"X"}) { clientMutationId } }'`,
    `gh api graphql -F query=@q.graphql -f x=mergePullRequest`,
  ]) denied(guardBash(c), c);
  ok(guardBash(`gh api graphql -f query='query { viewer { login } }'`));
});

// ---------------- #394 review round 2 ----------------
test('guard: --input on a merge-capable PUT is blocked even with a literal sha (#394)', () => {
  for (const c of [
    `gh api -X PUT ${MERGE} --input body.json -f sha=${SHA}`,
    `gh api --input - -X PUT ${MERGE} -f sha=${SHA}`,
    `gh api -X PUT "$P" --input=body.json -f sha=${SHA}`,
    `gh api --method PUT ${MERGE} --input body.json -f sha=${SHA}`,
  ]) denied(guardBash(c), c);
  ok(guardBash(`gh api -X PUT ${MERGE} -f sha=${SHA}`));
  ok(guardBash(`gh api ${MERGE} --input body.json`)); // no PUT: GET with --input is not a merge
});

test('guard: gh api graphql with a query from @file or --input is blocked (#394)', () => {
  for (const c of [
    'gh api graphql -F query=@q.graphql',
    'gh api graphql -f query=@q.graphql',
    'gh api graphql --input q.json',
    'gh api graphql --input -',
  ]) denied(guardBash(c), c);
  ok(guardBash(`gh api graphql -f query='query { viewer { login } }'`));
});
