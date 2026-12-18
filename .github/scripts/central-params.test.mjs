// node --test .github/scripts/central-params.test.mjs
// Tests for .github/scripts/central-params.mjs (deploy-central resolves the ten central stack parameters from config/<env>.json,
// the GitHub `central` environment variables and CENTRAL_DEPLOY_ROLE_ARN; D-69, issue #391).
// Written from the acceptance criteria, before the implementation. Expected answers come from the criteria and from
// infra/aws/central.yaml (template defaults), never from the resolver's own output.
//
// Interface these tests fix (the implementation must offer it):
//   node .github/scripts/central-params.mjs --config <config file> --out <output file>
//   env: CENTRAL_DEPLOY_ROLE_ARN (account for {CENTRAL_ACCOUNT_ID}) and VAR_<KEY> for the ten central keys
//        (VAR_VERCEL_OIDC_PROVIDER_ARN, VAR_VERCEL_TEAM_SLUG, VAR_VERCEL_PROJECT_NAME, VAR_SES_IDENTITY_ARN, VAR_SES_FROM_ADDRESS,
//         VAR_SSO_ALLOWED_DOMAINS, VAR_ALARM_TOPIC_ARN, VAR_CENTRAL_BUS_NAME, VAR_DLQ_OPS_ROLE_ARN, VAR_REMEDIATION_EXECUTION)
//   output file: lines of `ParameterName=value` (an empty value is written as ParameterName=""), read by `sam deploy --parameter-overrides`.
//   exit 0 on success; exit 1 with `::error::central-params <KEY> <reason>` and NO output file on any problem.
//   `::warning::central-params <KEY> config-overrides-variable` when the config file and a non-empty VAR_ both have the key.
//   Reasons fixed here: unsafe-char, bad-format, config-var-only-key, deploy-role-arn-format. A value is never printed.
// Only the line format of the output file and the reasons are asserted; the file is read the way samcli reads it
// (CfnParameterOverridesType, samcli/commands/_utils/custom_options/... : findall of `Key=value` pairs separated by spaces, wrapping
// quotes removed, a later pair of the same key wins). Duplicate pairs and extra pairs are therefore visible to the tests.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(ROOT, '.github/scripts/central-params.mjs');

// ---- criteria ------------------------------------------------------------------------------------------------------
const C = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'BUS_ALLOWLIST_GUARD',
  'AWS_PARTITION', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION'];
// key -> CloudFormation parameter name (infra/aws/central.yaml)
const PARAM = {
  VERCEL_OIDC_PROVIDER_ARN: 'VercelOidcProviderArn',
  VERCEL_TEAM_SLUG: 'VercelTeamSlug',
  VERCEL_PROJECT_NAME: 'VercelProjectName',
  SES_IDENTITY_ARN: 'SesIdentityArn',
  SES_FROM_ADDRESS: 'SesFromAddress',
  SSO_ALLOWED_DOMAINS: 'SsoAllowedDomains',
  ALARM_TOPIC_ARN: 'AlarmTopicArn',
  CENTRAL_BUS_NAME: 'CentralBusName',
  DLQ_OPS_ROLE_ARN: 'DlqOpsRoleArn',
  REMEDIATION_EXECUTION: 'RemediationExecution',
};
const KEYS = Object.keys(PARAM);
const SECRET_KEYS = ['SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS'];
assert.equal(KEYS.length, 10);
const VERCEL = ['VERCEL_OIDC_PROVIDER_ARN', 'VERCEL_TEAM_SLUG', 'VERCEL_PROJECT_NAME'];
const OPTIONAL = KEYS.filter((k) => !VERCEL.includes(k));
// Template defaults (infra/aws/central.yaml Parameters): CentralBusName=alarmops-central, RemediationExecution=false, the rest "".
const DEFAULTS = Object.fromEntries(OPTIONAL.map((k) => [k, ''])) ;
DEFAULTS.CENTRAL_BUS_NAME = 'alarmops-central';
DEFAULTS.REMEDIATION_EXECUTION = 'false';

const ACCOUNT = '123456789012';
const ROLE = `arn:aws:iam::${ACCOUNT}:role/AlarmOpsCentral-Deploy`;
const PH = '{CENTRAL_ACCOUNT_ID}';
const VERCEL_VALUES = {
  VERCEL_OIDC_PROVIDER_ARN: `arn:aws:iam::${ACCOUNT}:oidc-provider/oidc.vercel.com`,
  VERCEL_TEAM_SLUG: 'acme-team',
  VERCEL_PROJECT_NAME: 'alarmops-console',
};
const CFG = { // config `values` entries and what the resolver must write for them
  ALARM_TOPIC_ARN: [`arn:aws:sns:ap-northeast-2:${PH}:alarmops-alerts`, `arn:aws:sns:ap-northeast-2:${ACCOUNT}:alarmops-alerts`],
  CENTRAL_BUS_NAME: ['cfg-bus', 'cfg-bus'],
  DLQ_OPS_ROLE_ARN: [`arn:aws:iam::${PH}:role/alarmops-dlq-ops`, `arn:aws:iam::${ACCOUNT}:role/alarmops-dlq-ops`],
  REMEDIATION_EXECUTION: ['true', 'true'],
};
const SSO_VAR = 'example.com,example.org';
// #424: SES keys come from secrets too, never from the file
const SES_SECRETS = { SES_IDENTITY_ARN: `arn:aws:ses:ap-northeast-2:${ACCOUNT}:identity/example.com`, SES_FROM_ADDRESS: 'noreply@example.com' };

// ---- samcli CfnParameterOverridesType, pattern 2 (`Key=value`), written out from its rules -----------------------------
const PAIR = /(?:([A-Za-z0-9"]+)=("(?:\\.|[^"\\]+)*"|(?:\\.|[^ "\\]+)+))/g;
const unwrap = (s) => (s.length >= 2 && s[0] === s.at(-1) && (s[0] === '"' || s[0] === "'") ? s.slice(1, -1) : s);
function interpret(text) {
  const final = new Map();
  const seen = new Map();
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    for (const m of (' ' + line.trim()).matchAll(PAIR)) {
      const k = unwrap(m[1]);
      seen.set(k, (seen.get(k) ?? 0) + 1);
      final.set(k, unwrap(m[2])); // later value wins
    }
  }
  return { final, seen };
}

// ---- helpers -------------------------------------------------------------------------------------------------------
const tmp = [];
const mk = () => { const d = mkdtempSync(join(tmpdir(), 'cparams-')); tmp.push(d); return d; };
test.after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

/** Canonical config in which every (c) key sits in exactly one place; `values` and `off` given, the rest pending. */
function config({ values = {}, off = [] } = {}) {
  const used = new Set([...Object.keys(values), ...off]);
  return { version: 1, env: 'dev', values, pending: C.filter((k) => !used.has(k)), off };
}

function resolve({ cfg = config(), vars = {}, role = ROLE, raw } = {}) {
  const dir = mk();
  const configPath = join(dir, 'dev.json');
  const outPath = join(dir, 'central-params.txt');
  writeFileSync(configPath, raw ?? JSON.stringify(cfg, null, 2) + '\n');
  const env = { PATH: process.env.PATH, CENTRAL_DEPLOY_ROLE_ARN: role };
  // #424: the three company-domain keys come from environment secrets (SECRET_<KEY>), the other seven from variables (VAR_<KEY>).
  for (const k of KEYS) env[`${SECRET_KEYS.includes(k) ? 'SECRET' : 'VAR'}_${k}`] = vars[k] ?? (VERCEL.includes(k) ? VERCEL_VALUES[k] : '');
  const r = spawnSync(process.execPath, [SCRIPT, '--config', configPath, '--out', outPath], { cwd: ROOT, encoding: 'utf8', env });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  const written = existsSync(outPath) ? readFileSync(outPath, 'utf8') : null;
  return { status: r.status, out, written, parsed: written === null ? null : interpret(written) };
}

function expectOk(r) {
  assert.equal(r.status, 0, r.out);
  assert.notEqual(r.written, null, 'output file missing');
  for (const p of Object.values(PARAM)) assert.equal(r.parsed.seen.get(p), 1, `${p} must appear exactly once\n${r.written}`);
  assert.equal(r.parsed.seen.size, 10, `exactly ten parameters\n${r.written}`);
  return r.parsed.final;
}
function expectFail(r, key, reason, leaks = []) {
  assert.equal(r.status, 1, r.out);
  assert.equal(r.written, null, 'no output file may exist after a failure');
  assert.ok(r.out.split('\n').includes(`::error::central-params ${key} ${reason}`), `expected "::error::central-params ${key} ${reason}"\n${r.out}`);
  for (const s of leaks) assert.ok(!r.out.includes(s), `value text "${s}" must not be printed\n${r.out}`);
}

// ---- tests ---------------------------------------------------------------------------------------------------------
test('every central parameter appears exactly once with the expected value (config values, placeholders replaced, SSO from the variable)', () => {
  const values = Object.fromEntries(Object.entries(CFG).map(([k, [v]]) => [k, v]));
  const got = expectOk(resolve({ cfg: config({ values }), vars: { SSO_ALLOWED_DOMAINS: SSO_VAR, ...SES_SECRETS } }));
  const want = { ...VERCEL_VALUES, SSO_ALLOWED_DOMAINS: SSO_VAR, ...SES_SECRETS, ...Object.fromEntries(Object.entries(CFG).map(([k, [, v]]) => [k, v])) };
  for (const k of KEYS) assert.equal(got.get(PARAM[k]), want[k], PARAM[k]);
});

test('pending optional keys with empty VAR_ give the template defaults; an empty value is written as ""', () => {
  const r = resolve();
  const got = expectOk(r);
  for (const k of OPTIONAL) assert.equal(got.get(PARAM[k]), DEFAULTS[k], PARAM[k]);
  for (const k of VERCEL) assert.equal(got.get(PARAM[k]), VERCEL_VALUES[k], PARAM[k]);
  assert.match(r.written, /(^|\s)SsoAllowedDomains=""(\s|$)/, 'empty value must be written as ""');
  assert.match(r.written, /(^|\s)AlarmTopicArn=""(\s|$)/);
  assert.equal(got.get('CentralBusName'), 'alarmops-central');
  assert.equal(got.get('RemediationExecution'), 'false');
});

test('an off key becomes the closed value: REMEDIATION_EXECUTION=false (also when the variable says true), the others ""', () => {
  for (const variable of ['', 'true']) {
    const got = expectOk(resolve({ cfg: config({ off: ['REMEDIATION_EXECUTION'] }), vars: { REMEDIATION_EXECUTION: variable } }));
    assert.equal(got.get('RemediationExecution'), 'false', `variable=${JSON.stringify(variable)}`);
  }
  const got = expectOk(resolve({ cfg: config({ off: ['ALARM_TOPIC_ARN', 'DLQ_OPS_ROLE_ARN'] }), vars: { ALARM_TOPIC_ARN: `arn:aws:sns:ap-northeast-2:${ACCOUNT}:x` } }));
  assert.equal(got.get('AlarmTopicArn'), '');
  assert.equal(got.get('DlqOpsRoleArn'), '');
});

test('config value and a non-empty VAR_ for the same key: the config value is used and a warning without values is printed', () => {
  const r = resolve({
    cfg: config({ values: { CENTRAL_BUS_NAME: 'cfg-bus', REMEDIATION_EXECUTION: 'true' } }),
    vars: { CENTRAL_BUS_NAME: 'var-bus', REMEDIATION_EXECUTION: 'false' },
  });
  const got = expectOk(r);
  assert.equal(got.get('CentralBusName'), 'cfg-bus');
  assert.equal(got.get('RemediationExecution'), 'true');
  const lines = r.out.split('\n');
  assert.ok(lines.includes('::warning::central-params CENTRAL_BUS_NAME config-overrides-variable'), r.out);
  assert.ok(lines.includes('::warning::central-params REMEDIATION_EXECUTION config-overrides-variable'), r.out);
  for (const s of ['cfg-bus', 'var-bus']) assert.ok(!r.out.includes(s), `${s} printed\n${r.out}`);
});

test('no warning when the variable is empty; a pending key takes the VAR_ value', () => {
  const r = resolve({
    cfg: config({ values: { CENTRAL_BUS_NAME: 'cfg-bus' } }),
    vars: { ALARM_TOPIC_ARN: `arn:aws:sns:ap-northeast-2:${ACCOUNT}:from-var`, DLQ_OPS_ROLE_ARN: `arn:aws:iam::${ACCOUNT}:role/from-var` },
  });
  const got = expectOk(r);
  assert.equal(got.get('AlarmTopicArn'), `arn:aws:sns:ap-northeast-2:${ACCOUNT}:from-var`);
  assert.equal(got.get('DlqOpsRoleArn'), `arn:aws:iam::${ACCOUNT}:role/from-var`);
  assert.equal(got.get('CentralBusName'), 'cfg-bus');
  assert.ok(!r.out.includes('::warning::'), r.out);
});

test('SSO_ALLOWED_DOMAINS in config values is refused (config-var-only-key); pending takes VAR_SSO_ALLOWED_DOMAINS', () => {
  const r = resolve({ cfg: config({ values: { SSO_ALLOWED_DOMAINS: 'example.com' } }), vars: { SSO_ALLOWED_DOMAINS: SSO_VAR } });
  expectFail(r, 'SSO_ALLOWED_DOMAINS', 'config-var-only-key', ['example.com']);
  const ok = expectOk(resolve({ vars: { SSO_ALLOWED_DOMAINS: SSO_VAR } }));
  assert.equal(ok.get('SsoAllowedDomains'), SSO_VAR);
});

// values that could add a parameter or break the quoting of the output line (samcli findall reads them as extra pairs)
const UNSAFE = [
  ['space and a second pair', 'm1k.com VercelTeamSlug=x', ['m1k']],
  ['double quotes', '"m2k"', ['m2k']],
  ['backslash', 'm3k\\ m4k', ['m3k', 'm4k']],
  ['equals sign', 'm5k=m6k', ['m5k', 'm6k']],
  ['newline', 'zq7\nzq8', ['zq7', 'zq8']],
  ['tab', 'zq9\tzr1', ['zq9', 'zr1']],
];
for (const [label, value, leaks] of UNSAFE) {
  test(`unsafe-char: ${label} in a config file value`, () => {
    expectFail(resolve({ cfg: config({ values: { CENTRAL_BUS_NAME: value } }) }), 'CENTRAL_BUS_NAME', 'unsafe-char', leaks);
    expectFail(resolve({ cfg: config({ values: { ALARM_TOPIC_ARN: value } }) }), 'ALARM_TOPIC_ARN', 'unsafe-char', leaks);
  });
  test(`unsafe-char: ${label} in a VAR_ value`, () => {
    expectFail(resolve({ vars: { CENTRAL_BUS_NAME: value } }), 'CENTRAL_BUS_NAME', 'unsafe-char', leaks);
    expectFail(resolve({ vars: { SSO_ALLOWED_DOMAINS: value } }), 'SSO_ALLOWED_DOMAINS', 'unsafe-char', leaks);
    expectFail(resolve({ vars: { VERCEL_TEAM_SLUG: value } }), 'VERCEL_TEAM_SLUG', 'unsafe-char', leaks);
  });
}

test('bad-format: keys without a template AllowedPattern and the three Vercel keys are checked too', () => {
  expectFail(resolve({ cfg: config({ values: { ALARM_TOPIC_ARN: 'not-an-arn-q1' } }) }), 'ALARM_TOPIC_ARN', 'bad-format', ['q1']);
  expectFail(resolve({ vars: { ALARM_TOPIC_ARN: 'not-an-arn-q2' } }), 'ALARM_TOPIC_ARN', 'bad-format', ['q2']);
  expectFail(resolve({ vars: { VERCEL_OIDC_PROVIDER_ARN: 'not-an-arn-q3' } }), 'VERCEL_OIDC_PROVIDER_ARN', 'bad-format', ['q3']);
  expectFail(resolve({ vars: { VERCEL_TEAM_SLUG: 'Bad_Slug_q4' } }), 'VERCEL_TEAM_SLUG', 'bad-format', ['q4']);
  expectFail(resolve({ vars: { VERCEL_PROJECT_NAME: 'bad/name/q5' } }), 'VERCEL_PROJECT_NAME', 'bad-format', ['q5']);
  expectFail(resolve({ vars: { SSO_ALLOWED_DOMAINS: 'a@example.com' } }), 'SSO_ALLOWED_DOMAINS', 'bad-format', ['a@example']);
  expectFail(resolve({ vars: { REMEDIATION_EXECUTION: 'yes-q6' } }), 'REMEDIATION_EXECUTION', 'bad-format', ['q6']);
});

test('{CENTRAL_ACCOUNT_ID} is replaced by the account of CENTRAL_DEPLOY_ROLE_ARN', () => {
  const values = { DLQ_OPS_ROLE_ARN: CFG.DLQ_OPS_ROLE_ARN[0] };
  const other = 'arn:aws:iam::210987654321:role/Other-Deploy';
  const got = expectOk(resolve({ cfg: config({ values }), role: other }));
  assert.equal(got.get('DlqOpsRoleArn'), 'arn:aws:iam::210987654321:role/alarmops-dlq-ops');
  const again = expectOk(resolve({ cfg: config({ values }) }));
  assert.equal(again.get('DlqOpsRoleArn'), `arn:aws:iam::${ACCOUNT}:role/alarmops-dlq-ops`);
});

test('a wrong CENTRAL_DEPLOY_ROLE_ARN fails with deploy-role-arn-format and prints no value', () => {
  const values = { DLQ_OPS_ROLE_ARN: CFG.DLQ_OPS_ROLE_ARN[0] };
  const bad = ['', 'garbage-r1', 'arn:aws:iam::12345:role/x-r2', `arn:aws:iam::${ACCOUNT}:user/x-r3`, `arn:aws:sts::${ACCOUNT}:assumed-role/x-r4`];
  for (const role of bad) {
    expectFail(resolve({ cfg: config({ values }), role }), 'CENTRAL_DEPLOY_ROLE_ARN', 'deploy-role-arn-format', ['r1', 'r2', 'r3', 'r4', '12345']);
  }
});

// #424 security: the repository is public, so none of the three company-domain keys may sit in config/*.json `values`.
test('SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN and SES_FROM_ADDRESS in config values are refused (config-var-only-key), value not printed', () => {
  const vals = { SSO_ALLOWED_DOMAINS: 'example.com', SES_IDENTITY_ARN: `arn:aws:ses:ap-northeast-2:${PH}:identity/example.com`, SES_FROM_ADDRESS: 'noreply@example.com' };
  for (const [k, v] of Object.entries(vals)) {
    const r = resolve({ cfg: config({ values: { [k]: v } }) });
    expectFail(r, k, 'config-var-only-key', ['example.com']);
  }
});
