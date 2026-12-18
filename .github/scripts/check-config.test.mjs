// node --test .github/scripts/check-config.test.mjs
// Tests for .github/scripts/check-config.mjs (config files as code, D-69, issue #333). Written from the acceptance
// criteria, before the implementation: expected answers are not taken from the checker's output.
// Class letters (CONFIG-VARIABLES.md): a = secret, b = infrastructure output, c = setting kept in config/<env>.json,
// d = trust / permission value that stays in the GitHub environment only.
// Scope of the checker output asserted here: the line format, the exit code, the reason codes the criteria name
// (not-config-key, forbidden-key, unknown-key, not-canonical, invalid-json, no-config-files, account-id, high-entropy),
// and that the injected value text never appears in stdout or stderr.
// Reason codes fixed by these tests (the implementation must print them, as a word, after '::error::config-check '):
//   value shape:  empty-value ('' and whitespace only), untrimmed-value (leading/trailing space), not-string (number, boolean, null, array, object)
//   forbidden shape (SHAPE_CODE below): aws-access-key, github-token, slack-token, google-secret, pem-block, jwt, url-credentials,
//   high-entropy, account-id, email, sso-address, externalid, uuid.
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(ROOT, '.github/scripts/check-config.mjs');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// ---- expected sets, derived from the criteria (13 + 6 + 7 + 5 = 31 names) ----------------------------------------
const C = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'BUS_ALLOWLIST_GUARD',
  'AWS_PARTITION', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION'];
const A = ['DATABASE_URL', 'SESSION_SECRET', 'TICK_SECRET', 'VERIFY_HASH_SECRET', 'GOOGLE_CLIENT_SECRET', 'SSO_ALLOWED_EMAILS'];
const B = ['ALARM_COMMANDS_QUEUE_URL', 'ALARM_COMMANDS_EXPECTED_ACCOUNT', 'AWS_ROLE_ARN', 'SLACK_BOT_TOKEN_SECRET_ARN', 'CENTRAL_ROLE_ARN',
  'CENTRAL_EVENT_BUS_ARN', 'REMEDIATOR_CALLER_ROLE_ARN'];
const D = ['CENTRAL_DEPLOY_ROLE_ARN', 'VERCEL_OIDC_PROVIDER_ARN', 'SAM_ARTIFACT_BUCKET', 'VERCEL_TEAM_SLUG', 'VERCEL_PROJECT_NAME'];
const FORBIDDEN = ['MOCK_API', 'E2E_ALLOW_MOCK'];
const CLASS = {};
for (const [cls, names] of [['a', A], ['b', B], ['c', C], ['d', D]]) for (const n of names) CLASS[n] = cls;
const REQUIRED = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS']; // "Config 필수" in SETUP-VERCEL 8-3

const GITHUB_SET = ['CENTRAL_DEPLOY_ROLE_ARN', 'VERCEL_OIDC_PROVIDER_ARN', 'VERCEL_TEAM_SLUG', 'VERCEL_PROJECT_NAME', 'SAM_ARTIFACT_BUCKET',
  'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'SSO_ALLOWED_DOMAINS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION'];
const VERCEL_SET = [...A, ...B, 'CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN',
  'SES_FROM_ADDRESS', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION'];

// ---- fake values (assembled at run time so no scanner sees a whole token in the repository) -----------------------
const ACC = ['1234', '5678', '9012'].join('');
const TOKEN32 = ['aB3dE5gH', '7jK9mN1p', 'Q3sT5vW7', 'yZ9bC2dE'].join('');
const GOOGLE_ID = `${ACC}-${['a1b2c3d4', 'e5f6a7b8', 'c9d0e1f2', 'a3b4c5d6'].join('')}.apps.googleusercontent.com`;
assert.equal(TOKEN32.length, 32);
assert.match(GOOGLE_ID, /^[0-9]{12}-[a-z0-9]{32}\.apps\.googleusercontent\.com$/);
const PLACEHOLDER = '{CENTRAL_ACCOUNT_ID}';
const SES_ARN = `arn:aws:ses:ap-northeast-2:${PLACEHOLDER}:identity/example.com`;
const TOPIC_ARN = `arn:aws:sns:ap-northeast-2:${PLACEHOLDER}:alarmops-alerts`;
const DLQ_ARN = `arn:aws:iam::${PLACEHOLDER}:role/alarmops-dlq-ops`;
const VALID = {
  CONSOLE_ORIGIN: 'https://console.example.com',
  TRUSTED_PROXY: '1',
  DATABASE_POOLER: 'transaction',
  GOOGLE_CLIENT_ID: GOOGLE_ID,
  SSO_ALLOWED_DOMAINS: 'example.com',
  BUS_ALLOWLIST_GUARD: 'true',
  AWS_PARTITION: 'aws',
  SES_IDENTITY_ARN: SES_ARN,
  SES_FROM_ADDRESS: 'noreply@example.com',
  ALARM_TOPIC_ARN: TOPIC_ARN,
  CENTRAL_BUS_NAME: 'alarmops-central',
  DLQ_OPS_ROLE_ARN: DLQ_ARN,
  REMEDIATION_EXECUTION: 'true',
};
const SECRET_SHAPES = {
  'aws-access-key': ['AK', 'IA', 'ABCDEFGH', 'IJKLMNOP'].join(''),
  'github-token': ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0', 'k1L2m3N4o5P6q7R8'].join(''),
  'slack-token': ['xo', 'xb-', '1234-5678-abcdEFGHijkl'].join(''),
  'google-secret': ['GOC', 'SPX-', 'abcDEF123ghiJKL456mno789pqrS'].join(''),
  'pem-block': ['-----', 'BEGIN PRIVATE KEY-----'].join(''),
  'jwt': ['eyJ', 'hbGciOiJIUzI1NiJ9', '.eyJzdWIiOiJ4eHh4In0', '.abc_def-ghi'].join(''),
  'url-credentials': ['https://user', ':pass', 'word@example.com'].join(''),
  'high-entropy': TOKEN32,
  'account-id': `bus-${ACC}`,
  'email': 'someone@example.com',
  'sso-address': ['https://d-1234abcd.aws', 'apps.com/start'].join(''),
  'externalid-value': 'my-externalid-value',
  'uuid': '123e4567-e89b-12d3-a456-426614174000',
};

// ---- helpers --------------------------------------------------------------------------------------------------------
const tmp = [];
const mk = () => { const d = mkdtempSync(join(tmpdir(), 'cfgchk-')); tmp.push(d); return d; };
test.after(() => { for (const d of tmp) rmSync(d, { recursive: true, force: true }); });

function runCli(args, { cwd = ROOT, script = SCRIPT } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH } });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', out: (r.stdout ?? '') + (r.stderr ?? '') };
}
const lines = (r) => r.stdout.split('\n').filter((l) => l !== '');
const canon = (cfg) => JSON.stringify(cfg, null, 2) + '\n';

// A config in which every (c) key sits in exactly one place. `values` holds the given keys, `off` the given keys, the rest is pending.
function cfg({ values = {}, off = [], pending, env = 'dev', extra = {} } = {}) {
  const used = new Set([...Object.keys(values), ...off]);
  return { version: 1, env, values, pending: pending ?? C.filter((k) => !used.has(k)), off, ...extra };
}
function check(config, { name = 'dev.json', text, args = [] } = {}) {
  const dir = mk();
  writeFileSync(join(dir, name), text ?? canon(config));
  return runCli(['--dir', dir, ...args]);
}
const ok = (r, msg) => assert.equal(r.status, 0, `${msg ?? ''}\n${r.out}`);
const fail = (r, msg) => {
  assert.equal(r.status, 1, `${msg ?? ''}\n${r.out}`);
  assert.match(r.stdout, /^::error::config-check /m, `the checker itself must report the failure\n${r.out}`); // not a crash of a missing script
};
// #424: SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN, SES_FROM_ADDRESS may no longer sit in `values`. A case that used one of them to prove a
// format/pair rule is valid now fails with nothing but secret-only-key: every other rule still accepted it.
const SECRET_ONLY = ['SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS'];
const okSecretOnly = (r, msg) => {
  assert.equal(r.status, 1, `${msg ?? ''}\n${r.out}`);
  const es = r.stdout.split('\n').filter((l) => l.startsWith('::error::config-check ') && !/config-check FAIL/.test(l));
  assert.ok(es.length > 0 && es.every((l) => /(^|[^a-z-])secret-only-key([^a-z-]|$)/.test(l)), `only secret-only-key expected\n${r.out}`);
};
const errorLines = (r) => lines(r).filter((l) => l.startsWith('::error::config-check '));
// the text after the fixed line head; the head itself ('config-check') must never be mistaken for a reason code
const reasonText = (l) => l.replace(/^::error::config-check /, '');
const hasCode = (l, code) => new RegExp(`(^|[^a-z-])${code}([^a-z-]|$)`).test(reasonText(l));
const SHAPE_CODE = {
  'aws-access-key': 'aws-access-key', 'github-token': 'github-token', 'slack-token': 'slack-token', 'google-secret': 'google-secret',
  'pem-block': 'pem-block', 'jwt': 'jwt', 'url-credentials': 'url-credentials', 'high-entropy': 'high-entropy', 'account-id': 'account-id',
  'email': 'email', 'sso-address': 'sso-address', 'externalid-value': 'externalid', 'uuid': 'uuid',
};
function assertFormat(r) {
  const ls = lines(r);
  assert.ok(ls.length >= 1, 'no output');
  for (const l of ls) assert.match(l, /^(config-check ok |::error::config-check )/, `bad line: ${l}`);
  const last = ls[ls.length - 1];
  if (r.status === 0) assert.match(last, /^config-check ok files=\d+$/);
  else assert.match(last, /^(::error::)?config-check FAIL problems=\d+$/);
  assert.equal(r.status === 0, /^config-check ok files=\d+$/.test(last), 'exit 0 only when the last line is ok');
  assert.equal(r.stderr, '', 'stderr must be empty');
}
const noValue = (r, ...vals) => { for (const v of vals) assert.ok(!r.out.includes(v), `output leaks ${JSON.stringify(v.slice(0, 6))}...`); };

// ---- the repository as it is -----------------------------------------------------------------------------------------
test('repository config passes: exit 0, dev.json summary line, last line files=1', () => {
  const r = runCli([]);
  ok(r);
  const ls = lines(r);
  assert.equal(ls[ls.length - 1], 'config-check ok files=1');
  assert.ok(ls.includes('config-check ok dev.json values=2 pending=11 off=0'), r.out);
  assertFormat(r);
});

// ---- the name sets agree across the workflow, the docs and the checker ------------------------------------------------
test('deploy-central.yml vars.X names are the GitHub set (12)', () => {
  const names = [...new Set([...read('.github/workflows/deploy-central.yml').matchAll(/vars\.([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]))].sort();
  assert.equal(names.length, 12);
  assert.deepEqual(names, [...GITHUB_SET].sort());
});

test('SETUP-VERCEL.md 8-3 names (without the MOCK row) are the Vercel set (22)', () => {
  const doc = read('docs/SETUP-VERCEL.md');
  const sec = doc.slice(doc.indexOf('### 8-3'), doc.indexOf('\n### ', doc.indexOf('### 8-3') + 5));
  const rows = sec.split('\n').filter((l) => /^\|\s*`[A-Z][A-Z0-9_]*`/.test(l));
  const mock = rows.filter((l) => l.includes('MOCK_API'));
  assert.equal(mock.length, 1);
  for (const f of FORBIDDEN) assert.ok(mock[0].includes(f));
  const names = rows.filter((l) => !l.includes('MOCK_API')).map((l) => l.match(/^\|\s*`([A-Z0-9_]+)`/)[1]).sort();
  assert.equal(names.length, 22);
  assert.deepEqual(names, [...VERCEL_SET].sort());
});

test('the checker knows exactly these names: (c) accepted, (a)(b)(d) not-config-key, MOCK_* forbidden-key, others unknown-key', () => {
  ok(check(cfg()), 'baseline');
  for (const k of [...A, ...B, ...D]) {
    for (const where of ['values', 'pending', 'off']) {
      const c = cfg();
      if (where === 'values') c.values[k] = 'x'; else c[where].push(k);
      const r = check(c);
      fail(r, `${k} in ${where}`);
      assert.match(r.out, /not-config-key/, `${k} in ${where}`);
    }
  }
  for (const k of FORBIDDEN) for (const where of ['values', 'pending', 'off']) {
    const c = cfg();
    if (where === 'values') c.values[k] = '1'; else c[where].push(k);
    const r = check(c);
    fail(r);
    assert.match(r.out, /forbidden-key/, `${k} in ${where}`);
  }
  for (const k of ['SOME_OTHER_SETTING', 'console_origin']) for (const where of ['values', 'pending', 'off']) {
    const c = cfg();
    if (where === 'values') c.values[k] = 'x'; else c[where].push(k);
    const r = check(c);
    fail(r);
    assert.match(r.out, /unknown-key/, `${k} in ${where}`);
  }
});

test('CONFIG-VARIABLES.md: 31 names with the classes of the schema; GitHub c7 d5; Vercel a6 b7 c9', () => {
  const doc = read('docs/CONFIG-VARIABLES.md');
  const table = {};
  for (const l of doc.split('\n')) {
    if (!l.startsWith('|')) continue;
    const cells = l.split('|').slice(1, -1).map((s) => s.trim());
    const nm = cells[0]?.match(/^`?([A-Z][A-Z0-9_]+)`?$/);
    if (!nm) continue;
    const cls = cells.slice(1).map((c) => c.replace(/[*`()\s]/g, '').match(/^([abcd])$/)?.[1]).find(Boolean);
    assert.ok(cls, `no class letter in row of ${nm[1]}`);
    assert.ok(!(nm[1] in table), `duplicate row ${nm[1]}`);
    table[nm[1]] = cls;
  }
  assert.equal(Object.keys(table).length, 31);
  assert.deepEqual(table, Object.fromEntries(Object.entries(CLASS).sort()), 'doc vs expected classes');
  const count = (set) => set.reduce((m, k) => ({ ...m, [table[k]]: (m[table[k]] ?? 0) + 1 }), {});
  assert.deepEqual(count(GITHUB_SET), { c: 7, d: 5 });
  assert.deepEqual(count(VERCEL_SET), { a: 6, b: 7, c: 9 });
  assert.equal(table.VERCEL_TEAM_SLUG, 'd');
  assert.equal(table.VERCEL_PROJECT_NAME, 'd');
  assert.equal(table.SSO_ALLOWED_EMAILS, 'a');
});

// ---- (c) keys: exactly one place ---------------------------------------------------------------------------------------
test('baseline: all 13 (c) keys pending is valid; a valid mix of values passes', () => {
  ok(check(cfg()));
  const rest = Object.fromEntries(Object.entries(VALID).filter(([k]) => !SECRET_ONLY.includes(k)));
  const all = check(cfg({ values: rest }));
  ok(all, 'the 10 values that may be in the file');
  assert.ok(lines(all).includes('config-check ok dev.json values=10 pending=3 off=0'), all.out);
  assertFormat(all);
  okSecretOnly(check(cfg({ values: { ...VALID } })), 'all 13 values: the three company-domain keys are refused');
});

for (const k of C) {
  test(`(c) key ${k}: missing, or in two places, fails`, () => {
    const missing = cfg();
    missing.pending = missing.pending.filter((x) => x !== k);
    fail(check(missing), `${k} missing`);
    ok(check(cfg()), 'baseline');
    // two places
    const vp = cfg(); vp.pending = [...C]; vp.values[k] = VALID[k];
    fail(check(vp), `${k} values+pending`);
    const po = cfg(); po.pending = [...C]; po.off = [k];
    fail(check(po), `${k} pending+off`);
    const vo = cfg(); vo.pending = C.filter((x) => x !== k); vo.values[k] = VALID[k]; vo.off = [k];
    fail(check(vo), `${k} values+off`);
  });
}

test('required keys in off fail; optional keys may be off', () => {
  for (const k of REQUIRED) fail(check(cfg({ off: [k] })), `${k} off`);
  const r = check(cfg({ off: ['DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION'] }));
  ok(r);
  assert.ok(lines(r).includes('config-check ok dev.json values=0 pending=10 off=3'), r.out);
});

// ---- value shape --------------------------------------------------------------------------------------------------------
for (const [label, v, code] of [['empty string', '', 'empty-value'], ['spaces only', '   ', 'empty-value'], ['leading space', ' 1', 'untrimmed-value'],
  ['trailing space', '1 ', 'untrimmed-value'], ['number', 1, 'not-string'], ['boolean', true, 'not-string'], ['null', null, 'not-string'],
  ['array', ['1'], 'not-string'], ['object', { a: 1 }, 'not-string']]) {
  test(`value ${label} fails and names the key and the reason code ${code}`, () => {
    const r = check(cfg({ values: { TRUSTED_PROXY: v } }));
    fail(r);
    const e = errorLines(r).filter((l) => l.includes('TRUSTED_PROXY'));
    assert.ok(e.length >= 1, r.out);
    assert.ok(e.some((l) => hasCode(l, code)), `expected ${code} on a line naming TRUSTED_PROXY\n${r.out}`);
    assertFormat(r);
  });
}

// ---- file envelope -------------------------------------------------------------------------------------------------------
test('version, env and top-level keys', () => {
  for (const v of [2, 0, '1', null]) fail(check({ ...cfg(), version: v }), `version ${v}`);
  fail(check(cfg({ env: 'staging' })), 'env differs from file name');
  fail(check(cfg(), { name: 'prod.json' }), 'env dev in prod.json');
  fail(check(cfg({ extra: { more: [] } })), 'extra key');
  for (const k of ['version', 'env', 'values', 'pending', 'off']) { const c = cfg(); delete c[k]; fail(check(c), `missing ${k}`); }
  ok(check(cfg({ env: 'prod' }), { name: 'prod.json' }), 'a consistent prod.json passes');
});

test('text must equal JSON.stringify(parsed, null, 2) + newline', () => {
  const c = cfg({ values: { TRUSTED_PROXY: '1' } });
  for (const [label, text] of [['compact', JSON.stringify(c)], ['no final newline', JSON.stringify(c, null, 2)], ['4 spaces', JSON.stringify(c, null, 4) + '\n'],
    ['CRLF', canon(c).replace(/\n/g, '\r\n')]]) {
    const r = check(c, { text });
    fail(r, label);
    assert.match(r.out, /not-canonical/, label);
  }
  // a duplicate key hides the first value: JSON.parse keeps the last one, the text differs from the re-serialised one
  const dup = canon(c).replace('"TRUSTED_PROXY": "1"', '"TRUSTED_PROXY": "true",\n    "TRUSTED_PROXY": "1"');
  assert.notEqual(dup, canon(c));
  const r = check(c, { text: dup });
  fail(r);
  assert.match(r.out, /not-canonical/);
});

// ---- secrets, e-mail, account ids, SSO addresses ------------------------------------------------------------------------
// The value-position host: a key whose own format rule accepts the shape, so only the forbidden-shape rule can fail it.
// Most keys have a format rule of their own; e-mail needs SES_FROM_ADDRESS (+ its identity ARN), URLs need CONSOLE_ORIGIN (origin form).
const HOST = {
  'email': { key: 'SES_FROM_ADDRESS', extra: { SES_IDENTITY_ARN: SES_ARN } },
  'url-credentials': { key: 'CONSOLE_ORIGIN' },
  'sso-address': { key: 'CONSOLE_ORIGIN', value: ['https://d-1234abcd.aws', 'apps.com'].join('') },
};
for (const [label, shape] of Object.entries(SECRET_SHAPES)) {
  const code = SHAPE_CODE[label];
  test(`forbidden shape ${label}: code ${code} as a value, as a key name and as a pending item, never printed`, () => {
    // value position
    const host = HOST[label] ?? { key: 'CENTRAL_BUS_NAME' };
    const val = host.value ?? shape;
    let r = check(cfg({ values: { ...(host.extra ?? {}), [host.key]: val } }));
    fail(r, 'value');
    noValue(r, shape, val);
    assert.ok(errorLines(r).some((l) => l.includes(host.key) && hasCode(l, code)), `no line with ${host.key} and ${code}\n${r.out}`);
    assertFormat(r);
    // key name position: the line shows the position, the code, and not the text
    r = check(cfg({ values: { [shape]: 'x' } }));
    fail(r, 'key name');
    noValue(r, shape);
    assert.ok(errorLines(r).some((l) => /values\[\d+\]/.test(l) && hasCode(l, code)), `no values[i] line with ${code}\n${r.out}`);
    assertFormat(r);
    // pending item position
    const c = cfg(); c.pending.push(shape);
    r = check(c);
    fail(r, 'pending item');
    noValue(r, shape);
    assert.ok(errorLines(r).some((l) => /pending\[\d+\]/.test(l) && hasCode(l, code)), `no pending[i] line with ${code}\n${r.out}`);
    assertFormat(r);
  });
}

test('role-address e-mail is allowed in SES_FROM_ADDRESS, other addresses are not', () => {
  okSecretOnly(check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'noreply@example.com' } })));
  const r = check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'taro.yamada@example.com' } }));
  fail(r);
  noValue(r, 'taro.yamada');
});

// ---- GOOGLE_CLIENT_ID exemption -----------------------------------------------------------------------------------------
test('GOOGLE_CLIENT_ID in its own format is exempt from the account-id and token rules', () => {
  const r = check(cfg({ values: { GOOGLE_CLIENT_ID: GOOGLE_ID } }));
  ok(r);
  assert.deepEqual(errorLines(r), []);
});

test('the same 12 digits or 32-char token in another key are caught', () => {
  let r = check(cfg({ values: { CENTRAL_BUS_NAME: ACC } }));
  fail(r); assert.match(r.out, /account-id/); noValue(r, ACC);
  r = check(cfg({ values: { CENTRAL_BUS_NAME: TOKEN32 } }));
  fail(r); assert.match(r.out, /high-entropy/); noValue(r, TOKEN32);
});

// Split-up digits must not get past the account-id and long-number rules: separators are removed and the rules run once more.
test('digits split by - _ . or space are caught in a value, a key name, a pending item and an off item', () => {
  const a = ['1234', '5678', '9012'];
  const long = ['1234567890', '1234567890', '1234567890', '12'];
  const cases = [
    [a.join('-'), 'account-id'], [['123456', '789012'].join('.'), 'account-id'], [a.join('_'), 'account-id'], [a.join(' '), 'account-id'],
    [long.join('-'), 'high-entropy'], [long.join('.'), 'high-entropy'], [long.join(' '), 'high-entropy'],
  ];
  for (const [v, code] of cases) {
    const flat = v.replace(/[-_. ]/g, '');
    let r = check(cfg({ values: { CENTRAL_BUS_NAME: v } }));
    fail(r, `value ${code}`);
    noValue(r, v, flat);
    assert.ok(errorLines(r).some((l) => l.includes('CENTRAL_BUS_NAME') && hasCode(l, code)), `${code} expected in a value\n${r.out}`);
    r = check(cfg({ values: { [v]: 'x' } }));
    fail(r, 'key name'); noValue(r, v, flat);
    assert.ok(errorLines(r).some((l) => /values\[\d+\]/.test(l) && hasCode(l, code)), `${code} expected in a key name\n${r.out}`);
    for (const section of ['pending', 'off']) {
      const c = cfg(); c[section].push(v);
      r = check(c);
      fail(r, section); noValue(r, v, flat);
      assert.ok(errorLines(r).some((l) => l.includes(`${section}[`) && hasCode(l, code)), `${code} expected in ${section}\n${r.out}`);
    }
  }
});

test('GOOGLE_CLIENT_ID in its own format stays exempt after the separator rule', () => {
  ok(check(cfg({ values: { GOOGLE_CLIENT_ID: GOOGLE_ID } })));
});

test('a GOOGLE_CLIENT_ID off by one character is not exempt: the rules fire on it', () => {
  // The exemption must apply to the exact format only. Each near miss still holds the 12 digits (account-id) or the 32-char token
  // (high-entropy), so the code proves the rule ran; a format check on the key alone would not print these codes.
  const [num, rest] = GOOGLE_ID.split('-');
  const bad = [
    [`${num.slice(1)}-${rest}`, 'high-entropy'],                        // 11 digits: the token is still there
    [`${num}-${rest.slice(1)}`, 'account-id'],                           // 12 digits + 31 chars
    [`${num}-a${rest}`, 'account-id'],                                   // 33 chars
    [`${num}_${rest}`, 'account-id'],                                    // wrong separator
    [GOOGLE_ID.replace('.apps.googleusercontent.com', '.apps.googleusercontent.co'), 'account-id'],
    [GOOGLE_ID.replace('.apps.', '.app.'), 'account-id'],
    [`x${GOOGLE_ID}`, 'account-id'],
    [`${GOOGLE_ID}x`, 'account-id'],
    [`${num}-${'a'.repeat(32)}.apps.googleusercontent.com`.replace('a'.repeat(32), '!' + 'a'.repeat(31)), 'account-id'],
  ];
  for (const [v, code] of bad) {
    const r = check(cfg({ values: { GOOGLE_CLIENT_ID: v } }));
    fail(r, v);
    noValue(r, v, num);
    assert.ok(errorLines(r).some((l) => l.includes('GOOGLE_CLIENT_ID') && hasCode(l, code)), `${code} expected for ${v.length}-char value\n${r.out}`);
  }
  // the exact value is exempt only in GOOGLE_CLIENT_ID
  const r = check(cfg({ values: { CENTRAL_BUS_NAME: GOOGLE_ID } }));
  fail(r);
  assert.ok(errorLines(r).some((l) => l.includes('CENTRAL_BUS_NAME') && hasCode(l, 'account-id')), r.out);
});

// ---- ARN keys and the account placeholder --------------------------------------------------------------------------------
test('SES_IDENTITY_ARN, ALARM_TOPIC_ARN, DLQ_OPS_ROLE_ARN: placeholder passes, a real 12-digit account fails', () => {
  okSecretOnly(check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'noreply@example.com', ALARM_TOPIC_ARN: TOPIC_ARN, DLQ_OPS_ROLE_ARN: DLQ_ARN } })));
  for (const [k, arn] of [['ALARM_TOPIC_ARN', TOPIC_ARN], ['DLQ_OPS_ROLE_ARN', DLQ_ARN], ['SES_IDENTITY_ARN', SES_ARN]]) {
    const real = arn.replace(PLACEHOLDER, ACC);
    const values = { [k]: real };
    if (k === 'SES_IDENTITY_ARN') values.SES_FROM_ADDRESS = 'noreply@example.com';
    const r = check(cfg({ values }));
    fail(r, k);
    noValue(r, real, ACC);
    assert.ok(errorLines(r).some((l) => l.includes(k)), r.out);
  }
});

test('the placeholder is refused in every other key', () => {
  for (const k of ['CENTRAL_BUS_NAME', 'CONSOLE_ORIGIN', 'SSO_ALLOWED_DOMAINS', 'SES_FROM_ADDRESS']) {
    const values = { [k]: `x${PLACEHOLDER}y` };
    fail(check(cfg({ values })), k);
  }
  fail(check(cfg({ values: { CONSOLE_ORIGIN: `https://${PLACEHOLDER}.example.com` } })));
});

// ---- SES pair ------------------------------------------------------------------------------------------------------------
test('SES_IDENTITY_ARN and SES_FROM_ADDRESS: both or neither in values; domains must match', () => {
  fail(check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN } })), 'arn only');
  fail(check(cfg({ values: { SES_FROM_ADDRESS: 'noreply@example.com' } })), 'address only');
  okSecretOnly(check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'noreply@mail.example.com' } })), 'sub-domain of the identity');
  fail(check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'noreply@other.org' } })), 'other domain');
  fail(check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'noreply@notexample.com' } })), 'suffix without a dot');
  const emailArn = `arn:aws:ses:ap-northeast-2:${PLACEHOLDER}:identity/noreply@example.com`;
  fail(check(cfg({ values: { SES_IDENTITY_ARN: emailArn, SES_FROM_ADDRESS: 'noreply@example.com' } })), 'e-mail identity');
});

// ---- partition and per-key formats ----------------------------------------------------------------------------------------
test('AWS_PARTITION must match the partition of the ARNs', () => {
  const cn = (s) => s.replace('arn:aws:', 'arn:aws-cn:');
  ok(check(cfg({ values: { AWS_PARTITION: 'aws-cn', ALARM_TOPIC_ARN: cn(TOPIC_ARN) } })), 'matching');
  fail(check(cfg({ values: { AWS_PARTITION: 'aws-cn', ALARM_TOPIC_ARN: TOPIC_ARN } })), 'topic differs');
  fail(check(cfg({ values: { AWS_PARTITION: 'aws', ALARM_TOPIC_ARN: cn(TOPIC_ARN) } })), 'topic differs 2');
  fail(check(cfg({ values: { AWS_PARTITION: 'aws-cn', DLQ_OPS_ROLE_ARN: DLQ_ARN } })), 'dlq differs');
  fail(check(cfg({ values: { AWS_PARTITION: 'aws-cn', SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'noreply@example.com' } })), 'ses differs');
  fail(check(cfg({ values: { AWS_PARTITION: 'AWS' } })), 'upper case');
});

for (const [k, v] of [['CONSOLE_ORIGIN', 'https://console.example.com/app'], ['CONSOLE_ORIGIN', 'http://console.example.com'],
  ['CONSOLE_ORIGIN', 'https://console.example.com/'], ['TRUSTED_PROXY', 'true'], ['DATABASE_POOLER', 'session'],
  ['BUS_ALLOWLIST_GUARD', 'false'], ['REMEDIATION_EXECUTION', 'yes']]) {
  test(`format: ${k}=${v} fails`, () => {
    const r = check(cfg({ values: { [k]: v } }));
    fail(r);
    assert.ok(errorLines(r).some((l) => l.includes(k)), r.out);
    assertFormat(r);
  });
}

// ---- no value is ever printed -----------------------------------------------------------------------------------------------
test('broken JSON: only invalid-json with line and column, no value text', () => {
  const secret = SECRET_SHAPES['aws-access-key'];
  const text = `{\n  "version": 1,\n  "values": {\n    "CENTRAL_BUS_NAME": "${secret}"\n  "pending": [`;
  const r = check(null, { text });
  fail(r);
  const j = errorLines(r).filter((l) => hasCode(l, 'invalid-json'));
  assert.equal(j.length, 1, r.out);
  // line and column on the invalid-json line itself (not the 'problems=N' line): two numbers, the line number inside the 5-line text
  const nums = reasonText(j[0]).match(/\d+/g) ?? [];
  assert.equal(nums.length, 2, `expected line and column on: ${j[0]}`);
  assert.ok(Number(nums[0]) >= 4 && Number(nums[0]) <= 6, `line number ${nums[0]}`);
  assert.ok(Number(nums[1]) >= 1, `column ${nums[1]}`);
  // nothing of the text on that line: no key, no value, no fragment, no quote
  for (const frag of [secret, secret.slice(0, 6), 'ABCDEFGH', 'CENTRAL', 'BUS_NAME', 'version', 'pending', '"']) assert.ok(!j[0].includes(frag), `fragment ${frag} on ${j[0]}`);
  noValue(r, secret, 'CENTRAL_BUS_NAME": "');
  assertFormat(r);
});

test('every failure keeps the output format and never prints the injected text', () => {
  const secret = SECRET_SHAPES['github-token'];
  const cases = [
    check(cfg({ values: { CENTRAL_BUS_NAME: secret } })),
    check(cfg({ values: { [secret]: '1' } })),
    check(cfg({ pending: [secret, ...C] })),
    check(cfg({ off: [secret] })),
    check(cfg({ env: secret })),
    check({ ...cfg(), version: secret }),
    check(cfg({ extra: { [secret]: 1 } })),
    check(cfg({ values: { TRUSTED_PROXY: ` ${secret}` } })),
    check(null, { text: `{"a":"${secret}"` }),
  ];
  for (const r of cases) { fail(r); noValue(r, secret); assertFormat(r); }
});

// ---- CLI ----------------------------------------------------------------------------------------------------------------------
test('a symlink with another name, run from another cwd, still checks the directory it is given', () => {
  const base = mk();
  const link = join(base, 'elsewhere.mjs');
  symlinkSync(SCRIPT, link);
  const good = mk(); writeFileSync(join(good, 'dev.json'), canon(cfg()));
  const bad = mk(); writeFileSync(join(bad, 'dev.json'), canon({ ...cfg(), version: 2 }));
  ok(runCli(['--dir', good], { cwd: base, script: link }));
  const r = runCli(['--dir', bad], { cwd: base, script: link });
  fail(r);
  assertFormat(r);
});

test('--dir: empty directory, missing directory, a non <env>.json entry', () => {
  const empty = mk();
  const r = runCli(['--dir', empty]);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /no-config-files/);
  const gone = runCli(['--dir', join(empty, 'nope')]);
  assert.notEqual(gone.status, 0);
  assert.match(gone.out, /config-check/);
  const odd = mk();
  writeFileSync(join(odd, 'dev.json'), canon(cfg()));
  writeFileSync(join(odd, 'notes.txt'), 'x');
  const oddR = runCli(['--dir', odd]);
  assert.notEqual(oddR.status, 0);
  assert.match(oddR.out, /config-check/);
  const odd2 = mk();
  writeFileSync(join(odd2, 'dev.json'), canon(cfg()));
  mkdirSync(join(odd2, 'sub'));
  assert.notEqual(runCli(['--dir', odd2]).status, 0);
});

test('an unknown option exits 2', () => {
  ok(runCli([]), 'the plain run works');
  assert.equal(runCli(['--bogus']).status, 2);
  assert.equal(runCli(['--dir', mk(), '--bogus']).status, 2);
});

// ---- CI wiring ------------------------------------------------------------------------------------------------------------------
test('ci-changes.sh: config/dev.json and the two docs turn on infra', () => {
  const sh = join(ROOT, '.github/scripts/ci-changes.sh');
  const run = (files) => {
    const r = spawnSync('bash', [sh, '--stdin'], { input: files.map((f) => `${f}\0`).join(''), encoding: 'utf8', env: { PATH: process.env.PATH, EVENT_NAME: 'pull_request' } });
    assert.equal(r.status, 0, r.stderr);
    const o = Object.fromEntries(r.stdout.trim().split('\n').map((l) => l.split('=')));
    return { o, on: Object.keys(o).filter((k) => o[k] === 'true' && k !== 'all' && k !== 'docs_only').sort() };
  };
  assert.deepEqual(run(['config/dev.json']).on, ['infra']);
  assert.ok(run(['docs/SETUP-VERCEL.md']).on.includes('infra'));
  assert.ok(run(['docs/CONFIG-VARIABLES.md']).on.includes('infra'));
  assert.equal(run(['config/dev.json']).o.all, 'false');
});

// ---- format rules of the keys that had no negative case (review of the implementation) ------------------------------------------
const longDomains = (len) => { // valid SSO_ALLOWED_DOMAINS list of exactly `len` characters, no 32-character run, no 12-digit run
  const items = Array.from({ length: 34 }, () => 'abcdefghij.com');
  let s = items.join(',');
  assert.ok(len >= s.length);
  items[items.length - 1] += 'x'.repeat(len - s.length);
  s = items.join(',');
  assert.equal(s.length, len);
  return s;
};
const failsAt = (values, key, code) => {
  const r = check(cfg({ values }));
  fail(r);
  const ls = errorLines(r).filter((l) => l.includes(key));
  assert.ok(ls.length > 0, `no problem line names ${key}\n${r.out}`);
  if (code) assert.ok(ls.some((l) => hasCode(l, code)), `expected ${code} on ${key}\n${r.out}`);
  assertFormat(r);
};

test('SSO_ALLOWED_DOMAINS: comma separated lower-case domains; no *, @, spaces, empty items', () => {
  okSecretOnly(check(cfg({ values: { SSO_ALLOWED_DOMAINS: 'a.com,b.example.org' } })));
  for (const v of ['*.example.com', '*', 'user@example.com', '@example.com', 'a.com, b.com', 'a.com ,b.com', 'a.com,', ',a.com', 'a.com,,b.com',
    'Example.com', 'a.com;b.com', 'a.com/b', 'localhost', '-a.com', 'a-.com']) {
    failsAt({ SSO_ALLOWED_DOMAINS: v }, 'SSO_ALLOWED_DOMAINS', 'bad-format');
  }
});

test('CENTRAL_BUS_NAME: 1 to 64 characters of letters, digits, . _ -', () => {
  ok(check(cfg({ values: { CENTRAL_BUS_NAME: 'a'.repeat(64) } })), '64 characters');
  ok(check(cfg({ values: { CENTRAL_BUS_NAME: 'A.b_c-1' } })));
  for (const v of ['a'.repeat(65), 'bus name', 'bus/name', 'bus:name', 'bus*', 'bus@name', 'bus,name', 'bús']) {
    failsAt({ CENTRAL_BUS_NAME: v }, 'CENTRAL_BUS_NAME', 'bad-format');
  }
});

test('ARN keys: the service and the resource kind are fixed', () => {
  for (const v of [`arn:aws:sqs:ap-northeast-2:${PLACEHOLDER}:alarmops-alerts`, `arn:aws:s3:ap-northeast-2:${PLACEHOLDER}:alarmops-alerts`,
    `arn:aws:sns:ap-northeast-2:${PLACEHOLDER}:alarmops/alerts`, 'arn:aws:sns:ap-northeast-2:{OTHER}:alarmops-alerts', 'alarmops-alerts', TOPIC_ARN + ':x']) {
    failsAt({ ALARM_TOPIC_ARN: v }, 'ALARM_TOPIC_ARN', 'bad-format');
  }
  for (const v of [`arn:aws:iam::${PLACEHOLDER}:user/alarmops-dlq-ops`, `arn:aws:iam::${PLACEHOLDER}:policy/alarmops-dlq-ops`,
    `arn:aws:iam::${PLACEHOLDER}:instance-profile/alarmops-dlq-ops`, `arn:aws:sts::${PLACEHOLDER}:role/alarmops-dlq-ops`,
    `arn:aws:iam::${PLACEHOLDER}:role/`, `arn:aws:iam::${PLACEHOLDER}:role`, `arn:aws:iam:ap-northeast-2:${PLACEHOLDER}:role/alarmops-dlq-ops`]) {
    failsAt({ DLQ_OPS_ROLE_ARN: v }, 'DLQ_OPS_ROLE_ARN', 'bad-format');
  }
  ok(check(cfg({ values: { DLQ_OPS_ROLE_ARN: `arn:aws:iam::${PLACEHOLDER}:role/path/to/alarmops-dlq-ops` } })), 'role with a path');
  for (const v of [`arn:aws:sns:ap-northeast-2:${PLACEHOLDER}:identity/example.com`, `arn:aws:ses:ap-northeast-2:${PLACEHOLDER}:configuration-set/example.com`,
    `arn:aws:sqs:ap-northeast-2:${PLACEHOLDER}:identity/example.com`]) {
    failsAt({ SES_IDENTITY_ARN: v, SES_FROM_ADDRESS: 'noreply@example.com' }, 'SES_IDENTITY_ARN', 'bad-format');
  }
});

// ---- value shape: control characters and length -----------------------------------------------------------------------------------
test('values: a control character or more than 512 characters is refused', () => {
  for (const v of ['a\tb', 'a\nb', 'a\rb', 'a\u0000b', 'a\u007fb']) failsAt({ CENTRAL_BUS_NAME: v }, 'CENTRAL_BUS_NAME', 'control-char');
  failsAt({ SSO_ALLOWED_DOMAINS: `a.com,\tb.com` }, 'SSO_ALLOWED_DOMAINS', 'control-char');
  okSecretOnly(check(cfg({ values: { SSO_ALLOWED_DOMAINS: longDomains(512) } })), '512 characters is allowed');
  failsAt({ SSO_ALLOWED_DOMAINS: longDomains(513) }, 'SSO_ALLOWED_DOMAINS', 'too-long');
  failsAt({ CENTRAL_BUS_NAME: 'a'.repeat(513) }, 'CENTRAL_BUS_NAME', 'too-long');
});

// ---- forbidden content on a top-level key name -------------------------------------------------------------------------------------
test('a top-level key name gets the content rules too, shown by position', () => {
  const secret = SECRET_SHAPES['github-token'];
  const r = check(cfg({ extra: { [secret]: 1 } }));
  fail(r);
  const ls = errorLines(r).filter((l) => reasonText(l).includes('top-level['));
  assert.ok(ls.some((l) => hasCode(l, 'unexpected-key')), r.out);
  assert.ok(ls.some((l) => hasCode(l, 'github-token')), `the content rule must name the key on its top-level line\n${r.out}`);
  noValue(r, secret);
  for (const [shape, code] of [['aws-access-key', 'aws-access-key'], ['email', 'email'], ['uuid', 'uuid']]) {
    const x = check(cfg({ extra: { [SECRET_SHAPES[shape]]: 1 } }));
    fail(x);
    assert.ok(errorLines(x).some((l) => reasonText(l).includes('top-level[') && hasCode(l, code)), `${shape}\n${x.out}`);
    noValue(x, SECRET_SHAPES[shape]);
  }
  const plain = check(cfg({ extra: { harmless: 1 } }));
  fail(plain);
  assert.ok(errorLines(plain).some((l) => reasonText(l).includes('top-level[') && hasCode(l, 'unexpected-key')), plain.out);
  assert.ok(!errorLines(plain).some((l) => reasonText(l).includes('top-level[') && !hasCode(l, 'unexpected-key')), 'a harmless key gets no content code');
});

// ---- directory entries other than dev.json / prod.json -------------------------------------------------------------------
test('--dir: a staging.json file next to dev.json is an unexpected entry (exit 1, reason code, no value text)', () => {
  const dir = mk();
  writeFileSync(join(dir, 'dev.json'), canon(cfg()));
  writeFileSync(join(dir, 'staging.json'), canon(cfg({ env: 'dev', values: { CENTRAL_BUS_NAME: TOKEN32 } })));
  const r = runCli(['--dir', dir]);
  fail(r);
  assert.ok(errorLines(r).some((l) => hasCode(l, 'unexpected-file')), `no unexpected-file line\n${r.out}`);
  noValue(r, TOKEN32);
  assertFormat(r);
});

test('--dir: a directory named x.json is an unexpected entry (exit 1, reason code)', () => {
  const dir = mk();
  writeFileSync(join(dir, 'dev.json'), canon(cfg()));
  mkdirSync(join(dir, 'x.json'));
  const r = runCli(['--dir', dir]);
  fail(r);
  assert.ok(errorLines(r).some((l) => hasCode(l, 'unexpected-file')), `no unexpected-file line\n${r.out}`);
  assertFormat(r);
});

// ---- #424 security: the three company-domain keys never sit in the public config file (reason secret-only-key) --------------------------
for (const [k, v] of [['SSO_ALLOWED_DOMAINS', 'example.com'], ['SES_IDENTITY_ARN', SES_ARN], ['SES_FROM_ADDRESS', 'noreply@example.com']]) {
  test(`secret-only-key: ${k} in values is refused at its position, the value is not printed; pending is fine`, () => {
    const r = check(cfg({ values: { [k]: v } }));
    fail(r, k);
    assert.ok(errorLines(r).some((l) => l.includes(`values.${k}`) && hasCode(l, 'secret-only-key')), r.out);
    assert.ok(!r.out.includes(v), 'value printed');
    ok(check(cfg()), 'all pending');
  });
}
