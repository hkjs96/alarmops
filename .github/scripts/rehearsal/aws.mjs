// AWS side of the automatic rehearsal (#334, D-70), run under the role AlarmOpsRehearsal-CI (infra/rehearsal-ci/rehearsal-ci.yaml).
//   node .github/scripts/rehearsal/aws.mjs setup     step 0 (who am I) and step 1 (tag the test queue, wait for the alarm)
//   node .github/scripts/rehearsal/aws.mjs hold      keep the alarm in ALARM for HOLD_SEC, then OK (first half of step 4)
//   node .github/scripts/rehearsal/aws.mjs cleanup   remove the tag, alarm OK, empty the queue; never fails the rest of the run
// Environment: CREDS_OUTCOME (outcome of the role step), RESULT_FILE (where the result goes, uploaded as an artifact).
// Output rule (see lib.mjs): no account number, ARN, URL or AWS message is ever printed; the account is registered as a mask first.
// Tests: node --test .github/scripts/rehearsal/aws.test.mjs
import { execFile } from 'node:child_process';
import { isEntryStrict } from '../entry-guard.mjs';
import {
  ALARM_NAME_PREFIX, HOLD_INTERVAL_SEC, HOLD_SEC, LIMIT_SEC, POLL_SEC, QUEUE_NAME, REGION, ROLE_NAME,
  defaultSleep, pickAlarm, secondsSince, writeResult,
} from './lib.mjs';

// The role's actions (infra/rehearsal-ci/rehearsal-ci.yaml) and nothing else.
export const ALLOWED = new Set([
  'sts get-caller-identity',
  'sqs get-queue-attributes', 'sqs list-queue-tags', 'sqs send-message', 'sqs purge-queue', 'sqs tag-queue', 'sqs untag-queue',
  'cloudwatch describe-alarms', 'cloudwatch set-alarm-state', 'cloudwatch list-tags-for-resource',
]);

/** Production runner: the AWS CLI without a shell. A call outside ALLOWED is refused before any process starts. */
export function cliRunner(service, command, args = []) {
  const key = `${service} ${command}`;
  if (!ALLOWED.has(key)) return Promise.reject(new Error(`not allowed: ${key}`));
  return new Promise((resolve, reject) => {
    execFile('aws', [service, command, ...args, '--region', REGION, '--output', 'json'], { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message)));
      try { resolve(JSON.parse(stdout || '{}')); } catch { reject(new Error('unparsable AWS CLI output')); }
    });
  });
}

const base = ({ runner, sleep = defaultSleep, now = () => new Date(), log = (l) => console.log(l) }) => ({ runner, sleep, now, log });
const text = (e) => String((e && e.message) || '');
const inProgress = (e) => /PurgeQueueInProgress/.test(text(e));

/** sts get-caller-identity. Masks the account first. Returns { account, url } or null when the caller is not the rehearsal role. */
async function identify(run, log) {
  let who;
  try { who = await run('sts', 'get-caller-identity', []); } catch { return null; }
  const account = typeof who?.Account === 'string' && /^\d{12}$/.test(who.Account) ? who.Account : null;
  if (!account) return null;
  log(`::add-mask::${account}`);
  const url = `https://sqs.${REGION}.amazonaws.com/${account}/${QUEUE_NAME}`;
  log(`::add-mask::${url}`);
  if (typeof who.Arn !== 'string' || !who.Arn.includes(`:assumed-role/${ROLE_NAME}/`)) return null;
  return { account, url };
}

const listAlarms = async (run) => (await run('cloudwatch', 'describe-alarms', ['--alarm-name-prefix', ALARM_NAME_PREFIX])).MetricAlarms ?? [];

async function waitUntil(cond, limitSec, { sleep, now }) {
  const t0 = now();
  for (;;) {
    if (await cond()) return true;
    if (secondsSince(now, t0) >= limitSec) return false;
    await sleep(POLL_SEC * 1000);
  }
}

// ------------------------------------------------------------------ setup
export async function runSetup(deps) {
  const { runner, sleep, now, log } = base(deps);
  const job = 'aws-setup';
  const t0 = now();
  const sec = () => secondsSince(now, t0);
  const me = await identify(runner, log);
  if (!me) { log('0단계: 역할 확인 실패'); return { job, steps: [{ id: 0, status: 'FAIL', sec: sec(), code: 'role' }] }; }
  const { url } = me;
  const fail = (code) => { log(`1단계: FAIL (${code})`); return { job, steps: [{ id: 1, status: 'FAIL', sec: sec(), code }] }; };
  try {
    await runner('sqs', 'get-queue-attributes', ['--queue-url', url, '--attribute-names', 'ApproximateNumberOfMessages']);
    try { await runner('sqs', 'purge-queue', ['--queue-url', url]); } catch (e) { if (!inProgress(e)) log('큐 비우기 건너뜀(오류)'); }
    if (pickAlarm(await listAlarms(runner))) {
      // An alarm of an earlier run: take the tag off and give the engine time to delete it, else the "alarm appears" check would prove nothing.
      try { await runner('sqs', 'untag-queue', ['--queue-url', url, '--tag-keys', 'Monitoring']); } catch { /* the wait below decides */ }
      const gone = await waitUntil(async () => !pickAlarm(await listAlarms(runner)), 300, { sleep, now });
      if (!gone) return fail('leftover');
    }
    await runner('sqs', 'tag-queue', ['--queue-url', url, '--tags', 'Monitoring=on']);
  } catch { return fail('aws'); }
  const tTag = now();
  let errors = 0;
  for (;;) {
    const elapsed = secondsSince(now, tTag);
    try {
      const alarm = pickAlarm(await listAlarms(runner));
      errors = 0;
      if (alarm) {
        const tags = (await runner('cloudwatch', 'list-tags-for-resource', ['--resource-arn', alarm.AlarmArn])).Tags ?? [];
        const managed = tags.some((t) => t.Key === 'ManagedBy' && t.Value === 'AlarmOps');
        if (!managed) return fail('not_managed');
        log(`1단계: PASS (${elapsed}초)`);
        return { job, steps: [{ id: 1, status: 'PASS', sec: elapsed }] };
      }
    } catch {
      if (++errors >= 5) return fail('aws');
    }
    if (elapsed >= LIMIT_SEC.s1) return fail('timeout');
    await sleep(POLL_SEC * 1000);
  }
}

// ------------------------------------------------------------------ hold
export async function runHold(deps) {
  const { runner, sleep, now, log } = base(deps);
  const job = 'aws-hold';
  const t0 = now();
  const sec = () => secondsSince(now, t0);
  const fail = () => { log('4단계(알람 유지): FAIL'); return { job, steps: [{ id: 4, status: 'FAIL', sec: sec(), code: 'hold' }] }; };
  const me = await identify(runner, log);
  if (!me) return fail();
  let alarm;
  try { alarm = pickAlarm(await listAlarms(runner)); } catch { return fail(); }
  if (!alarm) return fail();
  const set = async (state) => {
    try {
      await runner('cloudwatch', 'set-alarm-state', ['--alarm-name', alarm.AlarmName, '--state-value', state, '--state-reason', 'alarmops rehearsal-e2e (test queue)']);
      return true;
    } catch { return false; }
  };
  try { await runner('sqs', 'send-message', ['--queue-url', me.url, '--message-body', 'rehearsal']); } catch { /* the alarm state is what the run needs */ }
  let held = 0;
  for (;;) {
    if (await set('ALARM')) held++;
    const left = HOLD_SEC - sec();
    if (left <= 0) break;
    await sleep(Math.min(HOLD_INTERVAL_SEC, left) * 1000);
    if (sec() >= HOLD_SEC) break;
  }
  let restored = false;
  for (let i = 0; i < 3 && !restored; i++) {
    restored = await set('OK');
    if (!restored) await sleep(5000);
  }
  try { await runner('sqs', 'purge-queue', ['--queue-url', me.url]); } catch { /* cleanup tries again */ }
  if (held === 0 || !restored) return fail();
  log(`4단계(알람 유지): PASS (${sec()}초)`);
  return { job, steps: [{ id: 4, status: 'PASS', sec: sec() }] };
}

// ------------------------------------------------------------------ cleanup
export async function runCleanup(deps) {
  const { runner, sleep, now, log } = base(deps);
  const out = { alarm: 'UNKNOWN', queue: 'UNKNOWN', alarmDeletion: 'UNKNOWN' };
  const result = () => ({ job: 'cleanup-aws', steps: [], cleanup: out });
  let me = null;
  try { me = await identify(runner, log); } catch { me = null; }
  if (!me) return result();
  const { url } = me;
  try {
    await runner('sqs', 'untag-queue', ['--queue-url', url, '--tag-keys', 'Monitoring']);
    const tags = (await runner('sqs', 'list-queue-tags', ['--queue-url', url])).Tags ?? {};
    if ('Monitoring' in tags) await runner('sqs', 'untag-queue', ['--queue-url', url, '--tag-keys', 'Monitoring']);
  } catch { log('태그 제거 확인 못 함'); }
  let alarms = null;
  try { alarms = await listAlarms(runner); } catch { alarms = null; }
  if (alarms == null) {
    out.alarm = 'UNKNOWN';
  } else if (alarms.length === 0) {
    out.alarm = 'NONE';
  } else {
    for (const a of alarms) {
      if (typeof a.AlarmName !== 'string' || !a.AlarmName.startsWith(ALARM_NAME_PREFIX)) continue;
      try { await runner('cloudwatch', 'set-alarm-state', ['--alarm-name', a.AlarmName, '--state-value', 'OK', '--state-reason', 'alarmops rehearsal-e2e cleanup']); } catch { /* judged by the state read below */ }
    }
    try { out.alarm = (await listAlarms(runner)).every((a) => a.StateValue === 'OK') ? 'OK' : 'NOT_OK'; } catch { out.alarm = 'UNKNOWN'; }
  }
  try {
    await runner('sqs', 'purge-queue', ['--queue-url', url]);
    out.queue = 'CLEARED';
  } catch (e) { out.queue = inProgress(e) ? 'CLEARED' : 'UNKNOWN'; }
  if (alarms != null && alarms.length === 0) {
    out.alarmDeletion = 'CONFIRMED';
  } else if (alarms != null) {
    try {
      out.alarmDeletion = (await waitUntil(async () => !pickAlarm(await listAlarms(runner)), 120, { sleep, now })) ? 'CONFIRMED' : 'PENDING';
    } catch { out.alarmDeletion = 'UNKNOWN'; }
  }
  log(`정리: 알람 ${out.alarm} · 큐 ${out.queue} · 알람 삭제 ${out.alarmDeletion}`);
  return result();
}

// ------------------------------------------------------------------ entry
async function main() {
  const mode = process.argv[2];
  const file = process.env.RESULT_FILE;
  const ok = process.env.CREDS_OUTCOME === 'success';
  let result;
  if (mode === 'setup') result = ok ? await runSetup({ runner: cliRunner }) : { job: 'aws-setup', steps: [{ id: 0, status: 'FAIL', sec: 0, code: 'role' }] };
  else if (mode === 'hold') result = ok ? await runHold({ runner: cliRunner }) : { job: 'aws-hold', steps: [{ id: 4, status: 'FAIL', sec: 0, code: 'hold' }] };
  else if (mode === 'cleanup') result = ok ? await runCleanup({ runner: cliRunner }) : { job: 'cleanup-aws', steps: [], cleanup: { alarm: 'UNKNOWN', queue: 'UNKNOWN', alarmDeletion: 'UNKNOWN' } };
  else { console.log('usage: aws.mjs setup|hold|cleanup'); process.exit(2); }
  writeResult(file, result);
  const bad = result.steps.some((s) => s.status === 'FAIL')
    || (result.cleanup && (result.cleanup.alarm === 'UNKNOWN' || result.cleanup.alarm === 'NOT_OK' || result.cleanup.queue !== 'CLEARED'));
  process.exitCode = bad ? 1 : 0;
}
if (isEntryStrict(import.meta.url, process.argv[1])) {
  main().catch(() => { console.log('rehearsal aws: unexpected error'); process.exit(1); });
}
