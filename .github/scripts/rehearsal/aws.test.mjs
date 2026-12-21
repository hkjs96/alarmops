// node --test .github/scripts/rehearsal/aws.test.mjs   (#334, D-70; needs no node_modules, no AWS)
//
// Contract of .github/scripts/rehearsal/aws.mjs that these tests fix (AWS is replaced by a fake runner that keeps state):
//   export const ALLOWED                       Set of 'service command' the script may call (the plan's role actions)
//   export function cliRunner(service, command, args)   rejects anything outside ALLOWED without running a process
//   export async function runSetup({ runner, sleep, now, log })   -> { job: 'aws-setup', steps: [{ id, status, sec, code? }] }
//        step 0 FAIL('role') when the caller is not the rehearsal role (nothing else is called);
//        step 1: purge, tag Monitoring=on, wait for the engine alarm (ManagedBy=AlarmOps). codes: timeout, leftover, not_managed, aws
//   export async function runHold({ runner, sleep, now, log })    -> { job: 'aws-hold', steps: [{ id: 4, ... code: 'hold' }] }
//        sends one message, sets ALARM at once and every HOLD_INTERVAL_SEC for HOLD_SEC, then OK and purge
//   export async function runCleanup({ runner, sleep, now, log }) -> { job: 'cleanup-aws', steps: [], cleanup: { alarm, queue, alarmDeletion } }
//        alarm OK|NONE|NOT_OK|UNKNOWN, queue CLEARED|UNKNOWN, alarmDeletion CONFIRMED|PENDING|UNKNOWN. Never throws.
// runner(service, command, args[]) -> Promise<json>; args are the CLI arguments as an array (one element per token).
// log(line) receives everything printed. The first line printed after the account is known is `::add-mask::<account>`.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as aws from './aws.mjs';

const ACCOUNT = '111122223333';
const Q = 'alarmops-rehearsal-ci';
const URL = `https://sqs.ap-northeast-2.amazonaws.com/${ACCOUNT}/${Q}`;
const PREFIX = '[SQS] alarmops-rehearsal-ci ';
const ALARM = `${PREFIX}ApproximateNumberOfMessagesVisible (TagName: ${Q})`;
const ARN = `arn:aws:cloudwatch:ap-northeast-2:${ACCOUNT}:alarm:${ALARM}`;
const PLAN_CALLS = new Set([
  'sts get-caller-identity',
  'sqs get-queue-attributes', 'sqs list-queue-tags', 'sqs send-message', 'sqs purge-queue', 'sqs tag-queue', 'sqs untag-queue',
  'cloudwatch describe-alarms', 'cloudwatch set-alarm-state', 'cloudwatch list-tags-for-resource',
]);
const START = Date.parse('2026-12-21T01:00:00Z');
const arg = (args, name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const awsError = (code) => Object.assign(new Error(`An error occurred (${code}) when calling the operation: User arn:aws:sts::${ACCOUNT}:assumed-role/x/y is not authorized on ${URL}`), { code });

// A fake AWS account: the engine creates the alarm `appearAfter` seconds after Monitoring=on and deletes it `deleteAfter` seconds after the tag is gone.
function world(o = {}) {
  const w = {
    t: 0, calls: [], tagOn: false, tagAt: null, untagAt: null, hadAlarm: false, queueMessages: 0, purges: 0, messages: 0,
    states: [], // [t, name, state]
    appearAfter: 90, deleteAfter: 30, managedTag: true, caller: o.caller ?? `arn:aws:sts::${ACCOUNT}:assumed-role/AlarmOpsRehearsal-CI/alarmops-rehearsal`,
    fail: o.fail ?? (() => false), ...o,
  };
  w.exists = () => {
    if (w.stay) return true;
    if (w.tagOn) return w.tagAt != null && w.t >= w.tagAt + w.appearAfter;
    if (w.untagAt != null) return Boolean(w.hadAlarm) && w.t < w.untagAt + w.deleteAfter;
    return false;
  };
  w.alarmNow = () => (w.exists() ? { MetricName: 'ApproximateNumberOfMessagesVisible' } : null);
  w.clock = { sleep: async (ms) => { w.t += ms / 1000; }, now: () => new Date(START + w.t * 1000) };
  w.runner = async (service, command, args) => {
    const key = `${service} ${command}`;
    w.calls.push({ key, args, t: w.t });
    assert.ok(Array.isArray(args) && args.every((a) => typeof a === 'string'), 'args are an array of strings');
    assert.ok(PLAN_CALLS.has(key), `call outside the plan: ${key}`);
    const f = w.fail(key, args, w);
    if (f) throw awsError(f === true ? 'AccessDenied' : f);
    switch (key) {
      case 'sts get-caller-identity': return { Account: ACCOUNT, Arn: w.caller, UserId: 'AROAXXXX:alarmops-rehearsal' };
      case 'sqs get-queue-attributes': assert.equal(arg(args, '--queue-url'), URL); return { Attributes: { ApproximateNumberOfMessages: String(w.queueMessages) } };
      case 'sqs list-queue-tags': assert.equal(arg(args, '--queue-url'), URL); return { Tags: w.tagOn ? { Monitoring: 'on' } : {} };
      case 'sqs send-message': assert.equal(arg(args, '--queue-url'), URL); w.messages++; w.queueMessages++; return { MessageId: 'm1' };
      case 'sqs purge-queue': assert.equal(arg(args, '--queue-url'), URL); w.purges++; w.queueMessages = 0; return {};
      case 'sqs tag-queue':
        assert.equal(arg(args, '--queue-url'), URL);
        w.tagOn = true; w.tagAt = w.t; return {};
      case 'sqs untag-queue': assert.equal(arg(args, '--queue-url'), URL); w.hadAlarm = w.exists(); w.tagOn = false; w.untagAt = w.t; return {};
      case 'cloudwatch describe-alarms': {
        assert.equal(arg(args, '--alarm-name-prefix'), PREFIX);
        assert.ok(!args.includes('--alarm-names'), 'no list argument that starts with [ (AWS CLI reads it as JSON)');
        const a = w.alarmNow();
        const last = [...w.states].reverse().find((s) => s[1] === ALARM);
        return { MetricAlarms: a ? [{ AlarmName: ALARM, AlarmArn: ARN, StateValue: last ? last[2] : 'OK', MetricName: a.MetricName }] : [] };
      }
      case 'cloudwatch list-tags-for-resource':
        assert.equal(arg(args, '--resource-arn'), ARN);
        return { Tags: w.managedTag ? [{ Key: 'ManagedBy', Value: 'AlarmOps' }] : [] };
      case 'cloudwatch set-alarm-state': {
        const name = arg(args, '--alarm-name');
        assert.ok(name.startsWith(PREFIX), 'SetAlarmState outside the pattern would be denied');
        assert.ok(['ALARM', 'OK'].includes(arg(args, '--state-value')));
        w.states.push([w.t, name, arg(args, '--state-value')]);
        return {};
      }
      default: throw new Error('unreachable');
    }
  };
  return w;
}
const run = (fn, w) => { const logs = []; return fn({ runner: w.runner, sleep: w.clock.sleep, now: w.clock.now, log: (l) => logs.push(String(l)) }).then((r) => ({ r, logs })); };
const step = (r, id) => r.steps.find((s) => s.id === id);

function assertNoLeak(logs) {
  const shown = logs.filter((l) => !l.startsWith('::add-mask::'));
  for (const l of shown) {
    assert.doesNotMatch(l, /[0-9]{12}/, l);
    assert.doesNotMatch(l, /arn:aws|amazonaws\.com|AccessDenied|is not authorized|assumed-role|AROA/, l);
  }
}

test('the allowed call list is the plan list and cliRunner refuses everything else without running a process', async () => {
  assert.deepEqual([...aws.ALLOWED].sort(), [...PLAN_CALLS].sort());
  for (const [s, c] of [['iam', 'list-roles'], ['cloudwatch', 'put-metric-alarm'], ['cloudwatch', 'delete-alarms'], ['sqs', 'set-queue-attributes'], ['sqs', 'delete-queue'], ['s3', 'ls'], ['sts', 'assume-role']]) {
    await assert.rejects(aws.cliRunner(s, c, []), /not allowed/, `${s} ${c}`);
  }
});

// ------------------------------------------------------------------ setup (step 0 role, step 1 alarm)
test('setup: PASS with the time it took; the account is masked first; Monitoring=on is the only tag; purge before tag', async () => {
  const w = world();
  const { r, logs } = await run(aws.runSetup, w);
  assert.equal(r.job, 'aws-setup');
  assert.equal(step(r, 1).status, 'PASS');
  assert.ok(step(r, 1).sec >= 90 && step(r, 1).sec <= 120, String(step(r, 1).sec));
  assert.equal(logs[0], `::add-mask::${ACCOUNT}`);
  const tags = w.calls.filter((c) => c.key === 'sqs tag-queue');
  assert.equal(tags.length, 1);
  assert.deepEqual(tags[0].args, ['--queue-url', URL, '--tags', 'Monitoring=on']);
  const firstPurge = w.calls.findIndex((c) => c.key === 'sqs purge-queue');
  const firstTag = w.calls.findIndex((c) => c.key === 'sqs tag-queue');
  assert.ok(firstPurge >= 0 && firstPurge < firstTag, 'purge before tag');
  assert.equal(w.calls.filter((c) => c.key === 'cloudwatch set-alarm-state').length, 0, 'setup does not touch the alarm state');
  assertNoLeak(logs);
});

test('setup: the alarm must carry ManagedBy=AlarmOps, else FAIL not_managed', async () => {
  const w = world({ managedTag: false });
  const { r } = await run(aws.runSetup, w);
  assert.equal(step(r, 1).status, 'FAIL');
  assert.equal(step(r, 1).code, 'not_managed');
});

test('setup: no alarm within the limit is FAIL timeout, after about 20 minutes and not much later', async () => {
  const w = world({ appearAfter: 1e9 });
  const { r, logs } = await run(aws.runSetup, w);
  assert.equal(step(r, 1).status, 'FAIL');
  assert.equal(step(r, 1).code, 'timeout');
  assert.ok(step(r, 1).sec >= 1200 && step(r, 1).sec <= 1260, String(step(r, 1).sec));
  assertNoLeak(logs);
});

test('setup: an alarm left by an earlier run that does not go away is FAIL leftover, and nothing is tagged', async () => {
  const w = world({ stay: true });
  const { r } = await run(aws.runSetup, w);
  assert.equal(step(r, 1).code, 'leftover');
  assert.equal(w.calls.filter((c) => c.key === 'sqs tag-queue').length, 0);
});

test('setup: an alarm that the engine is still deleting is waited for, then the run goes on', async () => {
  const w = world({ deleteAfter: 60 });
  w.hadAlarm = true;
  w.untagAt = 0; // the previous cleanup removed the tag at t=0
  const { r } = await run(aws.runSetup, w);
  assert.equal(step(r, 1).status, 'PASS');
  assert.equal(w.calls.filter((c) => c.key === 'sqs tag-queue').length, 1);
});

test('setup: the wrong caller stops at step 0 and calls nothing else', async () => {
  const w = world({ caller: `arn:aws:sts::${ACCOUNT}:assumed-role/SomeOtherRole/x` });
  const { r, logs } = await run(aws.runSetup, w);
  assert.equal(step(r, 0).status, 'FAIL');
  assert.equal(step(r, 0).code, 'role');
  assert.deepEqual([...new Set(w.calls.map((c) => c.key))], ['sts get-caller-identity']);
  assertNoLeak(logs);
});

test('setup: AccessDenied is FAIL aws; the AWS message and the account never reach the log', async () => {
  const w = world({ fail: (key) => key === 'sqs tag-queue' && 'AccessDenied' });
  const { r, logs } = await run(aws.runSetup, w);
  assert.equal(step(r, 1).status, 'FAIL');
  assert.equal(step(r, 1).code, 'aws');
  assertNoLeak(logs);
});

// ------------------------------------------------------------------ hold (step 4, first half)
test('hold: ALARM now and every 45 s for 8 minutes, one message, then OK and purge', async () => {
  const w = world({ appearAfter: 0 });
  w.tagOn = true; w.tagAt = 0;
  const { r, logs } = await run(aws.runHold, w);
  assert.equal(step(r, 4).status, 'PASS');
  const alarms = w.states.filter((s) => s[2] === 'ALARM');
  assert.ok(alarms.length >= 10 && alarms.length <= 12, String(alarms.length));
  assert.equal(alarms[0][0], 0, 'ALARM at once');
  for (let i = 1; i < alarms.length; i++) assert.ok(alarms[i][0] - alarms[i - 1][0] <= 50, 'never longer than 50 s between two ALARM calls');
  const last = w.states[w.states.length - 1];
  assert.equal(last[2], 'OK');
  assert.ok(last[0] >= 480 && last[0] <= 500, String(last[0]));
  assert.equal(w.messages, 1);
  assert.equal(w.queueMessages, 0, 'queue purged at the end');
  assertNoLeak(logs);
});

test('hold: one failed call does not stop the hold', async () => {
  let n = 0;
  const w = world({ appearAfter: 0, fail: (key, args) => key === 'cloudwatch set-alarm-state' && arg(args, '--state-value') === 'ALARM' && ++n === 3 && 'ThrottlingException' });
  w.tagOn = true; w.tagAt = 0;
  const { r } = await run(aws.runHold, w);
  assert.equal(step(r, 4).status, 'PASS');
  assert.equal(w.states[w.states.length - 1][2], 'OK');
});

test('hold: if the alarm can never be set, or never be put back to OK, step 4 is FAIL hold', async () => {
  let w = world({ appearAfter: 0, fail: (key, args) => key === 'cloudwatch set-alarm-state' && arg(args, '--state-value') === 'ALARM' });
  w.tagOn = true; w.tagAt = 0;
  let { r } = await run(aws.runHold, w);
  assert.equal(step(r, 4).status, 'FAIL');
  assert.equal(step(r, 4).code, 'hold');
  w = world({ appearAfter: 0, fail: (key, args) => key === 'cloudwatch set-alarm-state' && arg(args, '--state-value') === 'OK' });
  w.tagOn = true; w.tagAt = 0;
  ({ r } = await run(aws.runHold, w));
  assert.equal(step(r, 4).status, 'FAIL');
  assert.equal(step(r, 4).code, 'hold');
});

test('hold: no alarm found is FAIL hold at once', async () => {
  const w = world({ appearAfter: 1e9 });
  const { r } = await run(aws.runHold, w);
  assert.equal(step(r, 4).code, 'hold');
  assert.equal(w.states.length, 0);
  assert.ok(w.t < 60);
});

// ------------------------------------------------------------------ cleanup
test('cleanup: tag removed, alarm OK, queue purged, deletion confirmed', async () => {
  const w = world({ appearAfter: 0, deleteAfter: 30 });
  w.tagOn = true; w.tagAt = 0;
  w.states.push([0, ALARM, 'ALARM']);
  const { r, logs } = await run(aws.runCleanup, w);
  assert.equal(w.tagOn, false);
  const untag = w.calls.find((c) => c.key === 'sqs untag-queue');
  assert.deepEqual(untag.args, ['--queue-url', URL, '--tag-keys', 'Monitoring']);
  assert.equal(w.states[w.states.length - 1][2], 'OK');
  assert.equal(w.purges >= 1, true);
  assert.deepEqual(r.cleanup, { alarm: 'OK', queue: 'CLEARED', alarmDeletion: 'CONFIRMED' });
  assertNoLeak(logs);
});

test('cleanup: an alarm the engine has not deleted yet is reported as PENDING, after a bounded wait', async () => {
  const w = world({ appearAfter: 0, deleteAfter: 1e9 });
  w.tagOn = true; w.tagAt = 0;
  const { r } = await run(aws.runCleanup, w);
  assert.equal(r.cleanup.alarmDeletion, 'PENDING');
  assert.equal(r.cleanup.alarm, 'OK');
  assert.ok(w.t <= 180, String(w.t));
});

test('cleanup: with no alarm at all the alarm is NONE', async () => {
  const w = world({ appearAfter: 1e9 });
  const { r } = await run(aws.runCleanup, w);
  assert.equal(r.cleanup.alarm, 'NONE');
});

test('cleanup: every AWS call failing never throws and reports UNKNOWN, with nothing leaked', async () => {
  const w = world({ fail: () => true });
  const { r, logs } = await run(aws.runCleanup, w);
  assert.deepEqual(r.cleanup, { alarm: 'UNKNOWN', queue: 'UNKNOWN', alarmDeletion: 'UNKNOWN' });
  assertNoLeak(logs);
});

test('cleanup: a failing untag does not stop the alarm and queue steps', async () => {
  const w = world({ appearAfter: 0, fail: (key) => key === 'sqs untag-queue' && 'AccessDenied' });
  w.tagOn = true; w.tagAt = 0;
  w.states.push([0, ALARM, 'ALARM']);
  const { r } = await run(aws.runCleanup, w);
  assert.equal(w.states[w.states.length - 1][2], 'OK');
  assert.equal(r.cleanup.queue, 'CLEARED');
});

test('every scenario above stays inside the plan call list (the fake asserts it) and no write outside the test queue and alarm', async () => {
  const w = world({ appearAfter: 0 });
  await run(aws.runSetup, w);
  await run(aws.runHold, w);
  await run(aws.runCleanup, w);
  for (const c of w.calls) {
    assert.ok(PLAN_CALLS.has(c.key), c.key);
    for (const a of c.args) assert.doesNotMatch(a, /arn:aws:iam|secret|bucket/i);
  }
});
