// Shared parts of the automatic rehearsal (#334, D-70, docs/qa/rehearsal-e2e.md): constants, validators, the business-hours rule,
// error classes that carry no message, and the summary that the last job writes.
// Tests: node --test .github/scripts/rehearsal/lib.test.mjs
//
// Output rule for every script of this folder: only values that are listed here are ever printed or written to a result file
// (step numbers, PASS/FAIL/SKIP, seconds, short codes, channel kinds with counts, one validated incident id). Never an account number,
// ARN, URL, host, recipient, message body or the text of an error.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const REGION = 'ap-northeast-2';
// The test queue made by infra/rehearsal-ci/rehearsal-ci.yaml. The engine names its alarms `[{type}] {label} {metric} (TagName: {id})`
// (services/alarm-engine/src/alarm_engine/naming.py), so the alarms of this queue all start with this prefix, and the role may
// set the state of alarms that match `[SQS] alarmops-rehearsal-ci *` only (the space after the name keeps `...-ci2` out).
export const QUEUE_NAME = 'alarmops-rehearsal-ci';
export const ROLE_NAME = 'AlarmOpsRehearsal-CI';
export const ALARM_NAME_PREFIX = `[SQS] ${QUEUE_NAME} `;
export const VISIBLE_METRIC = 'ApproximateNumberOfMessagesVisible';
export const HOLD_SEC = 480; // the alarm is kept in ALARM this long (re-set every HOLD_INTERVAL_SEC)
export const HOLD_INTERVAL_SEC = 45;
export const POLL_SEC = 15;
export const LIMIT_SEC = { precheck: 120, s1: 1200, s2: 300, s3: 300, s4: 600, s5pause: 360, s5resume: 180 };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const isSafeId = (s) => typeof s === 'string' && ID_RE.test(s);
export const isValidCustomerId = (s) => typeof s === 'string' && ID_RE.test(s);

// ------------------------------------------------------------------ business hours (D-72 -> D-46)
// Same rule as packages/core/src/businessHours.ts (weekdays 09:00-18:00 KST, Korean public holidays out). This script cannot import
// TypeScript, so it reads the holiday list from koreanHolidays.ts as text (the test compares the two).
const START_HOUR = 9;
const END_HOUR = 18;
const KST_MS = 9 * 3_600_000;

export function parseHolidays(src) {
  const m = String(src).match(/KOREAN_HOLIDAYS[^=]*=\s*new Set\(\[([\s\S]*?)\]\)/);
  if (!m) throw new Error('KOREAN_HOLIDAYS list not found');
  const days = [...m[1].matchAll(/'(\d{4}-\d{2}-\d{2})'/g)].map((x) => x[1]);
  if (days.length === 0) throw new Error('KOREAN_HOLIDAYS list is empty');
  return new Set(days);
}

export function loadHolidays(root) {
  return parseHolidays(readFileSync(`${root}packages/core/src/koreanHolidays.ts`, 'utf8'));
}

export function isBusinessHours(date, holidays) {
  const k = new Date(date.getTime() + KST_MS);
  const day = k.toISOString().slice(0, 10);
  const weekday = k.getUTCDay();
  if (weekday === 0 || weekday === 6 || holidays.has(day)) return false;
  const hour = k.getUTCHours();
  return hour >= START_HOUR && hour < END_HOUR;
}

// ------------------------------------------------------------------ small helpers
/** The alarm this run drives: the visible-messages alarm of the test queue, else the first by name. Other prefixes are ignored. */
export function pickAlarm(alarms) {
  const mine = (Array.isArray(alarms) ? alarms : []).filter((a) => a && typeof a.AlarmName === 'string' && a.AlarmName.startsWith(ALARM_NAME_PREFIX));
  if (mine.length === 0) return null;
  return mine.find((a) => a.MetricName === VISIBLE_METRIC) ?? [...mine].sort((a, b) => (a.AlarmName < b.AlarmName ? -1 : 1))[0];
}

/** `Class:CODE` of an error. Never its message (a database or AWS message can carry a host, a user name or an account). */
export function errorClass(e) {
  const obj = e && typeof e === 'object' ? e : null;
  const cls = obj && typeof obj.constructor?.name === 'string' && /^[A-Za-z]{1,40}$/.test(obj.constructor.name) ? obj.constructor.name : 'Error';
  const code = obj && typeof obj.code === 'string' && /^[A-Z0-9]{5}$/.test(obj.code) ? obj.code : 'UNKNOWN';
  return `${cls}:${code}`;
}

export const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const secondsSince = (now, from) => Math.max(0, Math.round((now().getTime() - from.getTime()) / 1000));

export function writeResult(file, result) {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(result) + '\n');
}

// ------------------------------------------------------------------ summary
export const STEP_TITLES = { 0: '사전 점검', 1: '태그 → 알람', 2: '알람 → 인시던트', 3: '호출 기록', 4: '자동 해결', 5: '감시자' };
const STEP_JOBS = { 0: ['precheck-db'], 1: ['aws-setup'], 2: ['db-read'], 3: ['db-read'], 4: ['db-read', 'aws-hold'], 5: ['db-tick'] };
const STATUSES = new Set(['PASS', 'FAIL', 'SKIP']);

// What to do next, per `step.code`. A text with no GO-LIVE section starts with 정상 (a SKIP that is expected).
export const NEXT = {
  '0.customer': '시험 고객 번호를 확인한다. 환경 dev의 변수 REHEARSAL_CUSTOMER_ID가 없거나 DB에 없다 → GO-LIVE 4-8',
  '0.status': '시험 고객의 상태가 ACTIVE가 아니다. 콘솔에서 ACTIVE로 되돌린다 → GO-LIVE 7-1',
  '0.tick_off': '틱이 꺼져 있다. Actions에서 rehearsal-resume-tick을 실행한 뒤 Run workflow로 새로 실행한다 → GO-LIVE 4-8',
  '0.unreachable': '호출 순서에 확인된 대상이 없다(Slack·이메일 확인) → GO-LIVE 7-5',
  '0.role': '시험 계정 역할로 들어가지 못했다. 환경 rehearsal과 변수 REHEARSAL_ROLE_ARN을 확인한다 → GO-LIVE 4-8',
  '0.db': 'DB에 연결하지 못했다. 환경 dev의 연결 정보를 확인한다 → GO-LIVE 4-8',
  '1.timeout': '20분 안에 알람이 생기지 않았다. 계정 C 연결·EventForwarder·AlarmWriter를 확인한다 → GO-LIVE 7-4',
  '1.leftover': '이전 실행의 알람이 남아 있다. 엔진이 지울 때까지 기다린 뒤 Run workflow로 새로 실행한다 → GO-LIVE 4-8',
  '1.not_managed': '알람에 ManagedBy=AlarmOps 태그가 없다. 같은 이름으로 사람이 만든 알람이 있는지 본다 → GO-LIVE 7-4',
  '1.aws': 'AWS가 거부했다(AccessDenied). 역할 권한과 큐·알람 이름 패턴을 확인한다 → GO-LIVE 4-8',
  '2.none': '5분 안에 인시던트가 열리지 않았다. 허용 목록·엔진 로그·알람이 ALARM으로 유지됐는지 본다 → GO-LIVE 7-4',
  '2.bad_id': '인시던트 번호 모양이 이상하다. DB 값을 확인하고 허브에 알린다 → GO-LIVE 4-8',
  '3.none': 'SENT 기록이 없다. UNREACHABLE·업무 시간·Slack/SES 연결을 확인한다 → GO-LIVE 5-3',
  '3.off_hours': '정상: 업무 시간(평일 09:00~18:00) 밖이라 호출 확인을 건너뛰었다',
  '4.not_resolved': '자동 해결되지 않았다. TickHeartbeat가 갱신되는지, 알람이 OK로 돌아갔는지 본다 → GO-LIVE 5-3',
  '4.new_calls': '해결 뒤에도 호출이 나갔다. 허브에 알린다(결함) → GO-LIVE 4-8',
  '4.hold': '알람을 유지하거나 OK로 되돌리지 못했다. AWS 권한과 알람 상태를 확인한다 → GO-LIVE 4-8',
  '5.no_problem': '틱을 멈춰도 감시자가 PROBLEM으로 바꾸지 않았다. 감시자 경보와 로그를 본다 → GO-LIVE 5-3',
  '5.no_recovery': '틱을 다시 켠 뒤 OK로 돌아오지 않았다. TickHeartbeat를 본다 → GO-LIVE 5-3',
  '5.pause_failed': '틱을 멈추지 못했다. 개발 DB 연결이 소유자 권한인지 본다 → GO-LIVE 4-8',
  '5.no_customer': '정상: 시험 고객 번호가 없거나 DB에 없어 감시자 시험을 건너뛰었다',
  '5.other_customers': '정상: 다른 고객사가 ACTIVE라 감시자 시험을 건너뛰었다(틱을 멈추지 않았다)',
  '5.tick_off': '정상: 틱이 이미 꺼져 있어 건너뛰었다. rehearsal-resume-tick으로 켠다(GO-LIVE 4-8)',
  '5.already_problem': '정상: 감시자가 이미 PROBLEM이라 건너뛰었다. 원인을 먼저 본다(GO-LIVE 5-3)',
  '*.db': 'DB 조회에 실패했다(오류 종류만 기록한다). 환경 dev의 연결 정보를 확인한다 → GO-LIVE 4-8',
  '*.prev_failed': '앞 단계가 실패해 건너뛰었다. 앞 단계부터 본다 → GO-LIVE 4-8',
  '*.job': '작업이 실패·시간 초과·취소됐다. 그 작업의 로그를 본다 → GO-LIVE 4-8',
  '*.job_skipped': '앞 작업이 실패해 건너뛰었다. 앞 작업부터 본다 → GO-LIVE 4-8',
  '*.missing': '결과 파일이 없다. 그 작업의 로그를 본다 → GO-LIVE 4-8',
};
const nextText = (id, code) => NEXT[`${id}.${code}`] ?? NEXT[`*.${code}`] ?? '로그를 본다 → GO-LIVE 4-8';

export const fmtSec = (sec) => {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (s < 60) return `${s}초`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}분 ${s % 60}초` : `${m}분`;
};

const TICK_LABEL = { ON: '켜짐', OFF: '정지됨', UNTOUCHED: '건드리지 않음' };
const ALARM_LABEL = { OK: 'OK', NONE: '없음', NOT_OK: 'ALARM 남음' };
const DELETION_LABEL = { CONFIRMED: '확인', PENDING: '대기' };
const UNKNOWN = '확인 못 함';

function mergeStep(id, entries, jobResults, failReported = new Set()) {
  // A job of this step that left no result for it: failed or cancelled → FAIL 'job', success → FAIL 'missing', even when the
  // other job of the step reported PASS (#443 security R1). A job that did report this step is trusted for it: db-read reports
  // steps 2-4 and fails when any of them fails, which must not turn its own PASS/SKIP of the other steps into FAIL (re-review 3b).
  // A FAIL the step reported itself keeps its own code (it carries the right next action).
  const jobs = STEP_JOBS[id];
  if (entries.length > 0 && !entries.some((e) => e.status === 'FAIL')) {
    const silent = jobs.filter((j) => !entries.some((e) => e.job === j));
    const broken = (j) => jobResults?.[j] === 'failure' || jobResults?.[j] === 'cancelled';
    // A job that failed or was cancelled without reporting any FAIL anywhere (e.g. cancelled right after writing PASS) does not
    // pass the steps it reported (final recheck 1). One that reported a FAIL failed because of that step, so its other steps stand.
    const reported = jobs.filter((j) => entries.some((e) => e.job === j));
    if (silent.some(broken) || reported.some((j) => broken(j) && !failReported.has(j))) {
      return { status: 'FAIL', sec: Math.max(...entries.map((e) => e.sec)), code: 'job' };
    }
    if (silent.some((j) => jobResults?.[j] === 'success')) {
      return { status: 'FAIL', sec: Math.max(...entries.map((e) => e.sec)), code: 'missing' };
    }
  }
  if (entries.length === 0) {
    const rs = STEP_JOBS[id].map((j) => jobResults?.[j]);
    if (rs.some((r) => r === 'failure' || r === 'cancelled')) return { status: 'FAIL', sec: 0, code: 'job' };
    if (rs.some((r) => r === 'skipped')) return { status: 'SKIP', sec: 0, code: 'job_skipped' };
    return { status: 'FAIL', sec: 0, code: 'missing' };
  }
  const pick = entries.find((e) => e.status === 'FAIL') ?? entries.find((e) => e.status === 'SKIP') ?? entries[0];
  const sec = Math.max(...entries.map((e) => e.sec));
  const channels = entries.find((e) => e.channels)?.channels;
  return { status: pick.status, sec, code: pick.code, ...(channels ? { channels } : {}) };
}

const cleanCode = (c) => (typeof c === 'string' && /^[a-z_]{1,24}$/.test(c) ? c : undefined);
function cleanChannels(c) {
  if (!c || typeof c !== 'object') return undefined;
  const out = {};
  for (const [k, v] of Object.entries(c)) if (/^[A-Z_]{1,20}$/.test(k) && Number.isInteger(v) && v >= 0 && v <= 999) out[k] = v;
  return Object.keys(out).length ? out : undefined;
}

/**
 * The job summary. results: the result files of the jobs; jobResults: needs.<job>.result. Only whitelisted fields are read, so a
 * result file can not smuggle a value into the summary. `failed` is true when the run should be red.
 */
export function summarize({ results = [], jobResults = {}, incidentId, rerun = false } = {}) {
  const byStep = new Map([0, 1, 2, 3, 4, 5].map((i) => [i, []]));
  let tick;
  let alarm;
  let queue;
  let deletion;
  let tickPaused;
  for (const r of Array.isArray(results) ? results : []) {
    for (const s of Array.isArray(r?.steps) ? r.steps : []) {
      if (!Number.isInteger(s?.id) || !byStep.has(s.id) || !STATUSES.has(s.status)) continue;
      const sec = Number.isFinite(s.sec) && s.sec >= 0 ? Math.min(Math.round(s.sec), 86_400) : 0;
      byStep.get(s.id).push({ status: s.status, sec, code: cleanCode(s.code), channels: cleanChannels(s.channels), job: typeof r.job === 'string' ? r.job : undefined });
    }
    // db-tick says whether it ever sent the pause (boolean only); read for the "not touched" line below.
    if (r?.job === 'db-tick' && typeof r.paused === 'boolean') tickPaused = r.paused;
    const c = r?.cleanup;
    if (c && typeof c === 'object') {
      if (typeof c.tick === 'string') tick = c.tick;
      if (typeof c.alarm === 'string') alarm = c.alarm;
      if (typeof c.queue === 'string') queue = c.queue;
      if (typeof c.alarmDeletion === 'string') deletion = c.alarmDeletion;
    }
  }
  // A re-run (#470): the test jobs refuse it, so a result file can be left over from an earlier attempt. A good value is written only
  // when that cleanup job's latest result is success; a bad one (tick OFF, alarm NOT_OK) is always kept.
  if (rerun && jobResults?.['cleanup-db'] !== 'success' && tick !== 'OFF') tick = undefined;
  if (rerun && jobResults?.['cleanup-aws'] !== 'success') {
    if (alarm !== 'NOT_OK') alarm = undefined;
    queue = undefined;
    deletion = undefined;
  }
  // The cleanup did not touch the tick: the run never reached the tick step (#443 security R2), or step 5 ended without ever
  // sending the pause (guard SKIP, db-tick success with paused false, re-review 3a). Never assumed without that value.
  const cleanupSkipped = (jobResults?.['cleanup-db'] ?? 'skipped') === 'skipped';
  // On a re-run a skipped db-tick says nothing about an earlier attempt, which may have paused the tick.
  const neverPaused = (!rerun && jobResults?.['db-tick'] === 'skipped') || (jobResults?.['db-tick'] === 'success' && tickPaused === false);
  if (tick === undefined && cleanupSkipped && neverPaused) tick = 'UNTOUCHED';
  const failReported = new Set([...byStep.values()].flat().filter((e) => e.status === 'FAIL' && e.job).map((e) => e.job));
  let tickWasOff = false;
  const rows = [];
  const count = { PASS: 0, SKIP: 0, FAIL: 0 };
  for (const id of [0, 1, 2, 3, 4, 5]) {
    const m = mergeStep(id, byStep.get(id), jobResults, failReported);
    if (id === 5 && m.status === 'SKIP' && m.code === 'tick_off') tickWasOff = true;
    count[m.status]++;
    const ch = m.channels ? Object.entries(m.channels).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k} ${v}`).join(', ') : '';
    const status = ch ? `${m.status} (${ch})` : m.status;
    const time = m.status === 'SKIP' && m.sec === 0 ? '-' : fmtSec(m.sec);
    const next = m.status === 'PASS' ? '-' : nextText(id, m.code ?? 'missing');
    rows.push(`| ${id} ${STEP_TITLES[id]} | ${status} | ${time} | ${next} |`);
  }
  const tickOk = tick === 'ON' || tick === 'UNTOUCHED';
  const cleanOk = tickOk && (alarm === 'OK' || alarm === 'NONE') && queue === 'CLEARED';
  // Step 5 SKIP because the tick was already off: the run did not touch it, but the dev tick is off, so it needs a check.
  const failed = count.FAIL > 0 || !cleanOk || tickWasOff;
  const lines = [`결론: PASS ${count.PASS} · SKIP ${count.SKIP} · FAIL ${count.FAIL} · ${failed ? '확인 필요' : '전체 PASS'}`];
  if (!tickOk) {
    lines.push(tick === 'OFF'
      ? '경고: 틱이 정지된 채입니다. Actions에서 rehearsal-resume-tick을 실행해 켭니다(GO-LIVE 4-8).'
      : '경고: 틱 상태를 확인하지 못했습니다. Actions에서 rehearsal-resume-tick을 실행해 켭니다(GO-LIVE 4-8).');
  } else if (tickWasOff) {
    lines.push('경고: 단계 5 시작 때 틱이 이미 꺼져 있었습니다. Actions에서 rehearsal-resume-tick을 실행해 켭니다(GO-LIVE 4-8).');
  }

  if (rerun) lines.push('참고: Re-run 시도의 요약입니다. 시험 작업은 Re-run에서 거부되거나 건너뛰어지므로 표에는 이전 시도의 결과가 섞여 있을 수 있습니다. 정리 줄의 켜짐·OK·없음·비움·확인은 그 정리 작업의 마지막 결과가 성공일 때만 적습니다(이번에 돌지 않은 작업이면 이전 시도의 값입니다). 틱을 켜기 전에 틱 상태와 일부러 껐는지를 먼저 확인합니다. 리허설은 Run workflow로 새로 실행합니다(GO-LIVE 4-8).');

  lines.push('', '## 리허설 자동 실행', '', '| 단계 | 상태 | 걸린 시간 | 다음 할 일 |', '| --- | --- | --- | --- |', ...rows, '');
  if (isSafeId(incidentId)) lines.push(`인시던트: ${incidentId} (콘솔 Incidents에서 이 번호의 인시던트를 연다)`, '');
  lines.push(`정리: 틱: ${TICK_LABEL[tick] ?? UNKNOWN} · 알람: ${ALARM_LABEL[alarm] ?? UNKNOWN} · 큐: ${queue === 'CLEARED' ? '비움' : UNKNOWN} · 알람 삭제: ${DELETION_LABEL[deletion] ?? UNKNOWN}`);
  return { text: lines.join('\n') + '\n', failed };
}
