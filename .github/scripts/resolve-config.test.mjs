// node --test .github/scripts/resolve-config.test.mjs
// Tests for .github/scripts/resolve-config.mjs (#391 PR-A, D-69): turns config/<env>.json + human-entered variables into the
// central stack parameters, compares them with the change set (plan) and checks the change set (apply).
// Written from the plan (plan391 v3), before the implementation. Output rule under test (B1): a value never reaches stdout,
// stderr or a summary, and nothing that looks like a hash is printed; the one success line is
//   resolve-config ok (central|compare|verify) names=N
// optionally preceded by `::warning::resolve-config <KEY> <code>` lines. Values go only to the 0600 file given with --out.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(ROOT, '.github/scripts/resolve-config.mjs');

const C = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'BUS_ALLOWLIST_GUARD',
  'AWS_PARTITION', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION'];
// order of the optional central parameters in the params file (also the order of CENTRAL_PARAMS in the script)
const PARAM_ORDER = ['SesIdentityArn', 'SesFromAddress', 'SsoAllowedDomains', 'AlarmTopicArn', 'CentralBusName', 'DlqOpsRoleArn', 'RemediationExecution'];
const DEFAULTS = { SesIdentityArn: '', SesFromAddress: '', SsoAllowedDomains: '', AlarmTopicArn: '', CentralBusName: 'alarmops-central', DlqOpsRoleArn: '', RemediationExecution: 'false' };

// fake values, assembled at run time
const ACC = ['1234', '5678', '9012'].join('');
const OTHER_ACC = ['9999', '8888', '7777'].join('');
const DEPLOY_ROLE = `arn:aws:iam::${ACC}:role/AlarmOpsDeployCentral`;
const PLACEHOLDER = '{CENTRAL_ACCOUNT_ID}';
const TOPIC_CFG = `arn:aws:sns:ap-northeast-2:${PLACEHOLDER}:alarmops-alerts`;
const TOPIC_REAL = `arn:aws:sns:ap-northeast-2:${ACC}:alarmops-alerts`;
const SES_REAL = `arn:aws:ses:ap-northeast-2:${ACC}:identity/example.com`;
const FROM = 'noreply@example.com';
const DLQ_REAL = `arn:aws:iam::${ACC}:role/alarmops-dlq-ops`;
const SENTINEL = 'zzsentinelzz';

const cfg = ({ values = {}, off = [] } = {}) => {
  const used = new Set([...Object.keys(values), ...off]);
  return { version: 1, env: 'dev', values, pending: C.filter((k) => !used.has(k)), off };
};
const text = (o) => JSON.stringify(o, null, 2) + '\n';

function run(args, { env = {}, files = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'resolve-config-'));
  const paths = {};
  for (const [name, content] of Object.entries(files)) { paths[name] = join(dir, name); writeFileSync(paths[name], content); }
  const full = args.map((a) => (a.startsWith('@') ? paths[a.slice(1)] ?? join(dir, a.slice(1)) : a));
  const r = spawnSync(process.execPath, [SCRIPT, ...full], {
    env: { PATH: process.env.PATH, ...env }, cwd: dir, encoding: 'utf8',
  });
  return { ...r, dir, lines: r.stdout.split('\n').filter(Boolean), file: (n) => join(dir, n) };
}

function central(config, env = {}, extra = {}) {
  return run(['central', '--config', '@dev.json', '--out', '@params.txt'], {
    env: { CENTRAL_DEPLOY_ROLE_ARN: DEPLOY_ROLE, ...env },
    files: { 'dev.json': typeof config === 'string' ? config : text(config) }, ...extra,
  });
}
const params = (r) => Object.fromEntries(readFileSync(r.file('params.txt'), 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const OK_LINE = /^resolve-config ok (central|compare|verify) names=[0-9]+$/;
const WARN_LINE = /^::warning::resolve-config [A-Z_]+ [a-z-]+$/;
const ERR_LINE = /^::error::resolve-config .+$/;

function assertOk(r, names) {
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, '');
  const last = r.lines.at(-1);
  assert.match(last, OK_LINE);
  for (const l of r.lines.slice(0, -1)) assert.match(l, WARN_LINE);
  if (names !== undefined) assert.ok(last.endsWith(`names=${names}`), last);
}
function assertFail(r, code, key) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.stderr, '');
  assert.ok(r.lines.every((l) => ERR_LINE.test(l)), r.stdout);
  assert.ok(r.lines.some((l) => (key === undefined || l.includes(` ${key} `) || l.includes(` ${key}`)) && l.includes(code)), `expected ${code} ${key ?? ''} in:\n${r.stdout}`);
}

// ---- defaults and the explicit list (required condition 4) ------------------------------------------------------------
test('all pending, no human variables: the file lists all seven optional parameters with the template defaults', () => {
  const r = central(cfg());
  assertOk(r, 7);
  assert.deepEqual(params(r), DEFAULTS);
  const names = readFileSync(r.file('params.txt'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('=')[0]);
  assert.deepEqual(names, PARAM_ORDER);
  assert.equal(statSync(r.file('params.txt')).mode & 0o777, 0o600);
});

test('required condition 4: removing ALARM_TOPIC_ARN and DLQ_OPS_ROLE_ARN from the sources leaves an explicit empty line', () => {
  const raw = readFileSync(r0(), 'utf8');
  assert.match(raw, /^AlarmTopicArn=$/m);
  assert.match(raw, /^DlqOpsRoleArn=$/m);
  function r0() { return central(cfg()).file('params.txt'); }
});

// ---- config sources ----------------------------------------------------------------------------------------------------
test('values: ALARM_TOPIC_ARN placeholder gets the account of CENTRAL_DEPLOY_ROLE_ARN; CENTRAL_BUS_NAME and REMEDIATION_EXECUTION come from the file', () => {
  const r = central(cfg({ values: { ALARM_TOPIC_ARN: TOPIC_CFG, CENTRAL_BUS_NAME: 'my-bus', REMEDIATION_EXECUTION: 'true' } }));
  assertOk(r, 7);
  assert.deepEqual(params(r), { ...DEFAULTS, AlarmTopicArn: TOPIC_REAL, CentralBusName: 'my-bus', RemediationExecution: 'true' });
});

test('off: the template default is written (REMEDIATION_EXECUTION=false, empty ARNs)', () => {
  const r = central(cfg({ off: ['REMEDIATION_EXECUTION', 'ALARM_TOPIC_ARN', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'DLQ_OPS_ROLE_ARN'] }));
  assertOk(r, 7);
  assert.deepEqual(params(r), DEFAULTS);
});

test('pending key that is not a human-input key reads the human variable (ALARM_TOPIC_ARN, CENTRAL_BUS_NAME)', () => {
  const r = central(cfg(), { ALARM_TOPIC_ARN: TOPIC_REAL, CENTRAL_BUS_NAME: 'bus-2' });
  assertOk(r);
  assert.equal(params(r).AlarmTopicArn, TOPIC_REAL);
  assert.equal(params(r).CentralBusName, 'bus-2');
});

// ---- human-input keys ----------------------------------------------------------------------------------------------------
test('human-input keys come from the human variables only', () => {
  const r = central(cfg(), { SSO_ALLOWED_DOMAINS: 'example.com,example.org', SES_IDENTITY_ARN: SES_REAL, SES_FROM_ADDRESS: FROM, DLQ_OPS_ROLE_ARN: DLQ_REAL });
  assertOk(r, 7);
  assert.deepEqual(params(r), { ...DEFAULTS, SsoAllowedDomains: 'example.com,example.org', SesIdentityArn: SES_REAL, SesFromAddress: FROM, DlqOpsRoleArn: DLQ_REAL });
});

test('a human-input key in values fails before any parameter is written (human-input-key)', () => {
  const c = cfg(); c.pending = c.pending.filter((k) => k !== 'SSO_ALLOWED_DOMAINS'); c.values.SSO_ALLOWED_DOMAINS = 'example.com';
  const r = central(c);
  assertFail(r, 'human-input-key');
  assert.equal(existsSync(r.file('params.txt')), false);
});

test('R2: human values are checked against the formats and the secret rules', () => {
  assertFail(central(cfg(), { SSO_ALLOWED_DOMAINS: 'example.com, example.org' }), 'bad-format', 'SSO_ALLOWED_DOMAINS');
  assertFail(central(cfg(), { SSO_ALLOWED_DOMAINS: '*.example.com' }), 'bad-format', 'SSO_ALLOWED_DOMAINS');
  assertFail(central(cfg(), { SES_IDENTITY_ARN: SES_REAL, SES_FROM_ADDRESS: 'someone.private@example.com' }), 'bad-format', 'SES_FROM_ADDRESS');
  assertFail(central(cfg(), { DLQ_OPS_ROLE_ARN: 'arn:aws:iam::123:role/x' }), 'bad-format', 'DLQ_OPS_ROLE_ARN');
  const token = ['gh', 'p_', 'abcdefghij', 'klmnopqrstuv'].join('');
  assertFail(central(cfg(), { CENTRAL_BUS_NAME: token }), 'github-token', 'CENTRAL_BUS_NAME');
  assertFail(central(cfg(), { SSO_ALLOWED_DOMAINS: 'portal.sso.example.com' }), 'sso-address', 'SSO_ALLOWED_DOMAINS');
});

test('R2: the account of every human ARN must be the account of CENTRAL_DEPLOY_ROLE_ARN', () => {
  const other = (s) => s.replace(ACC, OTHER_ACC);
  assertFail(central(cfg(), { DLQ_OPS_ROLE_ARN: other(DLQ_REAL) }), 'account-mismatch', 'DLQ_OPS_ROLE_ARN');
  assertFail(central(cfg(), { ALARM_TOPIC_ARN: other(TOPIC_REAL) }), 'account-mismatch', 'ALARM_TOPIC_ARN');
  assertFail(central(cfg(), { SES_IDENTITY_ARN: other(SES_REAL), SES_FROM_ADDRESS: FROM }), 'account-mismatch', 'SES_IDENTITY_ARN');
});

test('SES pair: both or neither; the from address domain must be the identity domain or below it', () => {
  assertFail(central(cfg(), { SES_IDENTITY_ARN: SES_REAL }), 'ses-pair');
  assertFail(central(cfg(), { SES_FROM_ADDRESS: FROM }), 'ses-pair');
  assertFail(central(cfg(), { SES_IDENTITY_ARN: SES_REAL, SES_FROM_ADDRESS: 'noreply@other.org' }), 'ses-domain-mismatch');
  assertOk(central(cfg(), { SES_IDENTITY_ARN: SES_REAL, SES_FROM_ADDRESS: 'alerts@mail.example.com' }));
});

test('CENTRAL_DEPLOY_ROLE_ARN is required and must be an IAM role ARN with a 12 digit account', () => {
  assertFail(central(cfg(), { CENTRAL_DEPLOY_ROLE_ARN: '' }), 'bad-format', 'CENTRAL_DEPLOY_ROLE_ARN');
  assertFail(central(cfg(), { CENTRAL_DEPLOY_ROLE_ARN: 'arn:aws:iam::12:role/x' }), 'bad-format', 'CENTRAL_DEPLOY_ROLE_ARN');
});

// ---- same name in the config file and in a human variable ----------------------------------------------------------------
test('values + same human variable: a warning (name and code only), the run still passes', () => {
  const r = central(cfg({ values: { CENTRAL_BUS_NAME: 'my-bus' } }), { CENTRAL_BUS_NAME: 'my-bus' });
  assertOk(r);
  assert.ok(r.lines.includes('::warning::resolve-config CENTRAL_BUS_NAME shadowed-by-human-var'), r.stdout);
  assert.equal(params(r).CentralBusName, 'my-bus');
});

test('values + different human variable: fail (human-var-differs), nothing written', () => {
  const r = central(cfg({ values: { CENTRAL_BUS_NAME: 'my-bus' } }), { CENTRAL_BUS_NAME: 'other-bus' });
  assertFail(r, 'human-var-differs', 'CENTRAL_BUS_NAME');
  assert.equal(existsSync(r.file('params.txt')), false);
  const t = central(cfg({ values: { ALARM_TOPIC_ARN: TOPIC_CFG } }), { ALARM_TOPIC_ARN: TOPIC_REAL.replace('alarmops-alerts', 'x') });
  assertFail(t, 'human-var-differs', 'ALARM_TOPIC_ARN');
  const same = central(cfg({ values: { ALARM_TOPIC_ARN: TOPIC_CFG } }), { ALARM_TOPIC_ARN: TOPIC_REAL });
  assertOk(same);
});

test('R3: an off key with a non-empty human variable always fails, even with the same value; an empty variable is fine', () => {
  assertFail(central(cfg({ off: ['ALARM_TOPIC_ARN'] }), { ALARM_TOPIC_ARN: TOPIC_REAL }), 'human-var-on-off-key', 'ALARM_TOPIC_ARN');
  assertFail(central(cfg({ off: ['SES_IDENTITY_ARN', 'SES_FROM_ADDRESS'] }), { SES_IDENTITY_ARN: SES_REAL }), 'human-var-on-off-key', 'SES_IDENTITY_ARN');
  assertFail(central(cfg({ off: ['REMEDIATION_EXECUTION'] }), { REMEDIATION_EXECUTION: 'false' }), 'human-var-on-off-key', 'REMEDIATION_EXECUTION');
  assertOk(central(cfg({ off: ['ALARM_TOPIC_ARN'] }), { ALARM_TOPIC_ARN: '' }));
  assertOk(central(cfg({ off: ['ALARM_TOPIC_ARN'] }), { ALARM_TOPIC_ARN: '   ' }));
});

test('a human variable with leading or trailing space fails (untrimmed-value); whitespace only counts as not set', () => {
  assertFail(central(cfg(), { CENTRAL_BUS_NAME: ' bus' }), 'untrimmed-value', 'CENTRAL_BUS_NAME');
  assertOk(central(cfg(), { CENTRAL_BUS_NAME: '  ' }));
});

// ---- REMEDIATION_EXECUTION: the one key that is closed, and only the config file opens it (D3) -------------------------
test('REMEDIATION_EXECUTION: a human variable "true" fails whatever the config says; it is never read as a value', () => {
  assertFail(central(cfg(), { REMEDIATION_EXECUTION: 'true' }), 'human-var-opens', 'REMEDIATION_EXECUTION');
  assertFail(central(cfg({ values: { REMEDIATION_EXECUTION: 'false' } }), { REMEDIATION_EXECUTION: 'true' }), 'human-var-opens', 'REMEDIATION_EXECUTION');
  assertFail(central(cfg({ off: ['REMEDIATION_EXECUTION'] }), { REMEDIATION_EXECUTION: 'true' }), 'REMEDIATION_EXECUTION');
  const closed = central(cfg(), { REMEDIATION_EXECUTION: '' });
  assertOk(closed);
  assert.equal(params(closed).RemediationExecution, 'false');
});

test('REMEDIATION_EXECUTION: pending resolves to false; true only from the config file', () => {
  assert.equal(params(central(cfg())).RemediationExecution, 'false');
  assert.equal(params(central(cfg({ values: { REMEDIATION_EXECUTION: 'true' } }))).RemediationExecution, 'true');
});

test('BUS_ALLOWLIST_GUARD is a feature flag, not a closing key: no central parameter and no wording of that kind in the script', () => {
  const src = readFileSync(SCRIPT, 'utf8');
  assert.ok(!/BUS_ALLOWLIST_GUARD[^\n]*(closed|closing|닫는)/i.test(src));
  assert.ok(!Object.keys(params(central(cfg()))).includes('BusAllowlistGuard'));
});

// ---- invalid config files ------------------------------------------------------------------------------------------------
test('a config file that fails check-config fails the resolver (no output file)', () => {
  const r = central('{ "version": 1 }\n');
  assert.equal(r.status, 1);
  assert.ok(r.lines.some((l) => ERR_LINE.test(l)));
  assert.equal(existsSync(r.file('params.txt')), false);
});

test('usage errors exit 2', () => {
  const r = run(['central']);
  assert.equal(r.status, 2);
  assert.equal(r.stderr, '');
  assert.equal(run(['nonsense']).status, 2);
});

// ---- B1: output rules ---------------------------------------------------------------------------------------------------
test('B1: success prints exactly one ok line (plus value-free warnings); no hash, no value, nothing on stderr', () => {
  const r = central(cfg({ values: { CENTRAL_BUS_NAME: 'bus-1' } }), { SSO_ALLOWED_DOMAINS: `${SENTINEL}.example.com`, CENTRAL_BUS_NAME: 'bus-1' });
  assertOk(r);
  const all = r.stdout + r.stderr;
  assert.ok(!all.includes(SENTINEL), 'value printed');
  assert.ok(!all.includes('bus-1'), 'value printed');
  assert.ok(!/[0-9a-f]{64}/i.test(all), 'hash-like text printed');
  assert.ok(!/digest/i.test(all));
});

test('B1: a failure prints names and codes only, never the value', () => {
  const r = central(cfg(), { SSO_ALLOWED_DOMAINS: `${SENTINEL} bad`, DLQ_OPS_ROLE_ARN: `arn:aws:iam::${OTHER_ACC}:role/${SENTINEL}` });
  assert.equal(r.status, 1);
  const all = r.stdout + r.stderr;
  assert.ok(!all.includes(SENTINEL));
  assert.ok(!all.includes(OTHER_ACC));
  assert.ok(!all.includes(ACC));
});

// ---- plan: compare the resolver output with the change set --------------------------------------------------------------
const csParams = (over = {}, drop = []) => JSON.stringify([
  ...Object.entries({ ...DEFAULTS, ...over }).map(([k, v]) => ({ ParameterKey: k, ParameterValue: v })),
  { ParameterKey: 'VercelTeamSlug', ParameterValue: 'team' },
  { ParameterKey: 'LogRetentionDays', ParameterValue: '30' },
].filter((p) => !drop.includes(p.ParameterKey)));
const expectedFile = (over = {}) => Object.entries({ ...DEFAULTS, ...over }).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';

test('compare: identical managed values pass; other parameters in the change set are ignored', () => {
  const r = run(['compare', '--expected', '@expected.txt', '--actual', '@actual.json'], { files: { 'expected.txt': expectedFile({ CentralBusName: 'b' }), 'actual.json': csParams({ CentralBusName: 'b' }) } });
  assertOk(r, 7);
});

test('compare: a differing or missing managed parameter fails with the name only', () => {
  const diff = run(['compare', '--expected', '@e', '--actual', '@a'], { files: { e: expectedFile({ SsoAllowedDomains: `${SENTINEL}.example.com` }), a: csParams({ SsoAllowedDomains: 'other.example.org' }) } });
  assertFail(diff, 'param-differs', 'SsoAllowedDomains');
  assert.ok(!(diff.stdout + diff.stderr).includes(SENTINEL));
  assert.ok(!(diff.stdout + diff.stderr).includes('other.example.org'));
  const miss = run(['compare', '--expected', '@e', '--actual', '@a'], { files: { e: expectedFile(), a: csParams({}, ['AlarmTopicArn']) } });
  assertFail(miss, 'param-missing', 'AlarmTopicArn');
});

// ---- apply: verify the change set the plan produced ---------------------------------------------------------------------
const TEMPLATE_NAMES = [...PARAM_ORDER, 'VercelTeamSlug', 'LogRetentionDays'].join('\n') + '\n';
function verify(config, actual, { names = TEMPLATE_NAMES, env = {} } = {}) {
  return run(['verify', '--config', '@dev.json', '--actual', '@actual.json', '--template-names', '@names.txt'], {
    env: { CENTRAL_DEPLOY_ROLE_ARN: DEPLOY_ROLE, ...env },
    files: { 'dev.json': text(config), 'actual.json': actual, 'names.txt': names },
  });
}

test('verify: a consistent change set passes; the name set is the template parameter list (processed template)', () => {
  assertOk(verify(cfg(), csParams()));
  assertOk(verify(cfg({ values: { CENTRAL_BUS_NAME: 'b', ALARM_TOPIC_ARN: TOPIC_CFG } }), csParams({ CentralBusName: 'b', AlarmTopicArn: TOPIC_REAL })));
});

test('verify (Ⓐ): the change set must carry every template parameter and no other name; unmanaged ones are checked by name only', () => {
  assertFail(verify(cfg(), csParams({}, ['LogRetentionDays'])), 'param-missing', 'LogRetentionDays');
  const extra = JSON.stringify([...JSON.parse(csParams()), { ParameterKey: 'Surprise', ParameterValue: 'x' }]);
  assertFail(verify(cfg(), extra), 'param-unexpected', 'Surprise');
  // an unmanaged parameter with any value passes
  const odd = JSON.stringify(JSON.parse(csParams()).map((p) => (p.ParameterKey === 'LogRetentionDays' ? { ...p, ParameterValue: '999' } : p)));
  assertOk(verify(cfg(), odd));
});

test('verify: a value that the config file decides must equal the file (values, off, REMEDIATION_EXECUTION)', () => {
  assertFail(verify(cfg({ values: { CENTRAL_BUS_NAME: 'b' } }), csParams({ CentralBusName: 'c' })), 'config-value-differs', 'CentralBusName');
  assertFail(verify(cfg({ off: ['ALARM_TOPIC_ARN'] }), csParams({ AlarmTopicArn: TOPIC_REAL })), 'config-value-differs', 'AlarmTopicArn');
  assertFail(verify(cfg(), csParams({ RemediationExecution: 'true' })), 'config-value-differs', 'RemediationExecution');
  assertFail(verify(cfg({ off: ['REMEDIATION_EXECUTION'] }), csParams({ RemediationExecution: 'true' })), 'config-value-differs', 'RemediationExecution');
  assertOk(verify(cfg({ values: { REMEDIATION_EXECUTION: 'true' } }), csParams({ RemediationExecution: 'true' })));
});

test('verify: human-entered values are only checked for format, secret rules and account', () => {
  assertOk(verify(cfg(), csParams({ SsoAllowedDomains: 'example.com', DlqOpsRoleArn: DLQ_REAL })));
  assertFail(verify(cfg(), csParams({ SsoAllowedDomains: '*.example.com' })), 'bad-format', 'SsoAllowedDomains');
  assertFail(verify(cfg(), csParams({ DlqOpsRoleArn: DLQ_REAL.replace(ACC, OTHER_ACC) })), 'account-mismatch', 'DlqOpsRoleArn');
  assertFail(verify(cfg(), csParams({ SesIdentityArn: SES_REAL })), 'ses-pair');
});

test('verify: failures name the parameter and the code, never the value', () => {
  const r = verify(cfg({ values: { CENTRAL_BUS_NAME: 'bus-a' } }), csParams({ CentralBusName: `bus-${SENTINEL}` }));
  assertFail(r, 'config-value-differs', 'CentralBusName');
  assert.ok(!(r.stdout + r.stderr).includes(SENTINEL));
  assert.ok(!(r.stdout + r.stderr).includes('bus-a'));
});
