// node --test .github/scripts/preflight-vars.test.mjs   (no node_modules needed)
//
// Contract of .github/scripts/preflight-vars.mjs that these tests fix:
//   export function checkVars(env)
//        env: SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN, SES_FROM_ADDRESS, ALARM_TOPIC_ARN
//        returns { exitCode, items: [{ id, ok, detail }], outputs: { topic_name, ses_identity_set }, summary }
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

test('outputs are exactly topic_name and the boolean ses_identity_set: no hash, no value derived from the SES identity (#424 security)', () => {
  const r = pf.checkVars(GOOD);
  assert.deepEqual(Object.keys(r.outputs).sort(), ['ses_identity_set', 'topic_name']);
  assert.equal(r.outputs.topic_name, 'alarmops-alarms');
  assert.equal(r.outputs.ses_identity_set, 'true');
  const out = JSON.stringify(r.outputs);
  for (const s of [ACCOUNT, 'ap-northeast-2', 'example.test', 'arn:', '@']) assert.ok(!out.includes(s), s);
  assert.ok(!/[0-9a-f]{32}/.test(out), 'no hash-like output');
  assert.equal(pf.checkVars({ ...GOOD, SES_IDENTITY_ARN: '' }).outputs.ses_identity_set, 'false');
  assert.equal(pf.checkVars({ ...GOOD, SES_IDENTITY_ARN: 'not-an-arn' }).outputs.ses_identity_set, 'false');
});

test('the summary does not print the values (account, address, domain)', () => {
  const r = pf.checkVars(GOOD);
  for (const s of [ACCOUNT, 'alarms@alerts.example.test', 'alerts.example.test']) assert.ok(!r.summary.includes(s), s);
});

// ---- #424: SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN, SES_FROM_ADDRESS come from environment secrets -----------------------------
// env keeps the same names (the workflow maps secrets.* to them); LEGACY_VAR_<KEY>=1 says a same-name variable still exists
// (a flag set by an `if:` step; the variable's value never reaches the script).
const SECRET_NAMES = ['SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS'];
for (const name of SECRET_NAMES) {
  test(`${name}: only a leftover variable -> NG with variable-must-move-to-secret, no value`, () => {
    const env = { ...GOOD, [name]: '', [`LEGACY_VAR_${name}`]: '1' };
    const r = pf.checkVars(env);
    assert.equal(r.exitCode, 1);
    const item = r.items.find((i) => i.id === name);
    assert.equal(item.ok, false);
    assert.match(item.detail, /variable-must-move-to-secret/);
    assert.match(item.detail, /Secrets/);
    assert.ok(r.summary.includes('variable-must-move-to-secret'));
  });

  test(`${name}: secret and leftover variable -> OK, the row names the variable to delete`, () => {
    const r = pf.checkVars({ ...GOOD, [`LEGACY_VAR_${name}`]: '1' });
    assert.equal(r.exitCode, 0);
    const item = r.items.find((i) => i.id === name);
    assert.equal(item.ok, true);
    assert.match(item.detail, /variable-still-set/);
  });

  test(`${name}: neither -> still the plain empty NG (no move hint)`, () => {
    const r = pf.checkVars({ ...GOOD, [name]: '' });
    assert.equal(r.exitCode, 1);
    assert.doesNotMatch(r.items.find((i) => i.id === name).detail, /variable-must-move-to-secret/);
  });
}

test('ALARM_TOPIC_ARN stays a variable: a LEGACY_VAR_ALARM_TOPIC_ARN flag changes nothing', () => {
  const r = pf.checkVars({ ...GOOD, LEGACY_VAR_ALARM_TOPIC_ARN: '1' });
  assert.equal(r.exitCode, 0);
  assert.doesNotMatch(r.items.find((i) => i.id === 'ALARM_TOPIC_ARN').detail, /variable-/);
});

test('no output holds a value: summary, details and outputs, with every flag and secret set', () => {
  const env = { ...GOOD, LEGACY_VAR_SSO_ALLOWED_DOMAINS: '1', LEGACY_VAR_SES_IDENTITY_ARN: '1', LEGACY_VAR_SES_FROM_ADDRESS: '1' };
  const r = pf.checkVars(env);
  const all = r.summary + JSON.stringify(r.items) + JSON.stringify(r.outputs);
  for (const v of ['example.test', 'alerts.example.test', 'alarms@', ACCOUNT, 'identity/']) assert.ok(!all.includes(v), v);
  assert.ok(!('ses_identity_sha256' in r.outputs));
  const bad = pf.checkVars({ ...GOOD, SES_IDENTITY_ARN: 'zqarn-not-an-arn', SSO_ALLOWED_DOMAINS: 'zq sso', SES_FROM_ADDRESS: 'zqfrom' });
  assert.ok(!(bad.summary + JSON.stringify(bad.items)).includes('zq'));
});
