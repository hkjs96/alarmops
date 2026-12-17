// node --test .github/scripts/config-schema-human-digits.test.mjs
// #391 PR-A tests for config-schema.mjs: (1) human-input keys never sit in `values` (12/17 user decision: company domains are typed by a
// person into GitHub/Vercel variables, the file keeps them pending), (2) the digit rules of the security recommendations on #406:
// separators `, + =` and every other non-alphanumeric character no longer hide an account id, and 13+ digit numbers are refused.
// New file on purpose: the 1st part tests (check-config.test.mjs) stay as they are except where the human-input rule changes them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkConfigText, HUMAN_INPUT_KEYS } from './config-schema.mjs';

const C = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'BUS_ALLOWLIST_GUARD',
  'AWS_PARTITION', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION'];
const ACC = ['1234', '5678', '9012'].join('');
const GOOGLE_ID = `${ACC}-${['a1b2c3d4', 'e5f6a7b8', 'c9d0e1f2', 'a3b4c5d6'].join('')}.apps.googleusercontent.com`;
const PH = '{CENTRAL_ACCOUNT_ID}';

const build = ({ values = {}, off = [] } = {}) => {
  const used = new Set([...Object.keys(values), ...off]);
  return JSON.stringify({ version: 1, env: 'dev', values, pending: C.filter((k) => !used.has(k)), off }, null, 2) + '\n';
};
const check = (o) => checkConfigText('dev.json', build(o));
const codes = (r, loc) => r.problems.filter((p) => loc === undefined || p.loc === loc).map((p) => p.code);

test('the human-input keys are exactly the five the 12/17 decision and the D4 decision name', () => {
  assert.deepEqual([...HUMAN_INPUT_KEYS].sort(), ['CONSOLE_ORIGIN', 'DLQ_OPS_ROLE_ARN', 'SES_FROM_ADDRESS', 'SES_IDENTITY_ARN', 'SSO_ALLOWED_DOMAINS']);
});

test('all human-input keys pending is valid (the committed state)', () => {
  assert.deepEqual(check().problems, []);
});

for (const [k, v] of [
  ['CONSOLE_ORIGIN', 'https://console.example.com'],
  ['SSO_ALLOWED_DOMAINS', 'example.com'],
  ['SES_IDENTITY_ARN', `arn:aws:ses:ap-northeast-2:${PH}:identity/example.com`],
  ['SES_FROM_ADDRESS', 'noreply@example.com'],
  ['DLQ_OPS_ROLE_ARN', `arn:aws:iam::${PH}:role/ops`],
]) {
  test(`${k} in values is refused with human-input-key at its position`, () => {
    const r = check({ values: { [k]: v } });
    assert.ok(codes(r, `values.${k}`).includes('human-input-key'), JSON.stringify(r.problems));
  });
}

test('optional human-input keys may be off; required ones may not', () => {
  assert.deepEqual(check({ off: ['SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'DLQ_OPS_ROLE_ARN'] }).problems, []);
  for (const k of ['CONSOLE_ORIGIN', 'SSO_ALLOWED_DOMAINS']) assert.ok(codes(check({ off: [k] })).includes('required-off'), k);
});

test('keys that are not human-input still accept values (CENTRAL_BUS_NAME, ALARM_TOPIC_ARN, GOOGLE_CLIENT_ID)', () => {
  const r = check({ values: { CENTRAL_BUS_NAME: 'bus-1', ALARM_TOPIC_ARN: `arn:aws:sns:ap-northeast-2:${PH}:alarms-2`, GOOGLE_CLIENT_ID: GOOGLE_ID } });
  assert.deepEqual(r.problems, []);
});

// The 1st part tests use `ok` that tolerates human-input-key, so the negative format cases of these keys are kept here.
test('format rules of the human-input keys still reject bad values (bad-format next to human-input-key)', () => {
  for (const [k, v] of [
    ['SSO_ALLOWED_DOMAINS', '*.example.com'], ['SSO_ALLOWED_DOMAINS', 'a.example.com, b.example.com'], ['SSO_ALLOWED_DOMAINS', 'Example.COM'],
    ['CONSOLE_ORIGIN', 'http://console.example.com'], ['CONSOLE_ORIGIN', 'https://console.example.com/'],
    ['SES_FROM_ADDRESS', 'someone@example.com'], ['SES_IDENTITY_ARN', `arn:aws:ses:ap-northeast-2:${PH}:identity/someone@example.com`],
    ['DLQ_OPS_ROLE_ARN', `arn:aws:sqs:ap-northeast-2:${PH}:role/x`], ['DLQ_OPS_ROLE_ARN', `arn:aws:iam::${ACC}:role/x`],
  ]) {
    const c = codes(check({ values: { [k]: v } }), `values.${k}`);
    assert.ok(c.includes('bad-format') || c.includes('account-id'), `${k}: ${c.join()}`);
    assert.ok(c.includes('human-input-key'), k);
  }
});

// ---- digit rules --------------------------------------------------------------------------------------------------------
const digitProblems = (value) => codes(check({ values: { CENTRAL_BUS_NAME: value } }), 'values.CENTRAL_BUS_NAME');

test('recommendation 1: an account id split by , + = or any other non-alphanumeric character is still an account id', () => {
  const [a, b, c] = ['1234', '5678', '9012'];
  for (const sep of [',', '+', '=', '-', '_', '.', ' ', ':', '/', '@', '#']) {
    assert.ok(digitProblems(`${a}${sep}${b}${sep}${c}`).includes('account-id'), `separator ${JSON.stringify(sep)}`);
  }
  assert.ok(codes(check({ values: { ALARM_TOPIC_ARN: `arn:aws:sns:ap-northeast-2:${PH}:t-${a},${b},${c}` } }), 'values.ALARM_TOPIC_ARN').includes('account-id'));
  // an IAM role path, the example from the review
  assert.ok(digitProblems(`role/${a},${b},${c}`).includes('account-id'));
});

test('recommendation 2: 13 or more digits in a row are refused (long-digits); 12 stays account-id; 11 passes', () => {
  assert.ok(digitProblems('1234567890123456').includes('long-digits'));
  assert.ok(digitProblems('1234567890123').includes('long-digits'));
  assert.ok(digitProblems('bus-1234567890123456-x').includes('long-digits'));
  assert.ok(digitProblems('123456789012').includes('account-id'));
  assert.deepEqual(digitProblems('12345678901'), []);
  assert.deepEqual(digitProblems('bus-123456'), []);
});

test('recommendation 2: split 13+ digit numbers are refused as well', () => {
  assert.ok(digitProblems('1234,5678,9012,3456').includes('long-digits'));
});

test('recommendation 3: GOOGLE_CLIENT_ID exemption holds only for the exact format; a 16 digit number or a split account id around it is not exempt', () => {
  const ok = check({ values: { GOOGLE_CLIENT_ID: GOOGLE_ID } });
  assert.deepEqual(ok.problems, []);
  const long16 = `${ACC}3456-${GOOGLE_ID.split('-')[1]}`;
  assert.ok(codes(check({ values: { GOOGLE_CLIENT_ID: long16 } }), 'values.GOOGLE_CLIENT_ID').includes('long-digits'));
  const glued = `${GOOGLE_ID},${ACC}`;
  const c = codes(check({ values: { GOOGLE_CLIENT_ID: glued } }), 'values.GOOGLE_CLIENT_ID');
  assert.ok(c.includes('bad-format') && c.includes('account-id'), c.join());
  const eleven = GOOGLE_ID.replace(/^[0-9]{12}/, ACC.slice(0, 11));
  assert.ok(codes(check({ values: { GOOGLE_CLIENT_ID: eleven } }), 'values.GOOGLE_CLIENT_ID').includes('bad-format'));
});

test('digit rules do not flag ordinary values (no false positive on regions, short numbers or placeholders)', () => {
  const r = check({ values: { CENTRAL_BUS_NAME: 'alarmops-central-2', ALARM_TOPIC_ARN: `arn:aws:sns:ap-northeast-2:${PH}:alarmops-alerts-01`, TRUSTED_PROXY: '1', DATABASE_POOLER: 'direct' } });
  assert.deepEqual(r.problems, []);
});
