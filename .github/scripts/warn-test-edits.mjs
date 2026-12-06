// D-60 machine check (information only): "the feature commits must not change the tests of the test commit".
// After the first test-only commit of a pull request, a later commit that modifies or deletes a test file that already exists
// on the base branch is listed as a ::warning:: and in the job summary. This never fails the build (exit 0 always).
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
  const hits = new Map(); // file -> short sha of the first later commit that edited it
  for (const c of commits.slice(first + 1)) {
    for (const [status, f] of changes(c)) {
      if (status === 'A' || !TEST_RE.test(f) || hits.has(f)) continue;
      const onBase = spawnSync('git', ['cat-file', '-e', `${base}:${f}`]).status === 0;
      if (onBase) hits.set(f, c.slice(0, 7));
    }
  }
  return [...hits].map(([f, c]) => [f, c]);
}

try {
  const hits = main(process.env);
  if (hits.length > 0) {
    for (const [f, c] of hits) {
      console.log(`::warning file=${f}::existing test file changed in ${c}, after the first test-only commit (D-60: list it in the PR description)`);
    }
    const md = ['### Existing test files changed after the first test-only commit (D-60)', '',
      ...hits.map(([f, c]) => `- \`${f}\` (${c})`), '',
      'Information only; the build is not failed. List each changed expectation in the PR description.', ''].join('\n');
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  }
} catch (e) {
  console.log(`::warning::test-edit check could not run: ${e.message}`);
}
process.exit(0);
