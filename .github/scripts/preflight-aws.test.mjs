// node --test .github/scripts/preflight-aws.test.mjs   (no node_modules needed)
//
// Contract of .github/scripts/preflight-aws.mjs that these tests fix:
//   export async function runAwsPreflight({ env, runner })
//        env.CREDS_OUTCOME   outcome of the credentials step ('success' | 'failure' | ...)
//        env.TOPIC_NAME      topic_name output of the vars job (the topic name only)
//        env.SES_IDENTITY_ARN  the SES identity ARN, read by this job from its own `preflight` environment secret (#426: no hash crosses jobs)
//        runner(service, command, args) -> parsed JSON result; throws on an AWS error. Calls the AWS CLI in production.
//        returns { exitCode, items: [{ id, ok, detail }], summary }
//        item ids: sts, alarms, secret, sns, ses
//   The topic ARN is built from the sts account, ap-northeast-2 and TOPIC_NAME.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import * as pf from './preflight-aws.mjs';

const IDENT = 'sender@leak-corp.example';
const IDENT_ARN = `arn:aws:ses:ap-northeast-2:123456789012:identity/${IDENT}`; // #426: the secret itself, read inside this job
const ACCOUNT = '123456789012';
const TOPIC = 'my-custom-alarms';
const LEAKS = ['db.leakhost-7f3a.supabase.co', 'leak_db_user_9x', 'LeakPassw0rd!zz', 'leak.person@leak-corp.example', '987654321098'];
const ALLOWED = ['sts get-caller-identity', 'cloudwatch describe-alarms', 'secretsmanager describe-secret', 'sns list-subscriptions-by-topic', 'sesv2 list-email-identities'];

function fakeRunner({ fail = {}, account = ACCOUNT, over = {} } = {}) {
  const calls = [];
  const runner = async (service, command, args = []) => {
    const key = `${service} ${command}`;
    calls.push({ key, args });
    if (fail[key]) throw new Error(fail[key]);
    if (key in over) return over[key];
    switch (key) {
      case 'sts get-caller-identity': return { Account: account, Arn: `arn:aws:sts::${account}:assumed-role/x/y`, UserId: 'AROAX' };
      case 'cloudwatch describe-alarms': return { MetricAlarms: [{ AlarmName: 'alarmops-monitor-watcher-errors', StateValue: 'OK' }] };
      case 'secretsmanager describe-secret': return { Name: 'alarmops/x', VersionIdsToStages: { v1: ['AWSCURRENT'] } };
      case 'sns list-subscriptions-by-topic': return { Subscriptions: [{ Protocol: 'email', SubscriptionArn: 'arn:aws:sns:ap-northeast-2:123456789012:t:abc' }] };
      case 'sesv2 list-email-identities': return { EmailIdentities: [{ IdentityName: IDENT, VerificationStatus: 'SUCCESS', SendingEnabled: true }] };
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
  try { res = await pf.runAwsPreflight({ env: { CREDS_OUTCOME: 'success', TOPIC_NAME: TOPIC, SES_IDENTITY_ARN: IDENT_ARN, ...env }, runner: f.runner }); } finally { process.stdout.write = orig; }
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

const OK_ALARM = { MetricAlarms: [{ StateValue: 'OK' }] };
const ng = async (id, over, env = {}) => {
  const r = await run(env, { over });
  assert.equal(r.item(id).ok, false, `${id}: ${r.item(id).detail}`);
  assert.equal(r.exitCode, 1);
};
const ok = async (id, over, env = {}) => {
  const r = await run(env, { over });
  assert.equal(r.item(id).ok, true, `${id}: ${r.item(id).detail}`);
};

test('alarms: empty, ALARM and INSUFFICIENT_DATA are NG; OK is OK', async () => {
  await ng('alarms', { 'cloudwatch describe-alarms': { MetricAlarms: [] } });
  await ng('alarms', { 'cloudwatch describe-alarms': {} });
  await ng('alarms', { 'cloudwatch describe-alarms': { MetricAlarms: [{ StateValue: 'ALARM' }] } });
  await ng('alarms', { 'cloudwatch describe-alarms': { MetricAlarms: [{ StateValue: 'INSUFFICIENT_DATA' }] } });
  await ok('alarms', { 'cloudwatch describe-alarms': OK_ALARM });
});

test('secret: no version info, no AWSCURRENT and DeletedDate are NG', async () => {
  await ng('secret', { 'secretsmanager describe-secret': { Name: 'x' } });
  await ng('secret', { 'secretsmanager describe-secret': { Name: 'x', VersionIdsToStages: {} } });
  await ng('secret', { 'secretsmanager describe-secret': { Name: 'x', VersionIdsToStages: { v1: ['AWSPREVIOUS'] } } });
  await ng('secret', { 'secretsmanager describe-secret': { Name: 'x', DeletedDate: 1, VersionIdsToStages: { v1: ['AWSCURRENT'] } } });
  await ok('secret', { 'secretsmanager describe-secret': { Name: 'x', VersionIdsToStages: { v1: ['AWSCURRENT'] } } });
});

test('sns: zero subscriptions, only pending, non-email are NG; one confirmed email is OK', async () => {
  const k = 'sns list-subscriptions-by-topic';
  await ng('sns', { [k]: { Subscriptions: [] } });
  await ng('sns', { [k]: {} });
  await ng('sns', { [k]: { Subscriptions: [{ Protocol: 'email', SubscriptionArn: 'PendingConfirmation' }] } });
  await ng('sns', { [k]: { Subscriptions: [{ Protocol: 'https', SubscriptionArn: 'arn:aws:sns:x:1:t:a' }] } });
  await ok('sns', { [k]: { Subscriptions: [{ Protocol: 'email', SubscriptionArn: 'PendingConfirmation' }, { Protocol: 'email', SubscriptionArn: 'arn:aws:sns:x:1:t:a' }] } });
});

test('ses: matching identity verified and enabled is OK; mismatch, unverified, disabled, no/bad/foreign-region ARN are NG', async () => {
  const k = 'sesv2 list-email-identities';
  const id = (o) => ({ [k]: { EmailIdentities: [{ IdentityName: IDENT, VerificationStatus: 'SUCCESS', SendingEnabled: true, ...o }] } });
  await ok('ses', id({}));
  await ng('ses', id({ IdentityName: 'other@leak-corp.example' }));
  await ng('ses', { [k]: { EmailIdentities: [] } });
  await ng('ses', id({ VerificationStatus: 'PENDING' }));
  await ng('ses', id({ SendingEnabled: false }));
  await ng('ses', id({}), { SES_IDENTITY_ARN: '' });
  await ng('ses', id({}), { SES_IDENTITY_ARN: undefined });
  await ng('ses', id({}), { SES_IDENTITY_ARN: 'xyz' });
  await ng('ses', id({}), { SES_IDENTITY_ARN: 'arn:aws:ses:us-east-1:123456789012:identity/sender@leak-corp.example' });
  await ng('ses', id({}), { SES_IDENTITY_ARN: 'arn:aws:ses:ap-northeast-2:123456789012:identity/different@leak-corp.example' });
});

test('#426: the old hash input is ignored and the identity ARN/name never reaches stdout or the summary', async () => {
  const sha = createHash('sha256').update(IDENT).digest('hex');
  const r = await run({ SES_IDENTITY_ARN: '', SES_IDENTITY_SHA256: sha });
  assert.equal(r.item('ses').ok, false, 'a hash alone must not satisfy the ses row');
  const good = await run();
  for (const frag of [IDENT, '123456789012', 'leak-corp']) assert.ok(!good.stdout.includes(frag) && !good.summary.includes(frag), frag);
});

test('#426 S2: an ARN of another account with the same identity name is NG (fixed text, no value printed); the caller account is OK', async () => {
  const other = 'arn:aws:ses:ap-northeast-2:987654321098:identity/sender@leak-corp.example';
  const r = await run({ SES_IDENTITY_ARN: other });
  assert.equal(r.item('ses').ok, false, JSON.stringify(r.item('ses')));
  for (const frag of ['987654321098', ACCOUNT, IDENT, 'leak-corp']) assert.ok(!r.item('ses').detail.includes(frag) && !r.stdout.includes(frag) && !r.summary.includes(frag), frag);
  // the sts call failed: the account is unknown, so the identity cannot be bound to it
  const noSts = await run({}, { fail: { 'sts get-caller-identity': 'AccessDenied' } });
  assert.equal(noSts.item('ses').ok, false);
  assert.equal((await run()).item('ses').ok, true);
});
