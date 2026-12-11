// node --test .github/scripts/preflight-aws.test.mjs   (no node_modules needed)
//
// Contract of .github/scripts/preflight-aws.mjs that these tests fix:
//   export async function runAwsPreflight({ env, runner })
//        env.CREDS_OUTCOME   outcome of the credentials step ('success' | 'failure' | ...)
//        env.TOPIC_NAME      topic_name output of the vars job (the topic name only)
//        runner(service, command, args) -> parsed JSON result; throws on an AWS error. Calls the AWS CLI in production.
//        returns { exitCode, items: [{ id, ok, detail }], summary }
//        item ids: sts, alarms, secret, sns, ses
//   The topic ARN is built from the sts account, ap-northeast-2 and TOPIC_NAME.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as pf from './preflight-aws.mjs';

const ACCOUNT = '123456789012';
const TOPIC = 'my-custom-alarms';
const LEAKS = ['db.leakhost-7f3a.supabase.co', 'leak_db_user_9x', 'LeakPassw0rd!zz', 'leak.person@leak-corp.example', '987654321098'];
const ALLOWED = ['sts get-caller-identity', 'cloudwatch describe-alarms', 'secretsmanager describe-secret', 'sns list-subscriptions-by-topic', 'sesv2 list-email-identities'];

function fakeRunner({ fail = {}, account = ACCOUNT } = {}) {
  const calls = [];
  const runner = async (service, command, args = []) => {
    const key = `${service} ${command}`;
    calls.push({ key, args });
    if (fail[key]) throw new Error(fail[key]);
    switch (key) {
      case 'sts get-caller-identity': return { Account: account, Arn: `arn:aws:sts::${account}:assumed-role/x/y`, UserId: 'AROAX' };
      case 'cloudwatch describe-alarms': return { MetricAlarms: [] };
      case 'secretsmanager describe-secret': return { Name: 'alarmops/x' };
      case 'sns list-subscriptions-by-topic': return { Subscriptions: [] };
      case 'sesv2 list-email-identities': return { EmailIdentities: [] };
      default: throw new Error(`unexpected call ${key}`);
    }
  };
  return { runner, calls };
}

async function run(env = {}, opts = {}) {
  const f = fakeRunner(opts);
  const writes = [];
  const orig = process.stdout.write;
  process.stdout.write = (c) => { writes.push(String(c)); return true; };
  let res;
  try { res = await pf.runAwsPreflight({ env: { CREDS_OUTCOME: 'success', TOPIC_NAME: TOPIC, ...env }, runner: f.runner }); } finally { process.stdout.write = orig; }
  return { ...res, calls: f.calls, stdout: writes.join(''), item: (id) => res.items.find((i) => i.id === id) };
}

test('all calls succeed -> every item OK, exit 0', async () => {
  const r = await run();
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.items.map((i) => i.id).sort(), ['alarms', 'secret', 'ses', 'sns', 'sts']);
  assert.ok(r.items.every((i) => i.ok), JSON.stringify(r.items));
});

test('the runner only receives the five read calls', async () => {
  const r = await run();
  assert.deepEqual([...new Set(r.calls.map((c) => c.key))].sort(), [...ALLOWED].sort());
  assert.ok(r.calls.every((c) => ALLOWED.includes(c.key)));
});

test('the topic ARN is built from the sts account, ap-northeast-2 and topic_name', async () => {
  const r = await run({ TOPIC_NAME: 'another-topic' }, { account: '210987654321' });
  const sns = r.calls.find((c) => c.key === 'sns list-subscriptions-by-topic');
  assert.ok(sns.args.includes('arn:aws:sns:ap-northeast-2:210987654321:another-topic'), JSON.stringify(sns.args));
});

test('CREDS_OUTCOME=failure: every AWS item NG, no AWS call, the 4-7 hint appears, exit 1', async () => {
  const r = await run({ CREDS_OUTCOME: 'failure' });
  assert.equal(r.exitCode, 1);
  assert.equal(r.calls.length, 0);
  assert.ok(r.items.length >= 5 && r.items.every((i) => !i.ok));
  assert.match(r.summary, /4-7/);
});

test('SNS AccessDenied: sns NG with the AlarmTopicName hint', async () => {
  const r = await run({}, { fail: { 'sns list-subscriptions-by-topic': 'An error occurred (AccessDenied) when calling ListSubscriptionsByTopic' } });
  assert.equal(r.item('sns').ok, false);
  assert.equal(r.exitCode, 1);
  assert.ok(r.summary.includes('AlarmTopicName을 ALARM_TOPIC_ARN의 이름으로(4-7)'), r.summary);
  assert.equal(r.item('sts').ok, true);
});

test('any runner exception makes that item NG and the exit code 1', async () => {
  for (const [key, id] of [['sts get-caller-identity', 'sts'], ['cloudwatch describe-alarms', 'alarms'], ['secretsmanager describe-secret', 'secret'], ['sesv2 list-email-identities', 'ses']]) {
    const r = await run({}, { fail: { [key]: 'Kaboom' } });
    assert.equal(r.item(id).ok, false, id);
    assert.equal(r.exitCode, 1, id);
  }
});

test('no host, DB user, password, mail address or account number in the summary or stdout', async () => {
  const text = (r) => `${r.summary}\n${r.stdout}\n${JSON.stringify(r.items)}`;
  const outs = [
    await run({}, { account: LEAKS[4] }),
    await run({}, { fail: { 'sts get-caller-identity': `denied for ${LEAKS.join(' ')}` } }),
    await run({}, { fail: { 'sns list-subscriptions-by-topic': `AccessDenied ${LEAKS.join(' ')}` } }),
    await run({}, { fail: { 'cloudwatch describe-alarms': `bad ${LEAKS.join(' ')}` } }),
    await run({}, { fail: { 'sesv2 list-email-identities': `bad ${LEAKS.join(' ')}` } }),
    await run({ CREDS_OUTCOME: 'failure' }),
  ];
  for (const r of outs) for (const leak of LEAKS) assert.ok(!text(r).includes(leak), `leaked ${leak}`);
  // the real account is not printed either, even when everything succeeds
  assert.ok(!text(await run()).includes(ACCOUNT));
});
