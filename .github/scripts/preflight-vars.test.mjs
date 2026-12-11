// node --test .github/scripts/preflight-vars.test.mjs   (no node_modules needed)
//
// Contract of .github/scripts/preflight-vars.mjs that these tests fix:
//   export function checkVars(env)
//        env: SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN, SES_FROM_ADDRESS, ALARM_TOPIC_ARN
//        returns { exitCode, items: [{ id, ok, detail }], outputs: { topic_name, ses_identity_sha256 }, summary }
//        item ids: the variable names
import assert from 'node:assert/strict';
import test from 'node:test';
import * as pf from './preflight-vars.mjs';

const ACCOUNT = '123456789012';
const GOOD = {
  SSO_ALLOWED_DOMAINS: 'example.test',
  SES_IDENTITY_ARN: `arn:aws:ses:ap-northeast-2:${ACCOUNT}:identity/alerts.example.test`,
  SES_FROM_ADDRESS: 'alarms@alerts.example.test',
  ALARM_TOPIC_ARN: `arn:aws:sns:ap-northeast-2:${ACCOUNT}:alarmops-alarms`,
};

test('all four set -> OK, exit 0', () => {
  const r = pf.checkVars(GOOD);
  assert.equal(r.exitCode, 0);
  assert.ok(r.items.every((i) => i.ok), JSON.stringify(r.items));
});

for (const name of ['SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS']) {
  test(`${name} missing, empty or blank -> NG, exit 1`, () => {
    for (const v of [undefined, '', '   ']) {
      const env = { ...GOOD };
      if (v === undefined) delete env[name]; else env[name] = v;
      const r = pf.checkVars(env);
      assert.equal(r.exitCode, 1, `${name}=${JSON.stringify(v)}`);
      assert.equal(r.items.find((i) => i.id === name).ok, false);
    }
  });
}

test('ALARM_TOPIC_ARN missing -> NG', () => {
  const env = { ...GOOD };
  delete env.ALARM_TOPIC_ARN;
  assert.equal(pf.checkVars(env).exitCode, 1);
});

test('a topic name other than alarmops-alarms is OK when the ARN matches the pattern', () => {
  const r = pf.checkVars({ ...GOOD, ALARM_TOPIC_ARN: `arn:aws:sns:ap-northeast-2:${ACCOUNT}:team-x_alarms-2` });
  assert.equal(r.exitCode, 0);
  assert.equal(r.outputs.topic_name, 'team-x_alarms-2');
});

test('a malformed ALARM_TOPIC_ARN is NG', () => {
  for (const bad of ['alarmops-alarms', 'arn:aws:sns:ap-northeast-2:123:x', `arn:aws:sqs:ap-northeast-2:${ACCOUNT}:x`, `arn:aws:sns:ap-northeast-2:${ACCOUNT}:`]) {
    assert.equal(pf.checkVars({ ...GOOD, ALARM_TOPIC_ARN: bad }).exitCode, 1, bad);
  }
});

test('outputs are exactly topic_name and a 64-hex ses_identity_sha256, with no account, region or address', () => {
  const r = pf.checkVars(GOOD);
  assert.deepEqual(Object.keys(r.outputs).sort(), ['ses_identity_sha256', 'topic_name']);
  assert.equal(r.outputs.topic_name, 'alarmops-alarms');
  assert.match(r.outputs.ses_identity_sha256, /^[0-9a-f]{64}$/);
  const out = JSON.stringify(r.outputs);
  for (const s of [ACCOUNT, 'ap-northeast-2', 'example.test', 'arn:', '@']) assert.ok(!out.includes(s), s);
});

test('the summary does not print the values (account, address, domain)', () => {
  const r = pf.checkVars(GOOD);
  for (const s of [ACCOUNT, 'alarms@alerts.example.test', 'alerts.example.test']) assert.ok(!r.summary.includes(s), s);
});
