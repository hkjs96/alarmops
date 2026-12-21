// node --test .github/scripts/rehearsal/docs.test.mjs   (#334, D-70)
// The human-facing text must say the same thing as the scripts, letter for letter (pitfalls.md "문서와 스크립트"), and the new files must be
// wired into CI and CODEOWNERS. Needs no node_modules.
//   lib.mjs also exports  STEP_TITLES = { 0: '...', ..., 5: '...' }   and   NEXT = { 'step.code': 'text that names a GO-LIVE section' }
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as lib from './lib.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (p) => readFileSync(`${root}${p}`, 'utf8');
const goLive = read('docs/GO-LIVE.md');
const e2e = read('docs/qa/rehearsal-e2e.md');

const section = (text, headingRe) => {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => headingRe.test(l));
  assert.ok(i >= 0, `heading ${headingRe}`);
  let j = i + 1;
  while (j < lines.length && !/^###? /.test(lines[j])) j++;
  return lines.slice(i, j).join('\n');
};

test('GO-LIVE has the 4-8 section, linked from the closing summary (lines 1-596 are pinned by test_identity_secrets_422)', () => {
  assert.match(goLive, /^### 4-8\. \[사람\] 리허설 자동 실행/m);
  assert.match(goLive.split('## 진행 순서 요약')[1], /4-8/);
});

test('GO-LIVE 4-8 names every value, role, stack, environment and workflow the setup needs', () => {
  const s = section(goLive, /^### 4-8\./);
  for (const w of ['infra/rehearsal-ci/rehearsal-ci.yaml', 'alarmops-rehearsal-ci', 'AlarmOpsRehearsal-CI', 'CAPABILITY_NAMED_IAM',
    'GitHubOidcProviderArn', 'GitHubRepo', 'REHEARSAL_ROLE_ARN', 'REHEARSAL_CUSTOMER_ID', 'rehearsal', 'Variables',
    'rehearsal-e2e', 'Run workflow', 'rehearsal-resume-tick', 'iam simulate-principal-policy', 'delete-stack',
    'Deployment branches', '09:30', '16:30', 'Ack']) {
    assert.ok(s.includes(w), `4-8 mentions ${w}`);
  }
  assert.match(s, /환경 \*\*변수\*\*|Environment variables/);
  assert.doesNotMatch(s, /후속 PR|나중에/, 'no "later" promise without an issue number');
});

test('GO-LIVE 4-8: the REHEARSAL_CUSTOMER_ID variable is put in the dev environment, the role variable in rehearsal', () => {
  const s = section(goLive, /^### 4-8\./);
  assert.match(s, /`dev`[^\n]*REHEARSAL_CUSTOMER_ID|REHEARSAL_CUSTOMER_ID[^\n]*`dev`/);
  assert.match(s, /`rehearsal`[^\n]*REHEARSAL_ROLE_ARN|REHEARSAL_ROLE_ARN[^\n]*`rehearsal`/);
});

test('GO-LIVE "막혔을 때 (4단계)" has the twelve rows qa-ux asked for', () => {
  const tableRows = section(goLive, /^### 막혔을 때 \(4단계\)/).split('\n').filter((l) => l.startsWith('| '));
  const need = [
    ['리허설', 'AssumeRoleWithWebIdentity'],
    ['리허설', 'REHEARSAL_ROLE_ARN', '변수'],
    ['리허설', 'AccessDenied'],
    ['리허설', '`db`', '승인'],
    ['리허설', '단계 1', '20분'],
    ['리허설', '단계 2', '인시던트'],
    ['리허설', '단계 3', 'SENT', 'UNREACHABLE'],
    ['리허설', '단계 3', 'SKIP'],
    ['리허설', '단계 4', 'RESOLVED', 'TickHeartbeat'],
    ['리허설', '단계 5', 'SKIP'],
    ['리허설', '틱', 'rehearsal-resume-tick'],
    ['리허설', 'SEV_1', 'SEV_3', 'Ack'],
  ];
  for (const toks of need) assert.ok(tableRows.some((r) => toks.every((t) => r.includes(t))), `row with ${toks.join(' + ')}`);
});

test('every step title and verdict label of the summary is written the same way in docs/qa/rehearsal-e2e.md', () => {
  const s = section(e2e, /^## 자동 실행/);
  for (const id of [0, 1, 2, 3, 4, 5]) assert.ok(s.includes(lib.STEP_TITLES[id]), `title of step ${id}: ${lib.STEP_TITLES[id]}`);
  for (const w of ['결론:', '전체 PASS', '확인 필요', '정리:', 'PASS', 'SKIP', 'FAIL', 'rehearsal-e2e', 'rehearsal-resume-tick', 'Run workflow']) assert.ok(s.includes(w), w);
});

test('rehearsal-e2e.md says when to run, what notifications arrive and what to do with them, and gives a copy line for #292', () => {
  const s = section(e2e, /^## 자동 실행/);
  assert.match(s, /평일 09:30/);
  assert.match(s, /16:30/);
  assert.match(s, /\[SEV_1\]/);
  assert.match(s, /\[SEV_3\]/);
  assert.match(s, /Ack/);
  assert.match(s, /```[\s\S]*#292[\s\S]*```/, 'a code block with a line to paste into #292');
  assert.match(s, /사람 확인|사람이/);
  assert.match(s, /시나리오 6|10시 요약/);
});

test('every next-action text in the script names a GO-LIVE section that exists', () => {
  const headings = new Set([...goLive.matchAll(/^###? (\d-\d+)\./gm)].map((m) => m[1]));
  const stage = new Set([...goLive.matchAll(/^## (\d)단계/gm)].map((m) => m[1]));
  for (const [k, text] of Object.entries(lib.NEXT)) {
    const refs = [...String(text).matchAll(/GO-LIVE (\d(?:-\d+)?)/g)].map((m) => m[1]);
    assert.ok(refs.length >= 1 || /정상/.test(text), `${k} names a section or says it is normal`);
    for (const r of refs) assert.ok(headings.has(r) || stage.has(r), `${k}: GO-LIVE ${r} exists`);
  }
});

test('DECISIONS D-70 has the 12/21 correction line (Ack by a person, run by a person, the two cron.alter_job statements)', () => {
  const s = section(read('docs/decisions/DECISIONS.md'), /^### D-70 /);
  assert.match(s, /12\/21 보정/);
  assert.match(s, /Ack/);
  assert.match(s, /cron\.alter_job/);
  assert.match(s, /Run workflow|사람이 실행|사람 실행/);
});

test('CONFIG-VARIABLES lists the two rehearsal variables outside the 31-name table', () => {
  const doc = read('docs/CONFIG-VARIABLES.md');
  const s = section(doc, /^## 리허설 환경 변수/);
  for (const w of ['REHEARSAL_ROLE_ARN', 'REHEARSAL_CUSTOMER_ID', '`rehearsal`', '`dev`', '넣지 않는다']) assert.ok(s.includes(w), w);
  const table = doc.split('## 리허설 환경 변수')[0].split('\n').filter((l) => l.startsWith('| `'));
  assert.ok(!table.some((l) => /REHEARSAL_/.test(l)), 'the 31-name table is unchanged');
});

test('CODEOWNERS names the new paths explicitly', () => {
  const c = read('.github/CODEOWNERS');
  for (const p of ['/.github/workflows/rehearsal-e2e.yml', '/.github/workflows/rehearsal-resume-tick.yml', '/.github/scripts/rehearsal/', '/infra/rehearsal-ci/']) {
    assert.match(c, new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\s+@hkjs96`, 'm'), p);
  }
});

test('ci.yml: the infra job lints the template and runs the rehearsal tests; the docs tests are in the same glob', () => {
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /cfn-lint [^\n]*infra\/rehearsal-ci\/rehearsal-ci\.yaml/);
  assert.match(ci, /node --test [^\n]*\.github\/scripts\/rehearsal\/\*\.test\.mjs/);
});

test('ci-changes.sh: the new paths run the infra job (workflows run everything)', () => {
  const run = (files) => {
    const r = spawnSync('bash', [`${root}.github/scripts/ci-changes.sh`, '--stdin'], { input: files.join('\0') + '\0', env: { ...process.env, EVENT_NAME: 'pull_request' }, encoding: 'utf8' });
    return Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
  };
  let o = run(['infra/rehearsal-ci/rehearsal-ci.yaml']);
  assert.equal(o.infra, 'true');
  assert.equal(o.all, 'false');
  o = run(['.github/scripts/rehearsal/db.mjs']);
  assert.equal(o.infra, 'true');
  assert.equal(o.all, 'false');
  o = run(['.github/workflows/rehearsal-e2e.yml']);
  assert.equal(o.all, 'true');
  o = run(['.github/workflows/rehearsal-resume-tick.yml']);
  assert.equal(o.all, 'true');
});

// #443 review: the cleanup line values the code can print are all in the e2e doc, and GO-LIVE says when the cleanup does not touch the tick.
test('e2e doc lists every cleanup value; GO-LIVE says 건드리지 않음 and keeps the wrong-branch cause out of the AssumeRole row', () => {
  const s = section(e2e, /^## 자동 실행/);
  for (const w of ['켜짐', '정지됨', '건드리지 않음', '없음', 'ALARM 남음', '비움', '대기', '확인 못 함']) assert.ok(s.includes(w), w);
  const g = section(goLive, /^### 4-8\./);
  assert.match(g, /틱: 건드리지 않음/);
  assert.match(g, /tick_off/);
  const rows = section(goLive, /^### 막혔을 때 \(4단계\)/).split('\n').filter((l) => l.startsWith('| '));
  assert.ok(!rows.find((r) => r.includes('AssumeRoleWithWebIdentity') && r.includes('리허설'))?.includes('main이 아닌 브랜치'));
  for (const toks of [['리허설', '건너뛰어짐', 'main'], ['리허설', '`db`', 'DEV_DIRECT_URL'], ['리허설', '`pause_failed`'], ['리허설', '`hold`']]) assert.ok(rows.some((r) => toks.every((t) => r.includes(t))), toks.join('+'));
});
