// node --test .github/scripts/preflight-vars-secrets.test.mjs   (no node_modules needed)
//
// #422: SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN and SES_FROM_ADDRESS reach preflight-vars.mjs from GitHub `central` environment SECRETS
// (same env names as before), and VARSET_<KEY>=true says the old variable of that name still exists. Written from the acceptance
// criteria, before the implementation: expected values come from the criteria (and a sha256 computed here), not from the script's output.
// Contract fixed here:
//   checkVars(env): env.<KEY> = the secret value, env.VARSET_<KEY> = 'true' when the variable still exists.
//   A still-set variable gives an NG item whose id contains the key and whose detail says '변수 남음' (exit code 1), also in the summary.
//   No value (account, domain, address) reaches the summary or stdout; outputs carry the topic name only (#426: no hash of the identity name).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pf from './preflight-vars.mjs';

const SCRIPT = fileURLToPath(new URL('./preflight-vars.mjs', import.meta.url));
const ACCOUNT = '123456789604';
const IDENTITY = 'alerts.example.test';
const GOOD = {
  SSO_ALLOWED_DOMAINS: 'corp.example.test,example.test',
  SES_IDENTITY_ARN: `arn:aws:ses:ap-northeast-2:${ACCOUNT}:identity/${IDENTITY}`,
  SES_FROM_ADDRESS: 'alarms@alerts.example.test',
  ALARM_TOPIC_ARN: `arn:aws:sns:ap-northeast-2:${ACCOUNT}:alarmops-alarms`,
};
const SECRET_KEYS = ['SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'VERCEL_TEAM_SLUG', 'VERCEL_OIDC_PROVIDER_ARN']; // #426: all five #422 keys
const PIECES = [ACCOUNT, 'example.test', 'alerts', 'alarms@', 'corp.'];
const HASH = createHash('sha256').update(IDENTITY).digest('hex'); // must appear nowhere (#426)

const flags = (v) => Object.fromEntries(SECRET_KEYS.map((k) => [`VARSET_${k}`, v]));
const stillSet = (r, key) => r.items.filter((i) => i.id.includes(key) && i.ok === false && i.detail.includes('변수 남음'));
const noPieces = (text, what) => { for (const p of PIECES) assert.ok(!text.includes(p), `${what} leaks ${JSON.stringify(p)}`); };

test('secrets passed under the old env names: the OK/NG verdict is the same with the flags false or absent', () => {
  const cases = [GOOD];
  for (const k of [...SECRET_KEYS, 'ALARM_TOPIC_ARN']) {
    cases.push({ ...GOOD, [k]: '' });
    cases.push({ ...GOOD, [k]: '   ' });
    const missing = { ...GOOD }; delete missing[k]; cases.push(missing);
  }
  cases.push({ ...GOOD, SES_IDENTITY_ARN: 'arn:aws:ses:us-east-1:123456789604:identity/alerts.example.test' });
  cases.push({ ...GOOD, SSO_ALLOWED_DOMAINS: '*.example.test' });
  for (const env of cases) {
    const base = pf.checkVars(env);
    for (const f of [flags('false'), flags(''), {}]) {
      const r = pf.checkVars({ ...env, ...f });
      assert.equal(r.exitCode, base.exitCode);
      assert.deepEqual(r.items, base.items);
      assert.deepEqual(r.outputs, base.outputs);
      assert.equal(r.summary, base.summary);
    }
  }
  assert.equal(pf.checkVars(GOOD).exitCode, 0);
  assert.equal(pf.checkVars({ ...GOOD, SSO_ALLOWED_DOMAINS: '' }).exitCode, 1);
});

for (const key of SECRET_KEYS) {
  test(`VARSET_${key}=true: a "변수 남음" NG row for ${key}, exit 1, the other rows unchanged`, () => {
    const r = pf.checkVars({ ...GOOD, [`VARSET_${key}`]: 'true' });
    assert.equal(r.exitCode, 1);
    assert.ok(stillSet(r, key).length >= 1, JSON.stringify(r.items));
    assert.ok(r.summary.includes('변수 남음'), r.summary);
    for (const other of SECRET_KEYS.filter((k) => k !== key)) assert.equal(stillSet(r, other).length, 0, other);
  });
}

test('VARSET flags true for all five give a row for each; nothing but "true" counts as set', () => {
  const r = pf.checkVars({ ...GOOD, ...flags('true') });
  assert.equal(r.exitCode, 1);
  for (const k of SECRET_KEYS) assert.ok(stillSet(r, k).length >= 1, k);
  for (const v of ['false', '', 'no', '0']) assert.equal(pf.checkVars({ ...GOOD, ...flags(v) }).exitCode, 0, v);
});

test('no value reaches the items, the summary or the outputs except the topic name; no hash of the identity either (#426)', () => {
  for (const f of [{}, flags('false'), flags('true'), { VARSET_SES_IDENTITY_ARN: 'true' }]) {
    const r = pf.checkVars({ ...GOOD, ...f });
    noPieces(r.summary, 'summary');
    noPieces(JSON.stringify(r.items), 'items');
    assert.deepEqual(Object.keys(r.outputs), ['topic_name']);
    assert.ok(!JSON.stringify(r).includes(HASH), 'hash leaked');
    assert.equal(r.outputs.topic_name, 'alarmops-alarms');
  }
});

test('script run: secrets in env, flags true -> exit 1, stdout and the summary file hold no value, GITHUB_OUTPUT has the topic name only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pfv422-'));
  try {
    const summary = join(dir, 'summary.md');
    const output = join(dir, 'output.txt');
    writeFileSync(summary, '');
    writeFileSync(output, '');
    const env = { PATH: process.env.PATH, ...GOOD, ...flags('true'), GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output };
    const r = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    noPieces(r.stdout + r.stderr, 'stdout/stderr');
    noPieces(readFileSync(summary, 'utf8'), 'summary file');
    assert.ok(r.stdout.includes('변수 남음'));
    const out = readFileSync(output, 'utf8').split('\n');
    assert.deepEqual(out.filter(Boolean), ['topic_name=alarmops-alarms']);
    assert.ok(!out.join('\n').includes(HASH));
    const ok = spawnSync(process.execPath, [SCRIPT], { env: { PATH: process.env.PATH, ...GOOD, ...flags('false') }, encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    noPieces(ok.stdout + ok.stderr, 'stdout/stderr (ok run)');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
