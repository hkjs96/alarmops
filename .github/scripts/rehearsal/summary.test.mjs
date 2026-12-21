// node --test .github/scripts/rehearsal/summary.test.mjs   (#334, D-70)
// summary.mjs reads the result files and the job results from env and writes the verdict; it holds no secret.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOBS, jobResultsFromEnv, loadResults } from './summary.mjs';

const script = fileURLToPath(new URL('./summary.mjs', import.meta.url));
const step = (id, status = 'PASS', sec = 5, code) => ({ id, status, sec, ...(code ? { code } : {}) });
const good = [
  { job: 'precheck-db', steps: [step(0)] },
  { job: 'aws-setup', steps: [step(1)] },
  { job: 'aws-hold', steps: [step(4)] },
  { job: 'db-read', steps: [step(2), step(3), step(4)] },
  { job: 'db-tick', steps: [step(5)] },
  { job: 'cleanup-aws', steps: [], cleanup: { alarm: 'OK', queue: 'CLEARED', alarmDeletion: 'CONFIRMED' } },
  { job: 'cleanup-db', steps: [], cleanup: { tick: 'ON' } },
];
const env = (dir, over = {}) => ({
  PATH: process.env.PATH, RESULTS_DIR: dir, GITHUB_STEP_SUMMARY: join(dir, '..', 'summary.md'),
  ...Object.fromEntries(JOBS.map((j) => [`R_${j.toUpperCase().replace(/-/g, '_')}`, 'success'])), ...over,
});
function setup(results) {
  const base = mkdtempSync(join(tmpdir(), 'rehearsal-summary-'));
  const dir = join(base, 'results');
  spawnSync('mkdir', ['-p', dir]);
  results.forEach((r, i) => writeFileSync(join(dir, `r${i}.json`), JSON.stringify(r)));
  return dir;
}

test('jobResultsFromEnv keeps only the four known values', () => {
  const r = jobResultsFromEnv({ R_DB_READ: 'failure', R_AWS_SETUP: 'weird', R_DB_TICK: 'skipped' });
  assert.deepEqual(r, { 'db-read': 'failure', 'db-tick': 'skipped' });
});

test('loadResults reads the per-artifact folders that download-artifact makes (merge-multiple: false)', () => {
  // actions/download-artifact with `pattern` and merge-multiple false puts each artifact in <path>/<artifact name>/;
  // every job uploads the same file name result.json, so merging is not possible either.
  const dir = mkdtempSync(join(tmpdir(), 'rh-art-'));
  for (const r of good) {
    mkdirSync(join(dir, `rehearsal-result-${r.job}`));
    writeFileSync(join(dir, `rehearsal-result-${r.job}`, 'result.json'), JSON.stringify(r));
  }
  assert.equal(loadResults(dir).length, good.length);
  mkdirSync(join(dir, 'rehearsal-result-x', 'deeper'), { recursive: true });
  writeFileSync(join(dir, 'rehearsal-result-x', 'deeper', 'result.json'), JSON.stringify(good[0]));
  assert.equal(loadResults(dir).length, good.length, 'only one folder level is read');
});

test('loadResults ignores an unreadable file and a missing directory', () => {
  const dir = setup(good.slice(0, 1));
  writeFileSync(join(dir, 'bad.json'), '{not json');
  assert.equal(loadResults(dir).length, 1);
  assert.deepEqual(loadResults(join(dir, 'nope')), []);
});

test('all PASS: verdict on the first line, exit 0, the same text in the job summary file', () => {
  const dir = setup(good);
  const r = spawnSync(process.execPath, [script], { env: env(dir, { INCIDENT_ID: 'inc-0123456789ab-20261221100100' }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.split('\n')[0], '결론: PASS 6 · SKIP 0 · FAIL 0 · 전체 PASS');
  assert.match(r.stdout, /inc-0123456789ab-20261221100100/);
  const file = join(dir, '..', 'summary.md');
  assert.ok(existsSync(file));
  assert.equal(readFileSync(file, 'utf8'), r.stdout);
});

test('a failed job without a result file turns the run red; a bad INCIDENT_ID is not printed', () => {
  const dir = setup(good.filter((r) => r.job !== 'db-tick'));
  const r = spawnSync(process.execPath, [script], { env: env(dir, { R_DB_TICK: 'cancelled', INCIDENT_ID: 'x y; $(id)' }), encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout.split('\n')[0], /FAIL 1 · 확인 필요$/);
  assert.doesNotMatch(r.stdout, /\$\(id\)/);
});
