// node --test .github/scripts/central-params-variables.test.mjs
// Regression tests for central-params.mjs (#391 review): a GitHub `central` variable is checked against the template's own
// AllowedPattern (infra/aws/central.yaml), not the stricter config-file format; plus the schema-invalid / config-unreadable
// paths and the GITHUB_OUTPUT `account=` line that the plan job compares with the credentials' account.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(ROOT, '.github/scripts/central-params.mjs');
const ACCOUNT = '123456789012';
const OTHER = '234567890123';
const ROLE = `arn:aws:iam::${ACCOUNT}:role/AlarmOpsCentral-Deploy`;
const C = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'BUS_ALLOWLIST_GUARD',
  'AWS_PARTITION', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION'];
const SECRET_KEYS = ['VERCEL_OIDC_PROVIDER_ARN', 'VERCEL_TEAM_SLUG', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'SSO_ALLOWED_DOMAINS']; // #422: GitHub secrets
const VERCEL = {
  VERCEL_OIDC_PROVIDER_ARN: `arn:aws:iam::${ACCOUNT}:oidc-provider/oidc.vercel.com`,
  VERCEL_TEAM_SLUG: 'acme-team',
  VERCEL_PROJECT_NAME: 'alarmops-console',
};
// the canonical file layout check-config expects (two-space JSON, trailing newline)
const canon = ({ values, pending, off = [] }) => JSON.stringify({ version: 1, env: 'dev', values, pending, off }, null, 2) + '\n';
const tmp = [];
test.after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

function run({ cfgText, vars = {}, varset = {}, role = ROLE, githubOutput = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cpv-'));
  tmp.push(dir);
  const cfg = join(dir, 'dev.json');
  const out = join(dir, 'central-params.txt');
  const gh = join(dir, 'github-output.txt');
  if (cfgText !== null) writeFileSync(cfg, cfgText ?? canon({ values: {}, pending: C }));
  const env = { PATH: process.env.PATH, CENTRAL_DEPLOY_ROLE_ARN: role };
  for (const [k, v] of Object.entries({ ...VERCEL, ...vars })) env[`${SECRET_KEYS.includes(k) ? 'SECRET' : 'VAR'}_${k}`] = v;
  for (const [k, v] of Object.entries(varset)) env[`VARSET_${k}`] = v;
  if (githubOutput) { writeFileSync(gh, ''); env.GITHUB_OUTPUT = gh; }
  const r = spawnSync(process.execPath, [SCRIPT, '--config', cfg, '--out', out], { cwd: ROOT, encoding: 'utf8', env });
  return {
    status: r.status,
    out: (r.stdout ?? '') + (r.stderr ?? ''),
    written: existsSync(out) ? readFileSync(out, 'utf8') : null,
    gh: githubOutput ? readFileSync(gh, 'utf8') : null,
  };
}
const line = (r, name) => (r.written ?? '').split('\n').find((l) => l.startsWith(`${name}=`));

// What docs/GO-LIVE.md 1-2 / 4-2 and the template allow in a variable, and the stricter file format would refuse.
const ACCEPTED = [
  ['SES_IDENTITY_ARN', `arn:aws:ses:ap-northeast-2:${ACCOUNT}:identity/someone@gmail.com`, 'SesIdentityArn'],
  ['SES_IDENTITY_ARN', `arn:aws:ses:ap-northeast-2:${OTHER}:identity/Mail.Example.com`, 'SesIdentityArn'],
  ['SES_FROM_ADDRESS', 'someone@gmail.com', 'SesFromAddress'],
  ['SES_FROM_ADDRESS', 'alarm@corp.example.com', 'SesFromAddress'],
  ['ALARM_TOPIC_ARN', `arn:aws:sns:ap-northeast-2:${OTHER}:other-account-topic`, 'AlarmTopicArn'],
  ['SSO_ALLOWED_DOMAINS', 'Corp.Example.com,Example.ORG', 'SsoAllowedDomains'],
  ['DLQ_OPS_ROLE_ARN', `arn:aws:iam::${OTHER}:role/path/ops@team`, 'DlqOpsRoleArn'],
];
for (const [key, value, name] of ACCEPTED) {
  test(`variable ${key}=${value.length}-char value the template allows is accepted and written unchanged`, () => {
    const r = run({ vars: { [key]: value } });
    assert.equal(r.status, 0, r.out);
    assert.equal(line(r, name), `${name}=${value}`);
    assert.ok(!r.out.includes(value), 'value printed');
    assert.ok(r.out.includes(`${name} source=${SECRET_KEYS.includes(key) ? 'secret' : 'variable'}`), r.out);
  });
}

test('variable values the template refuses still fail with bad-format', () => {
  const bad = [
    ['SES_IDENTITY_ARN', 'arn:aws:ses:ap-northeast-2:12345:identity/x.com'],
    ['SES_FROM_ADDRESS', 'no-at-sign.example.com'],
    ['ALARM_TOPIC_ARN', 'arn:aws:s3:::bucket'],
    ['SSO_ALLOWED_DOMAINS', '*.example.com'],
    ['DLQ_OPS_ROLE_ARN', `arn:aws:iam::${ACCOUNT}:user/x`],
  ];
  for (const [key, value] of bad) {
    const r = run({ vars: { [key]: value } });
    assert.equal(r.status, 1, key);
    assert.equal(r.written, null);
    assert.ok(r.out.split('\n').includes(`::error::central-params ${key} bad-format`), r.out);
  }
});

test('a file value keeps the strict format (a Gmail address in the config file is refused)', () => {
  const cfgText = canon({ values: { SES_FROM_ADDRESS: 'someone@gmail.com' }, pending: C.filter((k) => k !== 'SES_FROM_ADDRESS') });
  const r = run({ cfgText });
  assert.equal(r.status, 1, r.out);
  assert.equal(r.written, null);
});

test('GITHUB_OUTPUT gets account=<12 digits of CENTRAL_DEPLOY_ROLE_ARN> on success and nothing on failure', () => {
  const ok = run({ githubOutput: true });
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.gh, `account=${ACCOUNT}\n`);
  const other = run({ githubOutput: true, role: `arn:aws:iam::${OTHER}:role/x` });
  assert.equal(other.gh, `account=${OTHER}\n`);
  const bad = run({ githubOutput: true, vars: { CENTRAL_BUS_NAME: 'a b' } });
  assert.equal(bad.status, 1);
  assert.equal(bad.gh, '');
});

test('config-unreadable: a missing config file fails and writes no output', () => {
  const r = run({ cfgText: null, githubOutput: true });
  assert.equal(r.status, 1, r.out);
  assert.equal(r.written, null);
  assert.equal(r.gh, '');
  assert.ok(r.out.split('\n').includes('::error::central-params config config-unreadable'), r.out);
});

test('schema-invalid: a config file that breaks the schema (key placed nowhere, not JSON) fails and prints positions only', () => {
  const missing = run({ cfgText: canon({ values: {}, pending: C.slice(1) }) });
  assert.equal(missing.status, 1, missing.out);
  assert.equal(missing.written, null);
  assert.ok(missing.out.split('\n').some((l) => /^::error::central-params \S+ schema-invalid$/.test(l)), missing.out);
  const junk = run({ cfgText: '{not json zq7' });
  assert.equal(junk.status, 1, junk.out);
  assert.equal(junk.written, null);
  assert.ok(junk.out.split('\n').some((l) => /^::error::central-params \S+ schema-invalid$/.test(l)), junk.out);
  assert.ok(!junk.out.includes('zq7'));
});

// #426 item 3: a leftover variable of a Vercel secret's name warns (names only) and the secret is still used.
for (const key of ['VERCEL_OIDC_PROVIDER_ARN', 'VERCEL_TEAM_SLUG']) {
  test(`${key}: VARSET=true with the secret present warns variable-still-set, exits 0 and uses the secret`, () => {
    const r = run({ varset: { [key]: 'true' } });
    assert.equal(r.status, 0, r.out);
    assert.ok(r.out.split('\n').includes(`::warning::central-params ${key} variable-still-set`), r.out);
    assert.equal(r.out.split('\n').filter((l) => l.includes('variable-still-set')).length, 1, r.out);
    assert.ok(line(r, key === 'VERCEL_TEAM_SLUG' ? 'VercelTeamSlug' : 'VercelOidcProviderArn')?.includes(VERCEL[key]), r.written);
    for (const frag of [VERCEL[key], ACCOUNT]) assert.ok(!r.out.includes(frag), `value fragment ${frag} printed\n${r.out}`);
    const quiet = run({ varset: { [key]: 'false' } });
    assert.ok(!quiet.out.includes('variable-still-set'), quiet.out);
  });
}
