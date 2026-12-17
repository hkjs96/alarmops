// node --test .github/scripts/config-workflows.test.mjs
// Shape of the workflows, CODEOWNERS and docs around config/production.json (D-69, issue #333 PR A). Reads files as text.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');
const consoleWf = read('.github/workflows/deploy-console.yml');
const centralWf = read('.github/workflows/deploy-central.yml');
const ciWf = read('.github/workflows/ci.yml');

/** The steps of one job as text blocks (6-space "- " items), in file order. */
function steps(wf, job) {
  const start = wf.indexOf(`\n  ${job}:\n`);
  assert.ok(start >= 0, `job ${job}`);
  const rest = wf.slice(start + 1);
  const next = rest.slice(3).search(/\n  [a-z][a-z0-9-]*:\n/);
  const body = next >= 0 ? rest.slice(0, next + 3) : rest;
  const from = body.indexOf('\n    steps:\n');
  return body.slice(from + 1).split(/\n(?=      - )/).slice(1);
}
const idx = (list, re) => list.findIndex((s) => re.test(s));
const deploy = steps(consoleWf, 'deploy');

test('deploy-console: the overlap check runs right after the pull and before every step that can deploy, build or touch Vercel', () => {
  const overlap = idx(deploy, /console-config\.mjs overlap/);
  const pull = idx(deploy, /vercel pull|VERCEL_BIN pull/);
  assert.ok(overlap > pull && pull >= 0, 'overlap after the pull');
  assert.equal(overlap, pull + 1, 'immediately after the pull');
  const vercelCalling = deploy.flatMap((s, i) => (/VERCEL_BIN (deploy|promote|rollback|inspect|build)|console-config\.mjs deploy|vercel deploy/.test(s) ? [i] : []));
  assert.ok(vercelCalling.length >= 4);
  for (const i of vercelCalling) assert.ok(overlap < i, `overlap check before step ${i}`);
  assert.ok(overlap < idx(deploy, /strip-deploy-env/), 'before the strip');
});

test('deploy-console: final check on pull + config, then strip, then the config values are written for build/smoke/rollback, then build', () => {
  const final = idx(deploy, /console-config\.mjs final-check/);
  const strip = idx(deploy, /strip-deploy-env\.mjs/);
  const write = idx(deploy, /console-config\.mjs write-env/);
  const build = idx(deploy, /VERCEL_BIN build/);
  assert.ok(final > idx(deploy, /console-config\.mjs overlap/));
  assert.ok(final < strip && strip < write && write < build, 'final-check < strip < write-env < build');
  assert.ok(!/check-console-deploy-env\.mjs \.vercel/.test(consoleWf), 'the old check of the pulled file alone is replaced by the merged check');
});

test('deploy-console: the config values go to Vercel only through console-config.mjs deploy (execFile), re-checked right before', () => {
  const i = idx(deploy, /console-config\.mjs deploy/);
  assert.ok(i >= 0);
  const s = deploy[i];
  assert.ok(s.indexOf('config-check.mjs check') >= 0 && s.indexOf('config-check.mjs check') < s.indexOf('console-config.mjs deploy'), 'secret/schema check in the same step, first');
  assert.ok(!/\$VERCEL_BIN deploy/.test(consoleWf), 'no direct CLI deploy call');
  assert.ok(!/\$\{\{[^}]*(config|production\.json)[^}]*\}\}/.test(s), 'no expression carries a config value into the script');
  assert.ok(!/\s-e\s/.test(s), 'no -e');
  assert.ok(/https:\/\/\[A-Za-z0-9\.-\]\+\\\.vercel\\\.app/.test(s), 'the deployment URL check is kept');
});

test('deploy-console: no set -x, no echo of config values, no vars.* read for the config keys', () => {
  assert.ok(!/set -[a-z]*x/.test(consoleWf));
  assert.ok(!/echo[^\n]*(CONSOLE_ORIGIN|SSO_ALLOWED_DOMAINS|GOOGLE_CLIENT_ID)[^\n]*\$/.test(consoleWf));
  for (const k of ['SSO_ALLOWED_DOMAINS', 'CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'GOOGLE_CLIENT_ID', 'DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION']) {
    assert.ok(!new RegExp(`vars\\.${k}\\b`).test(consoleWf), k);
  }
});

test('deploy-console: the smoke check expects the configuration, and the rollback says the config values go back too', () => {
  const smokes = deploy.filter((s) => /smoke-console\.mjs/.test(s));
  assert.ok(smokes.length >= 2);
  assert.match(smokes[0], /--expect-config/);
  assert.match(consoleWf, /설정 값도 이전 배포 기준으로 돌아감/);
});

test('deploy-console: gate and permissions', () => {
  assert.match(consoleWf, /deploy_gate\.py deploy-console\.yml deploy '[^']*config\//);
  assert.ok(!/id-token: write/.test(consoleWf));
});

test('deploy-central: SSO_ALLOWED_DOMAINS comes from the config file at the checked-out commit, the other (d) vars stay', () => {
  assert.ok(!/SSO_ALLOWED_DOMAINS: \$\{\{ vars\.SSO_ALLOWED_DOMAINS \}\}/.test(centralWf));
  assert.match(centralWf, /config-check\.mjs get SSO_ALLOWED_DOMAINS/);
  for (const v of ['CENTRAL_DEPLOY_ROLE_ARN', 'VERCEL_OIDC_PROVIDER_ARN', 'VERCEL_TEAM_SLUG', 'VERCEL_PROJECT_NAME', 'SAM_ARTIFACT_BUCKET', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION']) {
    assert.match(centralWf, new RegExp(`vars\\.${v}\\b`), `${v} is still read from vars`);
  }
  assert.match(centralWf, /deploy_gate\.py deploy-central\.yml apply '[^']*config\//);
});

test('deploy-central: a leftover vars.SSO_ALLOWED_DOMAINS only produces a warning in the summary (its value is not read)', () => {
  assert.match(centralWf, /이제 config\/production\.json의 SSO_ALLOWED_DOMAINS에서 바꾼다\. 이 변수는 지워도 된다/);
  const uses = [...centralWf.matchAll(/vars\.SSO_ALLOWED_DOMAINS[^\n]*/g)].map((m) => m[0]);
  assert.equal(uses.length, 1);
  assert.match(uses[0], /!= ''|!= ""|!= ''/, 'only compared with empty, never copied into an environment value');
});

test('ci: the config check is a job, with the summary warning against the base; the new tests are in the infra job', () => {
  assert.match(ciWf, /config-check\.mjs check/);
  assert.match(ciWf, /config-check\.mjs summary/);
  const infraRun = ciWf.split('\n').find((l) => /node --test .*check-console-deploy-env\.test\.mjs/.test(l) && /warn-test-edits/.test(l));
  assert.ok(infraRun, 'infra job node --test line');
  for (const t of ['config-check', 'console-config', 'smoke-config', 'config-workflows', 'config-hardening']) assert.ok(infraRun.includes(`${t}.test.mjs`), t);
});

test('CODEOWNERS lists config/, the schema and the checkers', () => {
  const co = read('.github/CODEOWNERS');
  for (const p of ['/config/', '/config/schema.json', '/.github/scripts/config-check.mjs', '/.github/scripts/console-config.mjs']) {
    assert.ok(co.split('\n').some((l) => l.startsWith(p + ' ')), p);
  }
});

test('ci-changes: config/ files run the infra job only (not the unmapped fail-safe)', () => {
  const r = spawnSync('bash', [join(root, '.github/scripts/ci-changes.sh'), '--stdin'], {
    input: 'config/production.json\0config/schema.json\0',
    encoding: 'utf8',
    env: { PATH: process.env.PATH, EVENT_NAME: 'pull_request' },
  });
  assert.equal(r.status, 0, r.stderr);
  const o = Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
  assert.equal(o.infra, 'true');
  assert.equal(o.all, 'false');
  for (const j of ['test', 'e2e', 'e2e_live', 'engine', 'db']) assert.equal(o[j], 'false', j);
});

test('docs: the same sentence "값을 바꾸려면 config/production.json의 <키>" is in GO-LIVE, SETUP-VERCEL and the setup script', () => {
  for (const f of ['docs/GO-LIVE.md', 'docs/SETUP-VERCEL.md', 'infra/scripts/setup-github-environments.sh']) {
    assert.match(read(f), /값을 바꾸려면 config\/production\.json의 `?[A-Z_]+`?/, f);
  }
});

test('docs: GO-LIVE and SETUP-VERCEL no longer tell a person to put the config keys into Vercel or the central variables', () => {
  const sv = read('docs/SETUP-VERCEL.md');
  for (const k of ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'GOOGLE_CLIENT_ID', 'DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION']) {
    const row = sv.split('\n').find((l) => l.startsWith(`| \`${k}\``));
    assert.ok(row, `${k} row in the SETUP-VERCEL table`);
    assert.match(row, /config\/production\.json/, `${k} row points to the config file`);
    assert.ok(!/\| Config \|/.test(row), `${k} is no longer a "Config" Vercel variable`);
  }
  assert.match(sv, /Preview.*Development/s);
});

test('docs: D-69 notes the open risks and D-09 principle 4 is marked as revised', () => {
  const d = read('docs/decisions/DECISIONS.md');
  assert.match(d, /신뢰·권한 값은 \(d\)/);
  assert.match(d, /SSO 도메인은 PR로 바뀜, 승인 필수/);
  assert.match(d, /계정 ID/);
  assert.match(d, /D-09[^\n]*(개정|원칙 4)/);
});

test('check-console-deploy-env.mjs comment states what the pull returns for Sensitive values', () => {
  assert.match(read('.github/scripts/check-console-deploy-env.mjs'), /값은 안 돌아오고 이름은 \[SENSITIVE\]로 남는다\(코드 기준, 첫 배포에서 확인\)/);
});
