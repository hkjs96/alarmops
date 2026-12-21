// node --test .github/scripts/rehearsal/lib.test.mjs   (#334, D-70; needs no node_modules)
//
// Contract of .github/scripts/rehearsal/lib.mjs that these tests fix. Expected values come from the issue plan and from the
// repository sources read as text (packages/core, services/alarm-engine), never from the implementation's own output.
//   export const REGION, QUEUE_NAME, ROLE_NAME, ALARM_NAME_PREFIX, HOLD_SEC, HOLD_INTERVAL_SEC, LIMIT_SEC
//   export isValidCustomerId(s), isSafeId(s)
//   export parseHolidays(tsSource) -> Set<'YYYY-MM-DD'>, isBusinessHours(date, holidays) -> boolean
//   export pickAlarm(alarms) -> alarm|null           (alarm = { AlarmName, MetricName?, AlarmArn? })
//   export errorClass(e) -> 'Class:CODE'             (never a message)
//   export summarize({ results, jobResults, incidentId }) -> { text, failed }
//        results: [{ job, steps: [{ id, status: 'PASS'|'FAIL'|'SKIP', sec, code? }], cleanup?: { tick, alarm, queue, alarmDeletion } }]
//        jobResults: { '<job>': 'success'|'failure'|'cancelled'|'skipped' }
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as lib from './lib.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (p) => readFileSync(`${root}${p}`, 'utf8');

const ALL_JOBS = ['precheck-db', 'aws-setup', 'aws-hold', 'db-read', 'db-tick', 'cleanup-aws', 'cleanup-db'];
const okJobs = () => Object.fromEntries(ALL_JOBS.map((j) => [j, 'success']));
const step = (id, status = 'PASS', sec = 10, code) => ({ id, status, sec, ...(code ? { code } : {}) });
const passResults = () => [
  { job: 'precheck-db', steps: [step(0, 'PASS', 3)] },
  { job: 'aws-setup', steps: [step(1, 'PASS', 95)] },
  { job: 'aws-hold', steps: [step(4, 'PASS', 510)] },
  { job: 'db-read', steps: [step(2, 'PASS', 40), step(3, 'PASS', 60), step(4, 'PASS', 150)] },
  { job: 'db-tick', steps: [step(5, 'PASS', 400)] },
  { job: 'cleanup-aws', steps: [], cleanup: { alarm: 'OK', queue: 'CLEARED', alarmDeletion: 'CONFIRMED' } },
  { job: 'cleanup-db', steps: [], cleanup: { tick: 'ON' } },
];
const rowOf = (text, id) => text.split('\n').find((l) => new RegExp(`^\\| ${id} `).test(l));

test('constants of the plan', () => {
  assert.equal(lib.REGION, 'ap-northeast-2');
  assert.equal(lib.QUEUE_NAME, 'alarmops-rehearsal-ci');
  assert.equal(lib.ROLE_NAME, 'AlarmOpsRehearsal-CI');
  assert.equal(lib.ALARM_NAME_PREFIX, '[SQS] alarmops-rehearsal-ci ');
  assert.equal(lib.HOLD_SEC, 480);
  assert.equal(lib.HOLD_INTERVAL_SEC, 45);
  assert.deepEqual(lib.LIMIT_SEC, { precheck: 120, s1: 1200, s2: 300, s3: 300, s4: 600, s5pause: 360, s5resume: 180 });
});

test('the alarm prefix equals the engine naming rule for the test queue (naming.py read as text)', () => {
  const src = read('services/alarm-engine/src/alarm_engine/naming.py');
  assert.match(src, /prefix = f"\[\{resource_type\}\] "/);
  assert.match(src, /return f"\{prefix\}\{label\} \{display\}\{suffix\}"/);
  assert.equal(lib.ALARM_NAME_PREFIX, `[SQS] ${lib.QUEUE_NAME} `);
});

test('isValidCustomerId and isSafeId accept ids and refuse anything else', () => {
  for (const ok of ['clx1abc', 'inc-0123456789ab-20261221103000', 'A_b-9']) {
    assert.ok(lib.isSafeId(ok), ok);
    assert.ok(lib.isValidCustomerId(ok), ok);
  }
  for (const bad of ['', ' ', 'a b', 'a;b', "a'b", 'a\nb', '${x}', 'x'.repeat(65), 'a/b', 'a.b', undefined, null, 5]) {
    assert.ok(!lib.isSafeId(bad), String(bad));
    assert.ok(!lib.isValidCustomerId(bad), String(bad));
  }
});

// ------------------------------------------------------------------ business hours (D-72, D-46)
const holidays = () => lib.parseHolidays(read('packages/core/src/koreanHolidays.ts'));
const kst = (s) => new Date(`${s}+09:00`);

test('business hours: weekdays 09:00-18:00 KST, 09:00:00 in, 18:00:00 out', () => {
  const h = new Set();
  assert.equal(lib.isBusinessHours(kst('2026-12-21T09:00:00'), h), true); // Monday
  assert.equal(lib.isBusinessHours(kst('2026-12-21T08:59:59'), h), false);
  assert.equal(lib.isBusinessHours(kst('2026-12-21T17:59:59'), h), true);
  assert.equal(lib.isBusinessHours(kst('2026-12-21T18:00:00'), h), false);
  assert.equal(lib.isBusinessHours(kst('2026-12-26T10:00:00'), h), false); // Saturday
  assert.equal(lib.isBusinessHours(kst('2026-12-27T10:00:00'), h), false); // Sunday
});

test('business hours: the same constants as packages/core/src/businessHours.ts', () => {
  const src = read('packages/core/src/businessHours.ts');
  assert.match(src, /BUSINESS_START_HOUR_KST = 9;/);
  assert.match(src, /BUSINESS_END_HOUR_KST = 18;/);
  assert.equal(lib.isBusinessHours(kst('2026-12-22T09:00:00'), new Set()), true);
});

test('business hours: holidays come from koreanHolidays.ts and exclude a weekday', () => {
  const src = read('packages/core/src/koreanHolidays.ts');
  const h = holidays();
  assert.ok(h.size > 10, 'parsed the list');
  const dates = [...src.matchAll(/'(\d{4}-\d{2}-\d{2})'/g)].map((m) => m[1]);
  assert.deepEqual([...h].sort(), [...new Set(dates)].sort());
  // a weekday holiday inside the list is not a business day
  const weekdayHoliday = [...h].find((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()));
  assert.ok(weekdayHoliday);
  assert.equal(lib.isBusinessHours(kst(`${weekdayHoliday}T10:00:00`), h), false);
});

test('parseHolidays fails on a source it cannot read instead of guessing', () => {
  assert.throws(() => lib.parseHolidays('export const OTHER = 1;'));
  assert.throws(() => lib.parseHolidays(''));
});

// ------------------------------------------------------------------ alarm choice
test('pickAlarm: the visible-messages alarm first, else the first by name; null for none; ignores other prefixes', () => {
  const a = { AlarmName: '[SQS] alarmops-rehearsal-ci NumberOfMessagesSent (TagName: x)', MetricName: 'NumberOfMessagesSent' };
  const b = { AlarmName: '[SQS] alarmops-rehearsal-ci ApproximateNumberOfMessagesVisible (TagName: x)', MetricName: 'ApproximateNumberOfMessagesVisible' };
  const c = { AlarmName: '[SQS] alarmops-rehearsal-ci2 ApproximateNumberOfMessagesVisible (TagName: y)', MetricName: 'ApproximateNumberOfMessagesVisible' };
  assert.equal(lib.pickAlarm([a, b]), b);
  assert.equal(lib.pickAlarm([b, a]), b);
  assert.equal(lib.pickAlarm([a]), a);
  assert.equal(lib.pickAlarm([c]), null);
  assert.equal(lib.pickAlarm([]), null);
});

// ------------------------------------------------------------------ errors
test('errorClass shows a class and a code, never a message', () => {
  const e = Object.assign(new Error('connect to db.example.invalid:5432 as postgres.abc password hunter2 failed'), { code: '28P01' });
  const s = lib.errorClass(e);
  assert.match(s, /^[A-Za-z]{1,40}:[A-Z0-9]{5}$/);
  assert.doesNotMatch(s, /example|hunter2|postgres/);
  assert.match(lib.errorClass(new Error('x')), /^Error:UNKNOWN$/);
  assert.match(lib.errorClass({ code: 'ECONNREFUSED' }), /^[A-Za-z]{1,40}:UNKNOWN$/);
  assert.match(lib.errorClass(null), /^[A-Za-z]{1,40}:UNKNOWN$/);
});

// ------------------------------------------------------------------ summary
test('summary: first line is the verdict, table has rows 0-5, last line is the cleanup result', () => {
  const { text, failed } = lib.summarize({ results: passResults(), jobResults: okJobs(), incidentId: 'inc-0123456789ab-20261221103000' });
  const lines = text.trimEnd().split('\n');
  assert.equal(lines[0], '결론: PASS 6 · SKIP 0 · FAIL 0 · 전체 PASS');
  assert.equal(failed, false);
  assert.match(text, /\| 단계 \| 상태 \| 걸린 시간 \| 다음 할 일 \|/);
  for (const id of [0, 1, 2, 3, 4, 5]) assert.ok(rowOf(text, id), `row ${id}`);
  assert.equal(lines[lines.length - 1], '정리: 틱: 켜짐 · 알람: OK · 큐: 비움 · 알람 삭제: 확인');
  assert.match(text, /inc-0123456789ab-20261221103000/);
});

test('summary: a sum of the three counts is six and the time column reads in seconds or minutes', () => {
  const { text } = lib.summarize({ results: passResults(), jobResults: okJobs() });
  assert.match(rowOf(text, 0), /\| 3초 \|/);
  assert.match(rowOf(text, 4), /\| 8분 30초 \|/); // 510 (hold) merged with 150 (db-read): the longer one
});

test('summary: step 3 SKIP outside business hours is not a failure', () => {
  const r = passResults();
  r[3].steps[1] = step(3, 'SKIP', 0, 'off_hours');
  const { text, failed } = lib.summarize({ results: r, jobResults: okJobs() });
  assert.equal(text.split('\n')[0], '결론: PASS 5 · SKIP 1 · FAIL 0 · 전체 PASS');
  assert.equal(failed, false);
  assert.match(rowOf(text, 3), /SKIP/);
  assert.match(rowOf(text, 3), /정상/);
});

test('summary: a FAIL says what to do next with a GO-LIVE section and the verdict asks for a check', () => {
  const r = passResults();
  r[1].steps = [step(1, 'FAIL', 1200, 'timeout')];
  const { text, failed } = lib.summarize({ results: r, jobResults: { ...okJobs(), 'aws-setup': 'failure' } });
  assert.equal(failed, true);
  assert.match(text.split('\n')[0], /^결론: PASS \d+ · SKIP \d+ · FAIL 1 · 확인 필요$/);
  assert.match(rowOf(text, 1), /FAIL/);
  assert.match(rowOf(text, 1), /GO-LIVE 7-4/);
});

test('summary: every failure code of every step has a next-action text that names a GO-LIVE section', () => {
  for (const [id, code] of [[0, 'customer'], [0, 'status'], [0, 'tick_off'], [0, 'unreachable'], [0, 'role'], [0, 'db'],
    [1, 'timeout'], [1, 'leftover'], [1, 'not_managed'], [1, 'aws'], [2, 'none'], [2, 'bad_id'], [3, 'none'], [4, 'not_resolved'],
    [4, 'new_calls'], [4, 'hold'], [5, 'no_problem'], [5, 'no_recovery'], [5, 'pause_failed']]) {
    const r = [{ job: 'x', steps: [step(id, 'FAIL', 5, code)] }];
    const { text } = lib.summarize({ results: r, jobResults: {} });
    assert.match(rowOf(text, id), /GO-LIVE 4-8|GO-LIVE 7-\d|GO-LIVE 5-3/, `${id}.${code}`);
  }
  for (const [id, code] of [[3, 'off_hours'], [5, 'no_customer'], [5, 'other_customers'], [5, 'tick_off'], [5, 'already_problem']]) {
    const r = [{ job: 'x', steps: [step(id, 'SKIP', 0, code)] }];
    const { text } = lib.summarize({ results: r, jobResults: {} });
    assert.match(rowOf(text, id), /SKIP/, `${id}.${code}`);
    assert.match(rowOf(text, id), /\S{4,}\s*\|\s*$/, `${id}.${code} has a text`);
  }
});

test('summary: a step with no result takes the job result (failure/cancelled = FAIL, skipped = SKIP)', () => {
  const none = { results: [], incidentId: undefined };
  let { text } = lib.summarize({ ...none, jobResults: { ...okJobs(), 'db-tick': 'cancelled' } });
  assert.match(rowOf(text, 5), /FAIL/);
  ({ text } = lib.summarize({ ...none, jobResults: { ...okJobs(), 'aws-setup': 'skipped', 'precheck-db': 'failure' } }));
  assert.match(rowOf(text, 1), /SKIP/);
  assert.match(rowOf(text, 0), /FAIL/);
  ({ text } = lib.summarize({ ...none, jobResults: { ...okJobs(), 'db-read': 'failure' } }));
  for (const id of [2, 3]) assert.match(rowOf(text, id), /FAIL/, String(id));
});

test('summary: merging a step reported by two jobs: FAIL wins over SKIP wins over PASS, the longer time is shown', () => {
  const r = passResults();
  r[2].steps = [step(4, 'FAIL', 480, 'hold')];
  const { text } = lib.summarize({ results: r, jobResults: { ...okJobs(), 'aws-hold': 'failure' } });
  assert.match(rowOf(text, 4), /FAIL/);
});

test('summary: a step is FAIL when one of its jobs failed or was cancelled, even if the other job reported PASS (#443 security R1)', () => {
  for (const bad of ['cancelled', 'failure']) {
    const r = passResults().filter((x) => x.job !== 'aws-hold');
    const { text, failed } = lib.summarize({ results: r, jobResults: { ...okJobs(), 'aws-hold': bad } });
    assert.match(rowOf(text, 4), /FAIL/, bad);
    assert.equal(failed, true, bad);
  }
});

test('summary: a job that reports success but left no result for its step makes that step FAIL', () => {
  const r = passResults().filter((x) => x.job !== 'aws-hold');
  const { text } = lib.summarize({ results: r, jobResults: okJobs() });
  assert.match(rowOf(text, 4), /FAIL/);
});

test('summary: when the run never reached the tick step (db-tick skipped) the tick is shown as not touched, not as a warning (#443 security R2)', () => {
  const r = passResults().filter((x) => x.job !== 'cleanup-db' && x.job !== 'db-tick');
  const { text } = lib.summarize({ results: r, jobResults: { ...okJobs(), 'db-tick': 'skipped', 'cleanup-db': 'skipped' } });
  const lines = text.trimEnd().split('\n');
  assert.doesNotMatch(lines[1], /rehearsal-resume-tick/);
  assert.match(lines[lines.length - 1], /^정리: 틱: 건드리지 않음 /);
});

test('summary: a step-5 guard SKIP (db-tick success, paused false, cleanup-db skipped) is "not touched" and not a failure (#443 re-review 3a)', () => {
  const r = passResults().filter((x) => x.job !== 'cleanup-db' && x.job !== 'db-tick');
  r.push({ job: 'db-tick', steps: [step(5, 'SKIP', 2, 'other_customers')], paused: false });
  const jobs = { ...okJobs(), 'cleanup-db': 'skipped' };
  const { text, failed } = lib.summarize({ results: r, jobResults: jobs });
  const lines = text.trimEnd().split('\n');
  assert.match(lines[lines.length - 1], /^정리: 틱: 건드리지 않음 /);
  assert.equal(failed, false, text);
  // without the paused value in the result file it is not assumed
  r[r.length - 1] = { job: 'db-tick', steps: [step(5, 'SKIP', 2, 'other_customers')] };
  const again = lib.summarize({ results: r, jobResults: jobs });
  assert.doesNotMatch(again.text.trimEnd().split('\n').pop(), /건드리지 않음/);
  assert.equal(again.failed, true);
});

test('summary: a failed shared job keeps the steps it reported itself (step 4 FAIL does not turn steps 2 and 3 into FAIL) (#443 re-review 3b)', () => {
  const r = passResults();
  const dr = r.find((x) => x.job === 'db-read');
  dr.steps = [step(2, 'PASS', 40), step(3, 'SKIP', 1, 'off_hours'), step(4, 'FAIL', 600, 'not_resolved')];
  const { text } = lib.summarize({ results: r, jobResults: { ...okJobs(), 'db-read': 'failure' } });
  assert.match(rowOf(text, 2), /\| PASS \|/);
  assert.match(rowOf(text, 3), /\| SKIP \|/);
  assert.match(rowOf(text, 4), /FAIL/);
});

test('summary: a job that failed or was cancelled but reported only PASS/SKIP does not pass its steps (final recheck 1)', () => {
  for (const bad of ['cancelled', 'failure']) {
    const { text, failed } = lib.summarize({ results: passResults(), jobResults: { ...okJobs(), 'db-read': bad } });
    for (const id of [2, 3, 4]) assert.match(rowOf(text, id), /FAIL/, `${bad} ${id}`);
    assert.equal(failed, true, bad);
  }
});

test('summary: step 5 SKIP because the tick was already off warns and asks for a check (final recheck 2)', () => {
  const r = passResults().filter((x) => x.job !== 'cleanup-db' && x.job !== 'db-tick');
  r.push({ job: 'db-tick', steps: [step(5, 'SKIP', 2, 'tick_off')], paused: false });
  const { text, failed } = lib.summarize({ results: r, jobResults: { ...okJobs(), 'cleanup-db': 'skipped' } });
  const lines = text.trimEnd().split('\n');
  assert.equal(failed, true, text);
  assert.match(lines[0], /확인 필요$/);
  assert.match(lines[1], /rehearsal-resume-tick/);
  assert.match(lines[lines.length - 1], /^정리: 틱: 건드리지 않음 /);
});

test('summary: when the tick is left off, the second line warns and names rehearsal-resume-tick; the last line says so', () => {
  const r = passResults();
  r[6] = { job: 'cleanup-db', steps: [], cleanup: { tick: 'OFF' } };
  const { text, failed } = lib.summarize({ results: r, jobResults: okJobs() });
  const lines = text.trimEnd().split('\n');
  assert.equal(failed, true);
  assert.match(lines[0], /확인 필요$/);
  assert.match(lines[1], /rehearsal-resume-tick/);
  assert.match(lines[lines.length - 1], /^정리: 틱: 정지됨 /);
});

test('summary: no cleanup result is shown as unknown, never as a success, and fails the run', () => {
  const r = passResults().slice(0, 5);
  const { text, failed } = lib.summarize({ results: r, jobResults: { ...okJobs(), 'cleanup-aws': 'failure', 'cleanup-db': 'failure' } });
  const last = text.trimEnd().split('\n').pop();
  assert.match(last, /틱: 확인 못 함/);
  assert.match(last, /알람: 확인 못 함/);
  assert.equal(failed, true);
});

test('summary: only whitelisted fields are shown; unknown fields, recipients, bodies and bad ids never appear', () => {
  const r = passResults();
  r[3].steps[1] = { ...step(3, 'PASS', 60), channel: 'EMAIL', email: 'person@example.invalid', body: 'secret body text', account: '111122223333', channels: { SLACK_DM: 1, EMAIL: 1 } };
  r[0].extra = 'arn:aws:iam::111122223333:role/x';
  const { text } = lib.summarize({ results: r, jobResults: okJobs(), incidentId: 'bad id; $(x)' });
  assert.doesNotMatch(text, /example\.invalid|secret body|111122223333|arn:aws|bad id|\$\(/);
  assert.doesNotMatch(text, /[0-9]{12}/);
});

test('summary: channel kinds and counts are allowed (kind and number only)', () => {
  const r = passResults();
  r[3].steps[1] = { ...step(3, 'PASS', 60), channels: { SLACK_DM: 1, EMAIL: 2 } };
  const { text } = lib.summarize({ results: r, jobResults: okJobs() });
  assert.match(rowOf(text, 3), /EMAIL 2/);
  assert.match(rowOf(text, 3), /SLACK_DM 1/);
});

test('summary: a result whose step id or status is unknown is ignored, not printed', () => {
  const r = passResults();
  r.push({ job: 'evil', steps: [{ id: '7; rm', status: 'PASS', sec: 1 }, { id: 2, status: 'HACK', sec: 1 }] });
  const { text } = lib.summarize({ results: r, jobResults: okJobs() });
  assert.doesNotMatch(text, /rm|HACK/);
  assert.equal(text.split('\n')[0], '결론: PASS 6 · SKIP 0 · FAIL 0 · 전체 PASS');
});
