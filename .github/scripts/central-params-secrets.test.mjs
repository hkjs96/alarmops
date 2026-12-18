// node --test .github/scripts/central-params-secrets.test.mjs
// #424: the company-domain keys SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN, SES_FROM_ADDRESS are GitHub environment SECRETS
// (a public repo's Actions log shows a step's `env:` header, so a `vars.*` value would be printed before ::add-mask:: runs).
// Interface fixed here: the resolver reads env SECRET_<KEY> for the three keys. A leftover variable of the same name is told to
// the resolver only as a flag LEGACY_VAR_<KEY>=1 (the workflow sets it from an `if:` check; the value never reaches any env).
// Messages: ::warning::central-params <KEY> variable-still-set, ::error::central-params <KEY> variable-must-move-to-secret
// (+ a guidance line with names only). A value is never printed.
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
const ROLE = `arn:aws:iam::${ACCOUNT}:role/AlarmOpsCentral-Deploy`;
const C = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'BUS_ALLOWLIST_GUARD',
  'AWS_PARTITION', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION'];
const NAMES = { SSO_ALLOWED_DOMAINS: 'SsoAllowedDomains', SES_IDENTITY_ARN: 'SesIdentityArn', SES_FROM_ADDRESS: 'SesFromAddress' };
const VALUES = {
  SSO_ALLOWED_DOMAINS: 'zqsso.example.com,zqsso.example.org',
  SES_IDENTITY_ARN: `arn:aws:ses:ap-northeast-2:${ACCOUNT}:identity/zqses.example.com`,
  SES_FROM_ADDRESS: 'noreply@zqses.example.com',
};
const VERCEL = {
  VAR_VERCEL_OIDC_PROVIDER_ARN: `arn:aws:iam::${ACCOUNT}:oidc-provider/oidc.vercel.com`,
  VAR_VERCEL_TEAM_SLUG: 'acme-team',
  VAR_VERCEL_PROJECT_NAME: 'alarmops-console',
};
const canon = (o) => JSON.stringify({ version: 1, env: 'dev', ...o }, null, 2) + '\n';
const tmp = [];
test.after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

function run({ secrets = {}, legacy = [], extra = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cps-'));
  tmp.push(dir);
  const cfg = join(dir, 'dev.json');
  const out = join(dir, 'central-params.txt');
  writeFileSync(cfg, canon({ values: {}, pending: C, off: [] }));
  const env = { PATH: process.env.PATH, CENTRAL_DEPLOY_ROLE_ARN: ROLE, ...VERCEL, ...extra };
  for (const [k, v] of Object.entries(secrets)) env[`SECRET_${k}`] = v;
  for (const k of legacy) env[`LEGACY_VAR_${k}`] = '1';
  const r = spawnSync(process.execPath, [SCRIPT, '--config', cfg, '--out', out], { cwd: ROOT, encoding: 'utf8', env });
  return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), written: existsSync(out) ? readFileSync(out, 'utf8') : null };
}
const has = (r, line) => r.out.split('\n').includes(line);

for (const [key, name] of Object.entries(NAMES)) {
  test(`(a) ${key}: a secret alone is used, source=secret, no warning`, () => {
    // SES keys are a pair in the file rules only; the resolver itself accepts one alone, the template rule stays in CloudFormation.
    const r = run({ secrets: { [key]: VALUES[key] } });
    assert.equal(r.status, 0, r.out);
    assert.ok(r.written.split('\n').includes(`${name}=${VALUES[key]}`), r.written);
    assert.ok(has(r, `${name} source=secret`), r.out);
    assert.ok(!r.out.includes('::warning::'), r.out);
  });

  test(`(b) ${key}: only a leftover variable fails, names the move, prints no value, writes no file`, () => {
    const r = run({ legacy: [key] });
    assert.equal(r.status, 1, r.out);
    assert.equal(r.written, null);
    assert.ok(has(r, `::error::central-params ${key} variable-must-move-to-secret`), r.out);
    assert.ok(/Variables/.test(r.out) && /Secrets/.test(r.out), 'guidance names Variables and Secrets\n' + r.out);
    for (const v of Object.values(VALUES)) assert.ok(!r.out.includes(v));
  });

  test(`(c) ${key}: secret and leftover variable: warns by name, uses the secret value`, () => {
    const r = run({ secrets: { [key]: VALUES[key] }, legacy: [key] });
    assert.equal(r.status, 0, r.out);
    assert.ok(has(r, `::warning::central-params ${key} variable-still-set`), r.out);
    assert.ok(r.written.split('\n').includes(`${name}=${VALUES[key]}`), r.written);
    assert.ok(!r.out.includes(VALUES[key]), r.out);
  });

  test(`${key}: neither secret nor variable keeps the empty optional value`, () => {
    const r = run();
    assert.equal(r.status, 0, r.out);
    assert.ok(r.written.split('\n').includes(`${name}=""`), r.written);
  });

  test(`${key}: the old VAR_${key} env is ignored (only SECRET_ counts)`, () => {
    const r = run({ extra: { [`VAR_${key}`]: VALUES[key] } });
    assert.equal(r.status, 0, r.out);
    assert.ok(r.written.split('\n').includes(`${name}=""`), r.written);
  });
}

test('(e) a failure with all three leftovers lists every name once and prints no value; bad secret format prints no value', () => {
  const r = run({ legacy: Object.keys(NAMES), extra: { SECRET_SSO_ALLOWED_DOMAINS: '' } });
  assert.equal(r.status, 1);
  for (const k of Object.keys(NAMES)) assert.equal(r.out.split('\n').filter((l) => l === `::error::central-params ${k} variable-must-move-to-secret`).length, 1, k);
  const bad = run({ secrets: { SSO_ALLOWED_DOMAINS: '*.zqbad.example.com' } });
  assert.equal(bad.status, 1);
  assert.ok(has(bad, '::error::central-params SSO_ALLOWED_DOMAINS bad-format'), bad.out);
  assert.ok(!bad.out.includes('zqbad'), bad.out);
  const unsafe = run({ secrets: { SES_FROM_ADDRESS: 'zqun@example.com VercelTeamSlug=x' } });
  assert.ok(has(unsafe, '::error::central-params SES_FROM_ADDRESS unsafe-char'), unsafe.out);
  assert.ok(!unsafe.out.includes('zqun'), unsafe.out);
});

test('(e) success output holds only names and sources, never a secret value', () => {
  const r = run({ secrets: VALUES, legacy: Object.keys(NAMES) });
  assert.equal(r.status, 0, r.out);
  for (const v of Object.values(VALUES)) assert.ok(!r.out.includes(v), r.out);
  assert.ok(!r.out.includes('zqsso') && !r.out.includes('zqses'), r.out);
});
