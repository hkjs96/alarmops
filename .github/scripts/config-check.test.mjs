// node --test .github/scripts/config-check.test.mjs
// Tests of config/production.json + config/schema.json and the checker (D-69, issue #333 PR A).
// Expected answers come from the rules of the issue, not from the checker's output.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkConfig, consoleEnv, diffWarnings, formatProblem, scanSecrets, validateSchema, CONSOLE_MANAGED } from './config-check.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const schemaPath = join(root, 'config', 'schema.json');
const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
const script = fileURLToPath(new URL('./config-check.mjs', import.meta.url));

const GOOD = () => ({
  SSO_ALLOWED_DOMAINS: 'example.com,example.co.kr',
  console: {
    CONSOLE_ORIGIN: 'https://console.example.com',
    TRUSTED_PROXY: '1',
    GOOGLE_CLIENT_ID: '1234567890-abcdefg.apps.googleusercontent.com',
    DATABASE_POOLER: 'transaction',
    BUS_ALLOWLIST_GUARD: 'false',
    AWS_PARTITION: 'aws',
    centralOutputs: 'skip',
  },
});
const keys = (cfg) => checkConfig(cfg, schema).map((p) => p.key);
const withConsole = (patch) => ({ ...GOOD(), console: { ...GOOD().console, ...patch } });

test('a correct file passes', () => {
  assert.deepEqual(checkConfig(GOOD(), schema), []);
});

test('optional console keys may be left out; required ones may not', () => {
  const c = GOOD();
  for (const k of ['DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION']) delete c.console[k];
  assert.deepEqual(checkConfig(c, schema), []);
  for (const k of ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'GOOGLE_CLIENT_ID', 'centralOutputs']) {
    const d = GOOD();
    delete d.console[k];
    assert.ok(keys(d).includes(`console.${k}`), k);
  }
  const e = GOOD();
  delete e.SSO_ALLOWED_DOMAINS;
  assert.ok(keys(e).includes('SSO_ALLOWED_DOMAINS'));
  assert.ok(keys({ SSO_ALLOWED_DOMAINS: 'example.com' }).includes('console'));
});

test('format errors name the key and say what was expected, with an example', () => {
  const cases = [
    ['SSO_ALLOWED_DOMAINS', { ...GOOD(), SSO_ALLOWED_DOMAINS: '*.example.com' }],
    ['SSO_ALLOWED_DOMAINS', { ...GOOD(), SSO_ALLOWED_DOMAINS: 'Example.com' }],
    ['SSO_ALLOWED_DOMAINS', { ...GOOD(), SSO_ALLOWED_DOMAINS: 'a@example.com' }],
    ['SSO_ALLOWED_DOMAINS', { ...GOOD(), SSO_ALLOWED_DOMAINS: '' }],
    ['console.CONSOLE_ORIGIN', withConsole({ CONSOLE_ORIGIN: 'http://console.example.com' })],
    ['console.CONSOLE_ORIGIN', withConsole({ CONSOLE_ORIGIN: 'https://console.example.com/' })],
    ['console.CONSOLE_ORIGIN', withConsole({ CONSOLE_ORIGIN: 'https://console.example.com/path' })],
    ['console.TRUSTED_PROXY', withConsole({ TRUSTED_PROXY: '2' })],
    ['console.GOOGLE_CLIENT_ID', withConsole({ GOOGLE_CLIENT_ID: 'nope' })],
    ['console.DATABASE_POOLER', withConsole({ DATABASE_POOLER: 'pgbouncer' })],
    ['console.BUS_ALLOWLIST_GUARD', withConsole({ BUS_ALLOWLIST_GUARD: 'yes' })],
    ['console.AWS_PARTITION', withConsole({ AWS_PARTITION: 'AWS' })],
    ['console.centralOutputs', withConsole({ centralOutputs: 'maybe' })],
  ];
  for (const [key, cfg] of cases) {
    const ps = checkConfig(cfg, schema).filter((p) => p.key === key);
    assert.equal(ps.length >= 1, true, `${key} should fail`);
    assert.ok(ps[0].reason && ps[0].expected && ps[0].example, `${key} needs reason, expected and example`);
  }
});

test('SSO_ALLOWED_DOMAINS has a count limit', () => {
  const many = (n) => Array.from({ length: n }, (_, i) => `d${i}.example.com`).join(',');
  assert.deepEqual(checkConfig({ ...GOOD(), SSO_ALLOWED_DOMAINS: many(10) }, schema), []);
  assert.ok(keys({ ...GOOD(), SSO_ALLOWED_DOMAINS: many(11) }).includes('SSO_ALLOWED_DOMAINS'));
});

test('values with newline, quote, dollar sign or space fail (injection into the deploy command)', () => {
  for (const bad of ['a.example.com\nb.example.com', 'a.example.com"', "a.example.com'", 'a.example.com$HOME', 'a.example.com, b.example.com', 'a.example.com `id`', 'a.example.com\\']) {
    assert.ok(keys({ ...GOOD(), SSO_ALLOWED_DOMAINS: bad }).includes('SSO_ALLOWED_DOMAINS'), JSON.stringify(bad));
    assert.ok(keys(withConsole({ CONSOLE_ORIGIN: `https://${bad}` })).includes('console.CONSOLE_ORIGIN'), JSON.stringify(bad));
  }
  // the character check is independent of the schema patterns
  const loose = JSON.parse(JSON.stringify(schema));
  loose.properties.SSO_ALLOWED_DOMAINS = { type: 'string' };
  for (const bad of ['a b', 'a\nb', 'a"b', 'a$b', "a'b"]) {
    const ps = checkConfig({ ...GOOD(), SSO_ALLOWED_DOMAINS: bad }, loose);
    assert.ok(ps.some((p) => p.key === 'SSO_ALLOWED_DOMAINS'), JSON.stringify(bad));
  }
});

test('the schema rejects names that must never come from this file', () => {
  const rejected = [
    'MOCK_API', 'E2E_ALLOW_MOCK', 'SSO_ALLOWED_EMAILS', 'SES_FROM_ADDRESS', 'SES_IDENTITY_ARN', 'SES_ANYTHING',
    // (d) keys stay in GitHub `central` variables
    'VERCEL_PROJECT_NAME', 'VERCEL_TEAM_SLUG', 'REMEDIATION_EXECUTION', 'CENTRAL_BUS_NAME', 'ALARM_TOPIC_ARN',
    'CENTRAL_DEPLOY_ROLE_ARN', 'DLQ_OPS_ROLE_ARN', 'VERCEL_OIDC_PROVIDER_ARN', 'SAM_ARTIFACT_BUCKET', 'CONSOLE_READ_ROLE_ARN',
    // (b) infrastructure outputs and (a) secrets
    'ALARM_COMMANDS_QUEUE_URL', 'AWS_ROLE_ARN', 'DATABASE_URL', 'SESSION_SECRET',
  ];
  for (const k of rejected) {
    const top = { ...GOOD(), [k]: 'x' };
    assert.ok(keys(top).includes(k), `top-level ${k}`);
    const nested = withConsole({ [k]: 'x' });
    assert.ok(keys(nested).includes(`console.${k}`), `console.${k}`);
  }
  const doc = JSON.parse(readFileSync(schemaPath, 'utf8'));
  const names = [...Object.keys(doc.properties), ...Object.keys(doc.properties.console.properties)];
  for (const k of rejected) assert.ok(!names.includes(k), `schema must not list ${k}`);
  assert.equal(doc.additionalProperties, false);
  assert.equal(doc.properties.console.additionalProperties, false);
});

test('an unknown key gets a typo hint', () => {
  const c = GOOD();
  c.SSO_ALLOWED_DOMAIN = 'example.com';
  delete c.SSO_ALLOWED_DOMAINS;
  const p = checkConfig(c, schema).find((x) => x.key === 'SSO_ALLOWED_DOMAIN');
  assert.ok(p, 'unknown key reported');
  assert.match(p.reason, /SSO_ALLOWED_DOMAINS/);
  const q = checkConfig({ ...GOOD(), zzzzzzzzzz: 'x' }, schema).find((x) => x.key === 'zzzzzzzzzz');
  assert.match(q.reason, /SSO_ALLOWED_DOMAINS/); // lists the allowed keys when nothing is close
});

test('names that belong elsewhere say where to change them', () => {
  const p = checkConfig({ ...GOOD(), SES_FROM_ADDRESS: 'x' }, schema).find((x) => x.key === 'SES_FROM_ADDRESS');
  assert.match(p.reason, /central|중앙/);
  const m = checkConfig({ ...GOOD(), MOCK_API: '1' }, schema).find((x) => x.key === 'MOCK_API');
  assert.match(m.reason, /MOCK|mock|목/);
});

test('secret scan: key names (NFKC normalised)', () => {
  for (const k of ['API_SECRET', 'GH_TOKEN', 'DB_PASSWORD', 'DB_PASSWD', 'SIGNING_KEY', 'AWS_CREDENTIALS', 'OAUTH_X', 'x_private_y', 'ＳＥＣＲＥＴ']) {
    assert.ok(scanSecrets({ [k]: 'ok' }).some((p) => p.key === k), k);
  }
  assert.deepEqual(scanSecrets(GOOD()), []);
});

test('secret scan: value shapes (NFKC normalised) and personal mail domains', () => {
  const bad = [
    'AKIAABCDEFGHIJKLMNOP', 'ASIAABCDEFGHIJKLMNOP', '-----BEGIN PRIVATE', 'eyJhbGciOiJIUzI1NiJ9.x', 'ghp_abcdefghijklmnop',
    'github_pat_abcdefghijkl', 'xoxb-1234-5678', 'xoxa-1', 'xoxp-1', 'xapp-1-abc', 'sk-abcdefghijklmnop',
    'postgres://user:pass@host/db', 'https://user:pw@example.com',
    'ＡＫＩＡＡＢＣＤＥＦＧＨＩＪＫＬＭＮ', // fullwidth AKIA...
    'gmail.com', 'user@naver.com', 'example.com,hanmail.net', 'daum.net', 'outlook.com', 'x.gmail.com',
  ];
  for (const v of bad) assert.ok(scanSecrets({ SOME_NAME: v }).some((p) => p.key === 'SOME_NAME'), v);
  for (const ok of ['example.com', 'disk-store.example.com', 'https://console.example.com', 'task-force.example.co.kr', 'gmail.example.com']) {
    assert.deepEqual(scanSecrets({ SOME_NAME: ok }), [], ok);
  }
  for (const [k, v] of [['SSO_ALLOWED_DOMAINS', 'gmail.com'], ['SSO_ALLOWED_DOMAINS', 'example.com,naver.com']]) {
    assert.ok(keys({ ...GOOD(), [k]: v }).includes(k), v);
  }
});

test('failure messages never contain the value', () => {
  const S = 'sentinelXq9';
  const bads = [
    { ...GOOD(), SSO_ALLOWED_DOMAINS: `${S}!bad value` },
    { ...GOOD(), SSO_ALLOWED_DOMAINS: `${S}@gmail.com` },
    withConsole({ CONSOLE_ORIGIN: `https://${S}:pw@x.com` }),
    withConsole({ GOOGLE_CLIENT_ID: `AKIA${S}ABCDEFGHIJ` }),
    { ...GOOD(), SECRET_aaa: S },
    { ...GOOD(), SSO_ALLOWED_DOMAINS: `${S}\n"$x'` },
  ];
  for (const cfg of bads) {
    const ps = checkConfig(cfg, schema);
    assert.ok(ps.length > 0);
    for (const p of ps) {
      const text = formatProblem('config/production.json', p);
      assert.ok(!text.includes(S), text); // a key name may appear, a value may not
      assert.match(text, /config\/production\.json/);
      assert.ok(text.includes(p.key));
    }
  }
});

test('placeholder values are reported as placeholders', () => {
  const p = checkConfig(withConsole({ CONSOLE_ORIGIN: 'CHANGE_ME' }), schema).find((x) => x.key === 'console.CONSOLE_ORIGIN');
  assert.match(p.reason, /자리표시자|placeholder/i);
});

test('config/production.json fails closed on its placeholders, and on nothing else', () => {
  const cfg = JSON.parse(readFileSync(join(root, 'config', 'production.json'), 'utf8'));
  const ps = checkConfig(cfg, schema);
  for (const p of ps) assert.match(p.reason, /자리표시자|placeholder/i, `${p.key}: ${p.reason}`);
  // placeholders exist until a person fills the real values in the PR
  assert.ok(ps.length > 0 || process.env.CONFIG_FILLED === '1', 'production.json still has placeholders (people fill them in the PR)');
  assert.equal(cfg.console.centralOutputs, 'skip');
  assert.equal(cfg.console.TRUSTED_PROXY, '1');
});

test('the schema file: closed objects, a pattern or enum on every string key, descriptions', () => {
  assert.equal(schema.type, 'object');
  const all = [schema.properties, schema.properties.console.properties];
  for (const props of all) {
    for (const [k, def] of Object.entries(props)) {
      if (def.type === 'object') continue;
      assert.equal(def.type, 'string', k);
      assert.ok(def.pattern || def.enum, `${k} has pattern or enum`);
      assert.ok(def.description && def.description.length > 20, `${k} has a description`);
      assert.ok(def.examples?.length >= 1, `${k} has an example`);
    }
  }
  assert.ok(schema.properties.SSO_ALLOWED_DOMAINS.pattern);
});

test('schema validator fails closed on keywords it does not implement', () => {
  assert.throws(() => validateSchema({ type: 'object', oneOf: [] }, {}), /oneOf/);
  assert.deepEqual(validateSchema({ type: 'string', pattern: '^a$' }, 'a'), []);
  assert.equal(validateSchema({ type: 'string', pattern: '^a$' }, 'b').length, 1);
  assert.equal(validateSchema({ type: 'string' }, 5).length, 1);
});

test('consoleEnv: the names passed to the console, values from the file, no centralOutputs', () => {
  assert.deepEqual(consoleEnv(GOOD()), {
    SSO_ALLOWED_DOMAINS: 'example.com,example.co.kr',
    CONSOLE_ORIGIN: 'https://console.example.com',
    TRUSTED_PROXY: '1',
    GOOGLE_CLIENT_ID: '1234567890-abcdefg.apps.googleusercontent.com',
    DATABASE_POOLER: 'transaction',
    BUS_ALLOWLIST_GUARD: 'false',
    AWS_PARTITION: 'aws',
  });
  assert.deepEqual([...CONSOLE_MANAGED].sort(), ['AWS_PARTITION', 'BUS_ALLOWLIST_GUARD', 'CONSOLE_ORIGIN', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'TRUSTED_PROXY']);
  const c = GOOD();
  delete c.console.AWS_PARTITION;
  assert.ok(!('AWS_PARTITION' in consoleEnv(c)));
});

test('diff against main: added domains and centralOutputs changes are warned about', () => {
  const base = GOOD();
  const head = { ...GOOD(), SSO_ALLOWED_DOMAINS: 'example.com,example.co.kr,new.example.org' };
  const w = diffWarnings(base, head);
  assert.equal(w.length, 1);
  assert.match(w[0], /new\.example\.org/);
  assert.deepEqual(diffWarnings(base, base), []);
  assert.deepEqual(diffWarnings(base, { ...GOOD(), SSO_ALLOWED_DOMAINS: 'example.com' }), []); // narrowing is not a warning
  const w2 = diffWarnings(base, withConsole({ centralOutputs: 'required' }));
  assert.equal(w2.length, 1);
  assert.match(w2[0], /centralOutputs/);
  assert.match(w2[0], /skip/);
  assert.match(w2[0], /required/);
  assert.ok(diffWarnings(null, GOOD()).length >= 1); // no file on main: every domain is new
});

function cli(args, input) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', input });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
function tmpConfig(cfg) {
  const f = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'production.json');
  writeFileSync(f, JSON.stringify(cfg));
  return f;
}

test('cli check: ok exits 0; a bad file exits 1 with path, key and reason, never the value', () => {
  const good = cli(['check', tmpConfig(GOOD()), '--schema', schemaPath]);
  assert.equal(good.status, 0, good.err);
  const f = tmpConfig({ ...GOOD(), SSO_ALLOWED_DOMAINS: 'sentinelZ7 bad' });
  const bad = cli(['check', f, '--schema', schemaPath]);
  assert.equal(bad.status, 1);
  const all = bad.out + bad.err;
  assert.ok(all.includes(f) && all.includes('SSO_ALLOWED_DOMAINS'));
  assert.ok(!all.includes('sentinelZ7'));
  assert.match(all, /::error file=/);
});

test('cli check: not JSON and a missing file exit 1', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'cfg-')), 'production.json');
  writeFileSync(f, '{ not json');
  assert.equal(cli(['check', f, '--schema', schemaPath]).status, 1);
  assert.equal(cli(['check', f + '.missing', '--schema', schemaPath]).status, 1);
});

test('cli get SSO_ALLOWED_DOMAINS validates first, prints the value only; other keys are refused', () => {
  const ok = cli(['get', 'SSO_ALLOWED_DOMAINS', tmpConfig(GOOD()), '--schema', schemaPath]);
  assert.equal(ok.status, 0, ok.err);
  assert.equal(ok.out.trim(), 'example.com,example.co.kr');
  assert.equal(cli(['get', 'SSO_ALLOWED_DOMAINS', tmpConfig({ ...GOOD(), SSO_ALLOWED_DOMAINS: 'gmail.com' }), '--schema', schemaPath]).status, 1);
  assert.equal(cli(['get', 'CONSOLE_ORIGIN', tmpConfig(GOOD()), '--schema', schemaPath]).status, 2);
});

test('cli summary: markdown warnings from two files; "-" as the base means no file on main', () => {
  const head = tmpConfig({ ...GOOD(), SSO_ALLOWED_DOMAINS: 'example.com,new.example.org' });
  const r = cli(['summary', tmpConfig(GOOD()), head]);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /new\.example\.org/);
  const none = cli(['summary', '-', head]);
  assert.equal(none.status, 0);
  assert.match(none.out, /example\.com/);
  assert.equal(cli(['summary', tmpConfig(GOOD()), tmpConfig(GOOD())]).out.trim(), '');
});
