// node --test .github/scripts/check-config.test.mjs
// Tests for .github/scripts/check-config.mjs (config files as code, D-69, issue #333). Written from the acceptance
// criteria, before the implementation: expected answers are not taken from the checker's output.
// Class letters (CONFIG-VARIABLES.md): a = secret, b = infrastructure output, c = setting kept in config/<env>.json,
// d = trust / permission value that stays in the GitHub environment only.
// Scope of the checker output asserted here: the line format, the exit code, the reason codes the criteria name
// (not-config-key, forbidden-key, unknown-key, not-canonical, invalid-json, no-config-files, account-id, high-entropy),
// and that the injected value text never appears in stdout or stderr.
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
  'sso-address': 'https://d-1234abcd.awsapps.com/start',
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
const errorLines = (r) => lines(r).filter((l) => l.startsWith('::error::config-check '));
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
  const all = check(cfg({ values: { ...VALID } }));
  ok(all, 'all 13 values');
  assert.ok(lines(all).includes('config-check ok dev.json values=13 pending=0 off=0'), all.out);
  assertFormat(all);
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
for (const [label, v] of [['empty string', ''], ['spaces only', '   '], ['leading space', ' 1'], ['trailing space', '1 '], ['number', 1], ['boolean', true],
  ['null', null], ['array', ['1']], ['object', { a: 1 }]]) {
  test(`value ${label} fails and names the key and a reason`, () => {
    const r = check(cfg({ values: { TRUSTED_PROXY: v } }));
    fail(r);
    const e = errorLines(r).filter((l) => l.includes('TRUSTED_PROXY'));
    assert.ok(e.length >= 1, r.out);
    assert.match(e[0], /[a-z]+(-[a-z]+)+/, 'a reason code is printed');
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
for (const [label, shape] of Object.entries(SECRET_SHAPES)) {
  test(`forbidden shape ${label}: fails as a value, as a key name and as a pending item, never printed`, () => {
    // value position
    let r = check(cfg({ values: { CENTRAL_BUS_NAME: shape } }));
    fail(r, 'value');
    noValue(r, shape);
    assert.ok(errorLines(r).some((l) => l.includes('CENTRAL_BUS_NAME')), r.out);
    if (label === 'account-id') assert.match(r.out, /account-id/);
    if (label === 'high-entropy') assert.match(r.out, /high-entropy/);
    assertFormat(r);
    // key name position
    r = check(cfg({ values: { [shape]: 'x' } }));
    fail(r, 'key name');
    noValue(r, shape);
    assert.match(r.out, /values\[\d+\]/);
    assertFormat(r);
    // pending item position
    const c = cfg(); c.pending.push(shape);
    r = check(c);
    fail(r, 'pending item');
    noValue(r, shape);
    assert.match(r.out, /pending\[\d+\]/);
    assertFormat(r);
  });
}

test('role-address e-mail is allowed in SES_FROM_ADDRESS, other addresses are not', () => {
  ok(check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'noreply@example.com' } })));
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

test('a GOOGLE_CLIENT_ID off by one character is not exempt', () => {
  const [num, rest] = GOOGLE_ID.split('-');
  const bad = [
    `${num.slice(1)}-${rest}`,                                  // 11 digits
    `${num}-${rest.slice(1)}`,                                  // 31 chars
    `${num}-a${rest}`,                                          // 33 chars
    `${num}_${rest}`,                                           // wrong separator
    GOOGLE_ID.replace('.apps.googleusercontent.com', '.apps.googleusercontent.co'),
    GOOGLE_ID.replace('.apps.', '.app.'),
    `x${GOOGLE_ID}`,
    `${GOOGLE_ID}x`,
    `${num}-${'a'.repeat(32)}.apps.googleusercontent.com`.replace('a'.repeat(32), '!' + 'a'.repeat(31)),
  ];
  for (const v of bad) {
    const r = check(cfg({ values: { GOOGLE_CLIENT_ID: v } }));
    fail(r, v);
    noValue(r, v);
  }
});

// ---- ARN keys and the account placeholder --------------------------------------------------------------------------------
test('SES_IDENTITY_ARN, ALARM_TOPIC_ARN, DLQ_OPS_ROLE_ARN: placeholder passes, a real 12-digit account fails', () => {
  ok(check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'noreply@example.com', ALARM_TOPIC_ARN: TOPIC_ARN, DLQ_OPS_ROLE_ARN: DLQ_ARN } })));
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
  ok(check(cfg({ values: { SES_IDENTITY_ARN: SES_ARN, SES_FROM_ADDRESS: 'noreply@mail.example.com' } })), 'sub-domain of the identity');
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
  assert.match(r.out, /invalid-json/);
  assert.match(r.out, /\d+/);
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
