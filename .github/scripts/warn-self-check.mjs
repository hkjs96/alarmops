// PR body "자가 점검" check (information only; 12/21 user decision, docs/process/self-check.md).
// Warns when the section is missing, or when one of its nine items is missing, empty, only the template label, only
// "확인함". A bare "해당 없음" counts as filled (12/21: half of the real PRs wrote it for plainly unrelated items;
// warning on it would bury the empty ones). Text inside HTML comments does not count. This never fails the build
// (exit 0 always): the self-check is a tool to cut review round trips, not a merge gate.
//
//   GITHUB_EVENT_PATH=<pull_request event JSON> [BASE_SHA=<base> HEAD_SHA=<head>] node .github/scripts/warn-self-check.mjs
//   (tests: PR_BODY=<body> PR_AUTHOR=<login> instead of the event file)
// The body is read from the event file, not from an environment variable: a 64K-character body can pass the per-string
// limit of the environment (E2BIG) and the step would fail (#440 security review).
//
// Skipped: Dependabot, and pull requests that change only .claude/ (the human apply PRs of tools/claude-next).
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Workflow-command escaping (GitHub toolkit). Messages here are fixed text plus item numbers; no body text is echoed.
const escData = (v) => String(v).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

const ITEMS = 9;
const EMPTY_WORDS = /^(확인함?\.?|확인 완료|완료|ok|okay|done|yes|y|-|—|✅|✔️?|o)$/i;

function templateLabels() {
  try {
    const t = readFileSync(fileURLToPath(new URL('../pull_request_template.md', import.meta.url)), 'utf8');
    const labels = new Map();
    for (const line of t.split('\n')) {
      const m = /^([1-9])\.\s+(.*\S)\s*$/.exec(line);
      if (m) labels.set(Number(m[1]), m[2]);
    }
    return labels;
  } catch {
    return new Map();
  }
}

function onlyClaudeChanges(env) {
  const { BASE_SHA: base, HEAD_SHA: head } = env;
  if (!base || !head) return false;
  // --no-renames: a file moved into .claude/ also lists its old path, so it is not a .claude-only change.
  const r = spawnSync('git', ['diff', '--name-only', '--no-renames', '-z', '--end-of-options', `${base}...${head}`], { encoding: 'utf8' });
  if (r.status !== 0) return false; // cannot tell: check the body
  const files = r.stdout.split('\0').filter(Boolean);
  return files.length > 0 && files.every((f) => f.startsWith('.claude/'));
}

// Returns the problems as [item number or 0 for the section, reason].
export function check(body, labels = templateLabels()) {
  const text = String(body ?? '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?(-->|$)/g, '');
  const start = text.search(/^##\s*자가 점검/m);
  if (start < 0) return [[0, '"## 자가 점검" 절이 없다']];
  const rest = text.slice(start).split('\n').slice(1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  const lines = end < 0 ? rest : rest.slice(0, end);
  const items = new Map();
  let cur = null;
  for (const line of lines) {
    const m = /^\s*([1-9])\.\s?(.*)$/.exec(line);
    if (m && !items.has(Number(m[1]))) { cur = Number(m[1]); items.set(cur, m[2]); continue; }
    if (cur !== null) items.set(cur, `${items.get(cur)}\n${line}`);
  }
  const problems = [];
  for (let i = 1; i <= ITEMS; i++) {
    if (!items.has(i)) { problems.push([i, '칸이 없다']); continue; }
    let v = items.get(i).trim();
    const label = labels.get(i);
    if (label && v.startsWith(label)) v = v.slice(label.length).trim();
    else {
      // a hand-written label ("3. 밖으로 나가는 값: …"): the value is what follows the first colon on the first line
      const [first, ...more] = v.split('\n');
      const c = first.indexOf(':');
      if (c >= 0) v = [first.slice(c + 1), ...more].join('\n').trim();
    }
    const compact = v.replace(/\s+/g, ' ').trim();
    if (!compact) problems.push([i, '비어 있다']);
    else if (EMPTY_WORDS.test(compact)) problems.push([i, `"${compact.slice(0, 10)}"만 있다(증거가 필요하다)`]);
  }
  return problems;
}

function readPullRequest(env) {
  if (env.GITHUB_EVENT_PATH) {
    const pr = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).pull_request ?? {};
    return { body: pr.body ?? '', author: pr.user?.login ?? '' };
  }
  return { body: env.PR_BODY ?? '', author: env.PR_AUTHOR ?? '' };
}

function main(env) {
  const { body, author } = readPullRequest(env);
  if (/^dependabot(\[bot\])?$/i.test(author)) return [];
  if (onlyClaudeChanges(env)) return [];
  return check(body);
}

let problems = [];
try {
  problems = main(process.env);
} catch (e) {
  console.log(`::warning::${escData(`자가 점검 칸을 확인하지 못했다: ${String(e?.message ?? e).slice(0, 120)}`)}`);
}
for (const [i, why] of problems) {
  const where = i === 0 ? 'PR 본문' : `자가 점검 ${i}번`;
  // The reason may quote up to 10 characters of the body: keep it on one line and escaped.
  console.log(`::warning title=자가 점검::${escData(`${where}: ${why.replace(/[\r\n]/g, ' ')} — docs/process/self-check.md`)}`);
}
if (problems.length > 0 && process.env.GITHUB_STEP_SUMMARY) {
  const md = ['### PR 본문 자가 점검 칸 (경고만, 병합을 막지 않는다)', '',
    ...problems.map(([i, why]) => `- ${i === 0 ? 'PR 본문' : `${i}번`}: ${why.replace(/[\r\n`]/g, ' ')}`), '',
    '항목마다 증거를 붙인다. 해당 없으면 "해당 없음: 이유". 기준: docs/process/self-check.md', ''];
  try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n')); } catch { /* summary is optional */ }
}
process.exit(0);
