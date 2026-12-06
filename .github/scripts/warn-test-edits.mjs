// D-60 machine check (information only): "the feature commits must not change the tests of the test commit".
// After the first test-only commit of a pull request, a later commit that modifies or deletes a test file that exists on the base
// branch or was added by the test stage (first test-only commit and before) is listed as a ::warning:: and in the job summary. This never fails the build (exit 0 always).
//
//   BASE_SHA=<pr base> HEAD_SHA=<pr head> node .github/scripts/warn-test-edits.mjs
//
// A test file is recognised by name only (same names as pr_risk.py): *.test.ts(x)/.mjs, *.spec.ts, test_*.py, *_test.py.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const TEST_RE = /(?:^|\/)(?:[^/]+\.(?:test\.(?:tsx?|mjs|js)|spec\.tsx?)|test_[^/]+\.py|[^/]+_test\.py)$/;

function git(...args) {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || '').trim().slice(0, 200)}`);
  return r.stdout;
}

// Workflow-command escaping (GitHub toolkit): message `%` `\r` `\n`; property values also `:` and `,`.
const escData = (v) => String(v).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escProp = (v) => escData(v).replace(/:/g, '%3A').replace(/,/g, '%2C');
// Summary lines: no line break, no backtick (file names are untrusted).
const escMd = (v) => String(v).replace(/[\r\n]/g, ' ').replace(/`/g, "'");

function main(env) {
  const { BASE_SHA: base, HEAD_SHA: head } = env;
  if (!base || !head) return [];
  const commits = git('rev-list', '--reverse', '--no-merges', `${base}..${head}`).split('\n').filter(Boolean);
  const changes = (c) =>
    git('diff-tree', '--no-commit-id', '--name-status', '-r', '--no-renames', '-z', c)
      .split('\0').filter(Boolean)
      .reduce((acc, v, i, a) => (i % 2 === 0 ? [...acc, [v, a[i + 1]]] : acc), []);
  let first = -1;
  for (let i = 0; i < commits.length && first < 0; i++) {
    const ch = changes(commits[i]);
    if (ch.length > 0 && ch.every(([, f]) => TEST_RE.test(f))) first = i;
  }
  if (first < 0) return [];
  // Test files of the test stage: added by commits up to and including the first test-only commit.
  const staged = new Set();
  for (const c of commits.slice(0, first + 1)) for (const [status, f] of changes(c)) if (status === 'A') staged.add(f);
  const hits = new Map(); // file -> short sha of the first later commit that edited it
  for (const c of commits.slice(first + 1)) {
    for (const [status, f] of changes(c)) {
      if (status === 'A' || !TEST_RE.test(f) || hits.has(f)) continue;
      const onBase = spawnSync('git', ['cat-file', '-e', `${base}:${f}`]).status === 0;
      if (onBase || staged.has(f)) hits.set(f, c.slice(0, 7));
    }
  }
  return [...hits].map(([f, c]) => [f, c]);
}

try {
  const hits = main(process.env);
  if (hits.length > 0) {
    for (const [f, c] of hits) {
      console.log(`::warning file=${escProp(f)}::${escData(`기존·2단계 테스트가 바뀌었다 (${c}) — PR 본문에 바뀐 기대값을 적고 test-reviewer 재검수를 받는다(D-60)`)}`);
    }
    const md = ['### 기존·2단계 테스트가 첫 테스트 전용 커밋 이후에 바뀌었다 (D-60)', '',
      ...hits.map(([f, c]) => `- \`${escMd(f)}\` (${c})`), '',
      '정보용이며 빌드는 실패하지 않는다. PR 본문에 바뀐 기대값을 적고 test-reviewer 재검수를 받는다(D-60).', ''].join('\n');
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  }
} catch (e) {
  console.log(`::warning::test-edit check could not run: ${escData(String(e?.message ?? e))}`);
}
process.exit(0);
