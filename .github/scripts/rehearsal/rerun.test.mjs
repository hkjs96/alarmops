// node --test .github/scripts/rehearsal/rerun.test.mjs   (#470)
// The summary of a re-run of rehearsal-e2e. The test jobs refuse a re-run and only the cleanup jobs may run, so the result files
// can be left over from an earlier attempt: the summary must not report a good cleanup value that this state does not prove.
//   env in  RUN_ATTEMPT (github.run_attempt): a first attempt only when exactly '1'; anything else, or unset, is a re-run
// Written from the acceptance criteria, before the implementation. The script is run as the workflow runs it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./summary.mjs', import.meta.url));
const JOBS = ['precheck-db', 'aws-setup', 'aws-hold', 'db-read', 'db-tick', 'cleanup-aws', 'cleanup-db'];
const TEST_JOBS = JOBS.slice(0, 5);
const step = (id) => ({ id, status: 'PASS', sec: 5 });
const GOOD_AWS = { alarm: 'OK', queue: 'CLEARED', alarmDeletion: 'CONFIRMED' };
// the result files of an attempt in which everything went well
const files = () => ({
  'precheck-db': { job: 'precheck-db', steps: [step(0)] },
  'aws-setup': { job: 'aws-setup', steps: [step(1)] },
  'aws-hold': { job: 'aws-hold', steps: [step(4)] },
  'db-read': { job: 'db-read', steps: [step(2), step(3), step(4)] },
  'db-tick': { job: 'db-tick', steps: [step(5)], paused: true },
  'cleanup-aws': { job: 'cleanup-aws', steps: [], cleanup: { ...GOOD_AWS } },
  'cleanup-db': { job: 'cleanup-db', steps: [], cleanup: { tick: 'ON' } },
});
const success = () => Object.fromEntries(JOBS.map((j) => [j, 'success']));
// Re-run all jobs: the pre-check refuses, the other test jobs and cleanup-db are skipped, cleanup-aws runs.
const afterRerunAll = () => ({ ...success(), 'precheck-db': 'failure', 'aws-setup': 'skipped', 'aws-hold': 'skipped', 'db-read': 'skipped', 'db-tick': 'skipped', 'cleanup-db': 'skipped' });

function summary({ results = files(), jobs = success(), attempt = '2' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rehearsal-rerun-'));
  Object.values(results).forEach((r, i) => writeFileSync(join(dir, `r${i}.json`), JSON.stringify(r)));
  const env = { PATH: process.env.PATH, RESULTS_DIR: dir };
  if (attempt !== null) env.RUN_ATTEMPT = attempt;
  for (const [j, v] of Object.entries(jobs)) if (v !== undefined) env[`R_${j.toUpperCase().replace(/-/g, '_')}`] = v;
  const r = spawnSync(process.execPath, [script], { env, encoding: 'utf8' });
  assert.equal(r.stderr, '');
  const lines = r.stdout.trimEnd().split('\n');
  return { status: r.status, text: r.stdout, lines, first: lines[0], last: lines.at(-1), notes: lines.filter((l) => l.startsWith('참고:')) };
}
const warnsAboutTick = (s) => s.lines.some((l) => l.startsWith('경고:') && l.includes('rehearsal-resume-tick'));

test('first attempt (RUN_ATTEMPT=1): no 참고 line, and the file values are written as before', () => {
  const s = summary({ attempt: '1' });
  assert.equal(s.status, 0, s.text);
  assert.deepEqual(s.notes, []);
  assert.equal(s.last, '정리: 틱: 켜짐 · 알람: OK · 큐: 비움 · 알람 삭제: 확인');
  // a run that never reached the tick step still says so
  const early = files();
  delete early['db-tick'];
  delete early['cleanup-db'];
  const jobs = { ...success(), 'db-tick': 'skipped', 'cleanup-db': 'skipped' };
  assert.match(summary({ results: early, jobs, attempt: '1' }).last, /틱: 건드리지 않음/);
});

// The two re-run rules must not leak into a first attempt: the values are those of main, whatever the cleanup job's result.
test('first attempt, cleanup-aws failure: queue 비움, alarm OK, deletion 확인 are written from the file', () => {
  const s = summary({ jobs: { ...success(), 'cleanup-aws': 'failure' }, attempt: '1' });
  assert.equal(s.last, '정리: 틱: 켜짐 · 알람: OK · 큐: 비움 · 알람 삭제: 확인', s.text);
});

test('first attempt, cleanup-db failure: tick ON is written from the file', () => {
  const s = summary({ jobs: { ...success(), 'cleanup-db': 'failure' }, attempt: '1' });
  assert.equal(s.last, '정리: 틱: 켜짐 · 알람: OK · 큐: 비움 · 알람 삭제: 확인', s.text);
  assert.ok(!warnsAboutTick(s), s.text);
});

test('only RUN_ATTEMPT exactly 1 is a first attempt: unset or anything else is treated as a re-run', () => {
  assert.equal(summary({ attempt: '1' }).notes.length, 0);
  // null leaves the variable unset
  for (const attempt of [null, '', '2', '3', '10', '0', '01', ' 1', '1 ', '1.0', 'a']) {
    assert.equal(summary({ attempt }).notes.length, 1, `RUN_ATTEMPT=${JSON.stringify(attempt)}`);
  }
});

test('the 참고 line of a re-run says what happens to the jobs, the table and the cleanup line, and how to start over', () => {
  const s = summary({ jobs: afterRerunAll() });
  assert.equal(s.notes.length, 1, s.text);
  const [note] = s.notes;
  for (const w of ['시험', '거부', '건너뛰', '이전 시도', '정리', '성공', 'Run workflow', '새']) assert.ok(note.includes(w), `${w}: ${note}`);
  assert.ok(!s.text.includes('정리만 돕니다'), s.text);
  assert.match(s.first, /^결론: /);
  assert.match(s.last, /^정리: /);
});

test('cleanup-db skipped and an old file says ON (after Re-run all jobs): the tick is 확인 못 함, with the warning', () => {
  const s = summary({ jobs: afterRerunAll() });
  assert.match(s.last, /틱: 확인 못 함/, s.text);
  assert.ok(warnsAboutTick(s), s.text);
  assert.match(s.first, /확인 필요$/);
  assert.equal(s.status, 1);
});

test('cleanup-db failed and an old file says ON: the tick is 확인 못 함, with the warning', () => {
  for (const result of ['failure', 'cancelled']) {
    const s = summary({ jobs: { ...success(), 'db-tick': 'failure', 'cleanup-db': result } });
    assert.match(s.last, /틱: 확인 못 함/, s.text);
    assert.ok(warnsAboutTick(s), s.text);
    assert.match(s.first, /확인 필요$/);
  }
});

test('no cleanup-db file, db-tick and cleanup-db skipped: not 건드리지 않음 but 확인 못 함, with the warning', () => {
  const noCleanup = files();
  delete noCleanup['cleanup-db'];
  const noTick = { ...noCleanup };
  delete noTick['db-tick'];
  for (const results of [noCleanup, noTick]) {
    const s = summary({ results, jobs: afterRerunAll() });
    assert.ok(!s.last.includes('건드리지 않음'), s.text);
    assert.match(s.last, /틱: 확인 못 함/, s.text);
    assert.ok(warnsAboutTick(s), s.text);
  }
});

test('db-tick success with paused=false and cleanup-db skipped: 건드리지 않음 on a re-run too', () => {
  const results = files();
  delete results['cleanup-db'];
  results['db-tick'].paused = false;
  const s = summary({ results, jobs: { ...success(), 'cleanup-db': 'skipped' } });
  assert.match(s.last, /틱: 건드리지 않음/, s.text);
});

test('cleanup-aws not success and old files say OK / NONE, CLEARED, CONFIRMED: all three are 확인 못 함', () => {
  for (const alarm of ['OK', 'NONE']) {
    for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
      const results = files();
      results['cleanup-aws'].cleanup.alarm = alarm;
      const s = summary({ results, jobs: { ...success(), 'cleanup-aws': result } });
      assert.match(s.last, /알람: 확인 못 함 · 큐: 확인 못 함 · 알람 삭제: 확인 못 함$/, `${alarm}/${result}: ${s.text}`);
      assert.match(s.first, /확인 필요$/);
    }
  }
});

test('a re-run does not hide a bad value: tick OFF stays 정지됨 with the warning, alarm NOT_OK stays ALARM 남음', () => {
  const results = files();
  results['cleanup-db'].cleanup.tick = 'OFF';
  results['cleanup-aws'].cleanup.alarm = 'NOT_OK';
  for (const result of ['success', 'failure', 'skipped']) {
    const s = summary({ results, jobs: { ...success(), 'cleanup-db': result, 'cleanup-aws': result } });
    assert.match(s.last, /틱: 정지됨/, `${result}: ${s.text}`);
    assert.match(s.last, /알람: ALARM 남음/, `${result}: ${s.text}`);
    assert.ok(warnsAboutTick(s), s.text);
  }
});

test('cleanup-db and cleanup-aws success on a re-run: the file values are written as they are', () => {
  const s = summary({ jobs: { ...afterRerunAll(), 'cleanup-db': 'success', 'cleanup-aws': 'success' } });
  assert.equal(s.last, '정리: 틱: 켜짐 · 알람: OK · 큐: 비움 · 알람 삭제: 확인', s.text);
});

test('any one of the five test jobs refused on a re-run (old file says PASS): the verdict is not 전체 PASS', () => {
  for (const job of TEST_JOBS) {
    const s = summary({ jobs: { ...success(), [job]: 'failure' } });
    assert.ok(!s.first.includes('전체 PASS'), `${job}: ${s.first}`);
    assert.equal(s.status, 1, job);
  }
});
