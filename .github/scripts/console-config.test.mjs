// node --test .github/scripts/console-config.test.mjs
// Tests for .github/scripts/console-config.mjs (config/<env>.json -> the five console settings in the Vercel production
// environment, D-69, issue #412). Written from the acceptance criteria, before the implementation: expected answers are
// not taken from the script's output.
//
// How the script is driven: it is started as a child process (`node --import <fake> console-config.mjs --config <file>`) with
// VERCEL_TOKEN, VERCEL_ORG_ID and VERCEL_PROJECT_ID in the environment. The preload replaces globalThis.fetch by a stateful
// fake of the Vercel env API (list, create, update, delete, read one entry decrypted) and writes every request to a log file
// outside the working directory. The script must therefore use the global fetch. Routes the fake knows:
//   GET    /vN/projects/<id>/env                list  -> { envs: [...] }   (values are ciphertext, never the real value)
//   POST   /vN/projects/<id>/env                create one entry from the JSON body
//   PATCH  /vN/projects/<id>/env/<envId>        update
//   DELETE /vN/projects/<id>/env/<envId>        delete
//   GET    /v1/projects/<id>/env/<envId>        one entry with the real value (the read-back)
// Output lines fixed by these tests (the implementation must print them, no value ever):
//   console-config <KEY> source=config applied   and   console-config <KEY> match       (one line each, per config key)
//   console-config <KEY> source=pending untouched
//   console-config <KEY> source=off removed      or   console-config <KEY> source=off absent
//   ::error::console-config <KEY> mismatch
//   ::error::console-config <KEY|where> <code>   with code one of ERROR_CODES (config-var-only-key, unsafe-char, schema-invalid,
//                                                existing-secret-type, shared-target, duplicate-entry, api-error, missing-setting)
//   console-config <NAME> missing-setting        NAME = the missing environment variable
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(ROOT, '.github/scripts/console-config.mjs');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const mod = await import(pathToFileURL(SCRIPT).href).catch(() => ({}));

// ---- fixed sets (from the criteria) --------------------------------------------------------------------------------
const FIVE = ['TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION'];
const HUMAN = ['CONSOLE_ORIGIN', 'SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS'];
const C_KEYS = ['CONSOLE_ORIGIN', 'TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'SSO_ALLOWED_DOMAINS', 'BUS_ALLOWLIST_GUARD',
  'AWS_PARTITION', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS', 'ALARM_TOPIC_ARN', 'CENTRAL_BUS_NAME', 'DLQ_OPS_ROLE_ARN', 'REMEDIATION_EXECUTION'];
const OTHER_ENTRIES = ['DATABASE_URL', 'SESSION_SECRET', 'AWS_ROLE_ARN', 'ALARM_COMMANDS_QUEUE_URL']; // class a and b keys

// ---- fake values (assembled at run time) ---------------------------------------------------------------------------
const ACC = ['1234', '5678', '9012'].join('');
const GOOGLE_ID = `${ACC}-${['a1b2c3d4', 'e5f6a7b8', 'c9d0e1f2', 'a3b4c5d6'].join('')}.apps.googleusercontent.com`;
const PH = '{CENTRAL_ACCOUNT_ID}';
const VALUES = { TRUSTED_PROXY: '1', DATABASE_POOLER: 'transaction', GOOGLE_CLIENT_ID: GOOGLE_ID, BUS_ALLOWLIST_GUARD: 'true', AWS_PARTITION: 'aws' };
const HUMAN_VALUES = {
  CONSOLE_ORIGIN: 'https://console.example.com',
  SSO_ALLOWED_DOMAINS: 'example.com',
  SES_IDENTITY_ARN: `arn:aws:ses:ap-northeast-2:${PH}:identity/example.com`,
  SES_FROM_ADDRESS: 'noreply@example.com',
};
const TOKEN = 'sentinel-token-7QzK2mP9';
const ORG = 'team_sentinel7QzK2mP9';
const PROJECT = 'prj_sentinel7QzK2mP9';
const WRONG = 'wrong-readback-Q7z';
const HUMAN_SENTINEL = (k) => `human-sentinel-${k}-Z9`;
const OLD = (k) => `oldvalue-${k}-Z9`;

// ---- the fake fetch (preload) --------------------------------------------------------------------------------------
const FAKE = `
import { appendFileSync } from 'node:fs';
const cfg = JSON.parse(process.env.FAKE_CFG);
let envs = cfg.envs.map((e) => ({ ...e }));
let created = 0;
let writes = 0;
const log = (o) => appendFileSync(process.env.FAKE_LOG, JSON.stringify(o) + '\\n');
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
  const method = String(init.method || (typeof input === 'object' && input.method) || 'GET').toUpperCase();
  let body = null;
  if (init.body != null) { try { body = JSON.parse(String(init.body)); } catch { body = { __raw: true }; } }
  log({ method, host: url.host, path: url.pathname, query: url.search, body });
  const m = /^\\/v\\d+\\/projects\\/([^/]+)\\/env(?:\\/([^/]+))?$/.exec(url.pathname);
  if (url.host !== 'api.vercel.com' || !m || m[1] !== cfg.projectId) return json(404, { error: { code: 'not_found' } });
  const id = m[2];
  // a team token only works with ?teamId=<team>; without it Vercel answers 403 (cfg.requireTeam = the expected team id)
  if (cfg.requireTeam && url.searchParams.get('teamId') !== cfg.requireTeam) return json(403, { error: { code: 'forbidden' } });
  if (method === 'GET' && !id) {
    if (cfg.failList) return json(500, { error: { code: 'internal_server_error' } });
    const all = envs.map((e) => ({ ...e, value: 'ciphertext-' + e.id }));
    if (cfg.pageSize) {
      // pages of pageSize entries; pagination.next is the start index of the next page (sent back as ?until=); endlessPages never ends
      const from = Number(url.searchParams.get('until') || 0);
      const next = from + cfg.pageSize < all.length || cfg.endlessPages ? from + cfg.pageSize : null;
      return json(200, { envs: all.slice(from, from + cfg.pageSize), pagination: { count: cfg.pageSize, next } });
    }
    return json(200, { envs: all });
  }
  if (method === 'GET') {
    const e = envs.find((x) => x.id === id);
    if (!e) return json(404, { error: { code: 'not_found' } });
    return json(200, { ...e, value: (cfg.mismatch && cfg.mismatch[e.key]) ?? e.value });
  }
  if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
    writes += 1;
    if (cfg.failWriteN === writes) return json(cfg.failWriteStatus || 500, { error: { code: 'write_failed' } });
    if (method === 'POST') {
      const e = { id: 'env_new_' + (++created), key: body.key, value: body.value, type: body.type, target: body.target };
      envs.push(e);
      return json(200, { created: { ...e, value: 'ciphertext-' + e.id }, failed: [], ...e, value: 'ciphertext-' + e.id });
    }
    const e = envs.find((x) => x.id === id);
    if (!e) return json(404, { error: { code: 'not_found' } });
    if (method === 'DELETE' && cfg.ignoreDelete) return json(200, { id }); // says OK but keeps the entry
    if (method === 'DELETE') { envs = envs.filter((x) => x.id !== id); return json(200, { id }); }
    for (const k of ['value', 'type', 'target']) if (body && k in body) e[k] = body[k];
    return json(200, { ...e, value: 'ciphertext-' + e.id });
  }
  return json(405, { error: { code: 'method_not_allowed' } });
};
`;

const scratch = mkdtempSync(join(tmpdir(), 'console-config-test-'));
const preload = join(scratch, 'fake-fetch.mjs');
writeFileSync(preload, FAKE);
test.after(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;

// ---- builders --------------------------------------------------------------------------------------------------------
const entry = (key, o = {}) => ({ id: o.id ?? `env_${key}`, key, type: o.type ?? 'encrypted', target: o.target ?? ['production'], value: o.value ?? OLD(key) });
/** The Vercel project as the fake starts: an entry for each of the five keys, the four human keys and four a/b keys. */
function baseEnvs({ omit = [] } = {}) {
  return [
    ...FIVE.filter((k) => !omit.includes(k)).map((k) => entry(k)),
    ...HUMAN.map((k) => entry(k, { id: `env_human_${k}`, value: HUMAN_SENTINEL(k) })),
    ...OTHER_ENTRIES.map((k) => entry(k, { id: `env_other_${k}`, type: 'sensitive', value: HUMAN_SENTINEL(k) })),
  ];
}
const OTHER_IDS = [...HUMAN.map((k) => `env_human_${k}`), ...OTHER_ENTRIES.map((k) => `env_other_${k}`)];

/** state: { values: {KEY: value}, off: [KEY] }; every other key of the 13 is pending. Canonical JSON, as check-config wants. */
function configText({ values = {}, off = [] } = {}) {
  const pending = C_KEYS.filter((k) => !(k in values) && !off.includes(k));
  return JSON.stringify({ version: 1, env: 'dev', values, pending, off }, null, 2) + '\n';
}

/** Runs the script once. Returns the child result plus the logged requests. Asserts what must hold in every run. */
function run({ values, off, text, envs = baseEnvs(), fake = {}, env = {}, args } = {}) {
  const dir = join(scratch, `run-${++counter}`);
  const cwd = join(dir, 'cwd');
  mkdirSync(cwd, { recursive: true });
  const configFile = join(dir, 'dev.json');
  writeFileSync(configFile, text ?? configText({ values, off }));
  const logFile = join(dir, 'requests.log');
  writeFileSync(logFile, '');
  const childEnv = {
    PATH: process.env.PATH,
    VERCEL_TOKEN: TOKEN,
    VERCEL_ORG_ID: ORG,
    VERCEL_PROJECT_ID: PROJECT,
    FAKE_CFG: JSON.stringify({ projectId: PROJECT, envs, ...fake }),
    FAKE_LOG: logFile,
    ...env,
  };
  for (const k of Object.keys(childEnv)) if (childEnv[k] === undefined) delete childEnv[k];
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, SCRIPT, ...(args ?? ['--config', configFile])], { cwd, encoding: 'utf8', env: childEnv, timeout: 30000 });
  const reqs = readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const out = `${r.stdout}${r.stderr}`;
  const result = { status: r.status, stdout: r.stdout, stderr: r.stderr, out, reqs, cwd, configFile };

  // every run: nothing written into the working directory
  assert.deepEqual(readdirSync(cwd), [], 'console-config created a file in the working directory');
  // every run: no secret-ish text in stdout / stderr
  const forbidden = [TOKEN, PROJECT, WRONG, ...Object.values(VALUES).filter((v) => v.length >= 3), ...HUMAN.map(HUMAN_SENTINEL), ...OTHER_ENTRIES.map(HUMAN_SENTINEL),
    ...FIVE.map(OLD), ...Object.values(HUMAN_VALUES).filter((v) => v.length >= 3).map((v) => v), 'leakcheckZ9'];
  for (const f of forbidden) {
    // HUMAN_VALUES may be quoted in the config on purpose (config-var-only-key tests); the script must still not print them
    assert.ok(!out.includes(f), `output contains a value that must never be printed (${f.slice(0, 8)}...)`);
  }
  assert.ok(!/ciphertext-/.test(out), 'output contains a listed (encrypted) value');
  // every run: host, decrypt query, write bodies
  for (const q of reqs) {
    assert.equal(q.host, 'api.vercel.com');
    assert.ok(!/decrypt/i.test(q.query), `decrypt query used: ${q.method} ${q.path}`);
    if (q.method === 'POST' || q.method === 'PATCH') {
      assert.equal(q.body?.type, 'encrypted', `${q.method} body type`);
      assert.deepEqual(q.body?.target, ['production'], `${q.method} body target`);
    }
  }
  // every run: writes and read-backs never touch an entry that is not one of the five keys
  for (const q of writesAndReads(reqs)) {
    const id = q.path.split('/').pop();
    assert.ok(!OTHER_IDS.includes(id), `${q.method} reached an entry that is not one of the five keys: ${id}`);
    if (q.method === 'POST') assert.ok(FIVE.includes(q.body?.key), 'POST for a key outside the five');
  }
  return result;
}
const isWrite = (q) => q.method === 'POST' || q.method === 'PATCH' || q.method === 'DELETE';
const isList = (q) => q.method === 'GET' && /\/env$/.test(q.path);
const writesOf = (reqs) => reqs.filter(isWrite);
const readsOf = (reqs) => reqs.filter((q) => q.method === 'GET' && !isList(q));
const writesAndReads = (reqs) => reqs.filter((q) => isWrite(q) || (q.method === 'GET' && !isList(q)));
const idOf = (q) => q.path.split('/').pop();
const line = (key, rest) => new RegExp(`(^|\\n)(::error::)?console-config ${key} ${rest}(\\s|$)`);

// ---- the five keys -----------------------------------------------------------------------------------------------------
test('CONSOLE_KEYS is exactly the five settings, in this order', () => {
  assert.deepEqual(mod.CONSOLE_KEYS, FIVE);
});

test('all five from config: PATCH on the five entries only, encrypted, production only, read back, "source=config applied" + "match" per key', () => {
  const r = run({ values: VALUES });
  assert.equal(r.status, 0, r.out);
  const w = writesOf(r.reqs);
  assert.equal(w.length, 5);
  for (const k of FIVE) {
    const q = w.find((x) => x.method === 'PATCH' && idOf(x) === `env_${k}`);
    assert.ok(q, `no PATCH for ${k}`);
    assert.equal(q.body.value, VALUES[k]);
    assert.match(r.out, line(k, 'source=config applied'));
    assert.match(r.out, line(k, 'match'));
    const back = r.reqs.filter((x) => x.method === 'GET' && x.path === `/v1/projects/${PROJECT}/env/env_${k}`);
    assert.equal(back.length, 1, `read-back of ${k}`);
  }
  // the entries of the four human keys and of the a/b keys: zero requests of any kind that name their id
  for (const id of OTHER_IDS) assert.equal(r.reqs.filter((q) => q.path.endsWith(`/${id}`)).length, 0, id);
});

test('a key without a production entry is created with POST (key, encrypted, ["production"]) and read back by the new id', () => {
  const r = run({ values: VALUES, envs: baseEnvs({ omit: ['AWS_PARTITION'] }) });
  assert.equal(r.status, 0, r.out);
  const posts = r.reqs.filter((q) => q.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].body.key, 'AWS_PARTITION');
  assert.equal(posts[0].body.value, VALUES.AWS_PARTITION);
  assert.equal(readsOf(r.reqs).length, 5);
  assert.match(r.out, line('AWS_PARTITION', 'source=config applied'));
  assert.match(r.out, line('AWS_PARTITION', 'match'));
});

test('requests are api.vercel.com only, even when the project list is long and the config is all pending', () => {
  const r = run({ values: {} });
  assert.equal(r.status, 0, r.out);
  assert.ok(r.reqs.every((q) => q.host === 'api.vercel.com'));
});

// ---- pending and off ---------------------------------------------------------------------------------------------------
test('pending key: no write and no read-back for it, prints "source=pending untouched"', () => {
  const r = run({ values: { TRUSTED_PROXY: '1', DATABASE_POOLER: 'transaction' } }); // the other three are pending
  assert.equal(r.status, 0, r.out);
  for (const k of ['GOOGLE_CLIENT_ID', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION']) {
    assert.match(r.out, line(k, 'source=pending untouched'));
    assert.equal(r.reqs.filter((q) => q.path.endsWith(`/env_${k}`) || q.body?.key === k).length, 0, k);
  }
  assert.equal(writesOf(r.reqs).length, 2);
});

test('all pending: no write, no read-back at all', () => {
  const r = run({ values: {} });
  assert.equal(r.status, 0, r.out);
  for (const k of FIVE) assert.match(r.out, line(k, 'source=pending untouched'));
  assert.equal(writesAndReads(r.reqs).length, 0);
});

test('off key with a production entry: DELETE that entry and print "source=off removed"', () => {
  const r = run({ values: { TRUSTED_PROXY: '1' }, off: ['DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION'] });
  assert.equal(r.status, 0, r.out);
  for (const k of ['DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION']) {
    const d = r.reqs.filter((q) => q.method === 'DELETE' && idOf(q) === `env_${k}`);
    assert.equal(d.length, 1, k);
    assert.match(r.out, line(k, 'source=off removed'));
  }
  assert.equal(r.reqs.filter((q) => q.method === 'DELETE').length, 3);
});

test('off key without a production entry: no request for it and "source=off absent"', () => {
  const r = run({ values: { TRUSTED_PROXY: '1' }, off: ['DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION'], envs: baseEnvs({ omit: ['DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION'] }) });
  assert.equal(r.status, 0, r.out);
  for (const k of ['DATABASE_POOLER', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION']) {
    assert.match(r.out, line(k, 'source=off absent'));
    assert.equal(r.reqs.filter((q) => q.path.endsWith(`/env_${k}`) || q.body?.key === k).length, 0, k);
  }
  assert.equal(r.reqs.filter((q) => q.method === 'DELETE').length, 0);
});

// ---- keys that only the GitHub variables / the person own ---------------------------------------------------------------
for (const [name, values] of [
  ['CONSOLE_ORIGIN', { CONSOLE_ORIGIN: HUMAN_VALUES.CONSOLE_ORIGIN }],
  ['SSO_ALLOWED_DOMAINS', { SSO_ALLOWED_DOMAINS: HUMAN_VALUES.SSO_ALLOWED_DOMAINS }],
  ['SES_IDENTITY_ARN (with its pair)', { SES_IDENTITY_ARN: HUMAN_VALUES.SES_IDENTITY_ARN, SES_FROM_ADDRESS: HUMAN_VALUES.SES_FROM_ADDRESS }],
]) {
  test(`${name} in values: config-var-only-key, exit 1, no Vercel request at all`, () => {
    const r = run({ values: { ...VALUES, ...values } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /::error::console-config \S+ config-var-only-key/);
    assert.equal(r.reqs.length, 0);
  });
}

// ---- entries that must not be touched ----------------------------------------------------------------------------------
const withBad = (bad) => {
  // the bad key is the LAST of the five: nothing may be written for the keys before it either
  const envs = baseEnvs({ omit: ['AWS_PARTITION'] });
  envs.push(...bad);
  return envs;
};
for (const type of ['sensitive', 'secret']) {
  test(`existing production entry of type ${type}: existing-secret-type, exit 1, zero writes`, () => {
    const r = run({ values: VALUES, envs: withBad([entry('AWS_PARTITION', { type })]) });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /::error::console-config \S+ existing-secret-type/);
    assert.equal(writesOf(r.reqs).length, 0);
  });
}
for (const target of [['production', 'preview'], ['production', 'preview', 'development'], ['production', 'development']]) {
  test(`existing entry shared with ${target.join('+')}: shared-target, exit 1, zero writes`, () => {
    const r = run({ values: VALUES, envs: withBad([entry('AWS_PARTITION', { target })]) });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /::error::console-config \S+ shared-target/);
    assert.equal(writesOf(r.reqs).length, 0);
  });
}
test('two production entries for one key: duplicate-entry, exit 1, zero writes', () => {
  const r = run({ values: VALUES, envs: withBad([entry('AWS_PARTITION', { id: 'env_dup_1' }), entry('AWS_PARTITION', { id: 'env_dup_2' })]) });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::console-config \S+ duplicate-entry/);
  assert.equal(writesOf(r.reqs).length, 0);
});

// ---- API failures --------------------------------------------------------------------------------------------------------
test('the third write answers HTTP 500: api-error, exit 1, no request after it', () => {
  const r = run({ values: VALUES, fake: { failWriteN: 3 } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::console-config \S+ api-error/);
  const writeIdx = r.reqs.map((q, i) => (isWrite(q) ? i : -1)).filter((i) => i >= 0);
  assert.equal(writeIdx.length, 3, 'exactly three writes were sent');
  assert.equal(writeIdx[2], r.reqs.length - 1, 'a request was sent after the failed write');
});

test('the list request fails: exit 1 with api-error and zero writes', () => {
  const r = run({ values: VALUES, fake: { failList: true } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::console-config \S+ api-error/);
  assert.equal(writesOf(r.reqs).length, 0);
});

// ---- read-back ------------------------------------------------------------------------------------------------------------
test('read-back differs from the config: ::error::console-config <KEY> mismatch, exit 1, the wrong value is not printed', () => {
  const r = run({ values: VALUES, fake: { mismatch: { GOOGLE_CLIENT_ID: WRONG } } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /(^|\n)::error::console-config GOOGLE_CLIENT_ID mismatch(\s|$)/);
  assert.doesNotMatch(r.out, line('GOOGLE_CLIENT_ID', 'match'));
});

// ---- value safety ---------------------------------------------------------------------------------------------------------
const UNSAFE = ['leakcheckZ9 x', 'leakcheckZ9"x', "leakcheckZ9'x", 'leakcheckZ9\\x', 'leakcheckZ9=x', 'leakcheckZ9\u0001x', 'leakcheckZ9\tx', 'leakcheckZ9\nx'];
for (const bad of UNSAFE) {
  test(`unsafe value ${JSON.stringify(bad).replace('leakcheckZ9', '...')}: unsafe-char before schema-invalid, exit 1, no request`, () => {
    const r = run({ values: { ...VALUES, DATABASE_POOLER: bad } });
    assert.equal(r.status, 1, r.out);
    const u = r.out.indexOf('unsafe-char');
    assert.ok(u >= 0, r.out);
    assert.match(r.out, /::error::console-config \S+ unsafe-char/);
    const s = r.out.indexOf('schema-invalid');
    assert.ok(s === -1 || u < s, 'schema-invalid came before unsafe-char');
    assert.equal(r.reqs.length, 0);
  });
}
test('a value that is only the wrong shape is schema-invalid, exit 1, no request', () => {
  const r = run({ values: { ...VALUES, DATABASE_POOLER: 'bogus' } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::console-config \S+ schema-invalid/);
  assert.doesNotMatch(r.out, /unsafe-char/);
  assert.equal(r.reqs.length, 0);
});

// ---- missing settings -----------------------------------------------------------------------------------------------------
for (const name of ['VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID']) {
  test(`${name} missing: "console-config ${name} missing-setting", exit 1, no request`, () => {
    const r = run({ values: VALUES, env: { [name]: undefined } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, new RegExp(`console-config ${name} missing-setting`));
    assert.equal(r.reqs.length, 0);
  });
}

// ---- structure of the script ----------------------------------------------------------------------------------------------
test('imports are node: built-ins, ./config-schema.mjs and ./entry-guard.mjs only; the CLI starts through isEntryStrict', () => {
  assert.ok(existsSync(SCRIPT), 'console-config.mjs does not exist');
  const text = read('.github/scripts/console-config.mjs');
  const specs = [...text.matchAll(/(?:^|\n)\s*import\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(specs.length > 0);
  for (const s of specs) assert.ok(s.startsWith('node:') || s === './config-schema.mjs' || s === './entry-guard.mjs', `import of ${s}`);
  assert.doesNotMatch(text, /\bimport\s*\(/, 'dynamic import');
  assert.doesNotMatch(text, /\brequire\s*\(/);
  assert.match(text, /isEntryStrict\(import\.meta\.url, process\.argv\[1\]\)/);
  assert.doesNotMatch(text, /\bisEntry\(/);
  assert.doesNotMatch(text, /import\.meta\.url === pathToFileURL/);
});

test('strip-deploy-env keeps CONSOLE_ORIGIN, TRUSTED_PROXY and NEXT_PUBLIC_ only', async () => {
  const m = await import(pathToFileURL(join(ROOT, '.github/scripts/strip-deploy-env.mjs')).href);
  assert.deepEqual(m.KEEP, ['CONSOLE_ORIGIN', 'TRUSTED_PROXY']);
  assert.deepEqual(m.KEEP_PREFIXES, ['NEXT_PUBLIC_']);
});

// ---- documents ------------------------------------------------------------------------------------------------------------
test('no run of 12 digits (not touching other digits) in the four documents, checked on the whole file', () => {
  for (const f of ['docs/CONFIG-VARIABLES.md', 'docs/SETUP-VERCEL.md', 'docs/GO-LIVE.md', 'docs/decisions/DECISIONS.md']) {
    const m = /(?<![0-9])[0-9]{12}(?![0-9])/.exec(read(f));
    assert.equal(m, null, `${f} has a 12-digit number`);
  }
});

test('docs/CONFIG-VARIABLES.md names every ERROR_CODES code of console-config', () => {
  const codes = Array.isArray(mod.ERROR_CODES) ? mod.ERROR_CODES : mod.ERROR_CODES && typeof mod.ERROR_CODES === 'object' ? Object.keys(mod.ERROR_CODES) : [];
  const named = ['config-var-only-key', 'unsafe-char', 'schema-invalid', 'existing-secret-type', 'shared-target', 'duplicate-entry', 'api-error', 'missing-setting'];
  for (const c of named) assert.ok(codes.includes(c), `ERROR_CODES lacks ${c}`);
  const doc = read('docs/CONFIG-VARIABLES.md');
  for (const c of codes) assert.ok(doc.includes(c), `docs/CONFIG-VARIABLES.md does not name ${c}`);
});

// ---- team id, HTTP 4xx, off read-back, entry ids, pagination (added after the code review of #412) ---------------------------
test('a team org id (team_...) is sent as teamId on EVERY request; the fake answers 403 without it', () => {
  const r = run({ values: VALUES, fake: { requireTeam: ORG } });
  assert.equal(r.status, 0, r.out);
  assert.ok(r.reqs.length > 0);
  for (const q of r.reqs) assert.equal(new URLSearchParams(q.query).get('teamId'), ORG, `${q.method} ${q.path} without teamId`);
  assert.equal(r.reqs.filter((q) => q.method === 'PATCH').length, 5);
});

test('team id is url-encoded in the query and the token never appears in a URL', () => {
  const r = run({ values: VALUES });
  for (const q of r.reqs) assert.ok(!q.query.includes(TOKEN) && !q.path.includes(TOKEN));
});

test('an org id that does not start with team_ adds no teamId query', () => {
  const r = run({ values: VALUES, env: { VERCEL_ORG_ID: 'user_sentinel7QzK2mP9' } });
  assert.equal(r.status, 0, r.out);
  for (const q of r.reqs) assert.equal(new URLSearchParams(q.query).has('teamId'), false);
});

test('missing teamId would fail in the fake (guards the fake itself): a personal org id against a team-only project is api-error with zero writes', () => {
  const r = run({ values: VALUES, env: { VERCEL_ORG_ID: 'user_sentinel7QzK2mP9' }, fake: { requireTeam: ORG } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::console-config \S+ api-error op=list status=403/);
  assert.equal(writesOf(r.reqs).length, 0);
});

for (const status of [400, 403, 404, 409, 429]) {
  test(`a write answers HTTP ${status}: api-error with that status, exit 1, no request after it`, () => {
    const r = run({ values: VALUES, fake: { failWriteN: 2, failWriteStatus: status } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, new RegExp(`::error::console-config \\S+ api-error op=\\S+ status=${status}`));
    assert.equal(r.reqs[r.reqs.length - 1] && isWrite(r.reqs[r.reqs.length - 1]), true, 'a request was sent after the failed write');
    assert.equal(writesOf(r.reqs).length, 2);
    assert.equal(readsOf(r.reqs).length, 0);
  });
}

test('a DELETE answers HTTP 403: api-error, exit 1, the key is not reported as removed', () => {
  const r = run({ values: { TRUSTED_PROXY: '1' }, off: ['DATABASE_POOLER'], fake: { failWriteN: 2, failWriteStatus: 403 } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::console-config DATABASE_POOLER api-error op=DELETE status=403/);
  assert.doesNotMatch(r.out, line('DATABASE_POOLER', 'source=off removed'));
  assert.doesNotMatch(r.out, /console-config ok/);
});

test('off key whose entry is still there after the DELETE (API said OK): mismatch, exit 1', () => {
  const r = run({ values: { TRUSTED_PROXY: '1' }, off: ['DATABASE_POOLER'], fake: { ignoreDelete: true } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /(^|\n)::error::console-config DATABASE_POOLER mismatch(\s|$)/);
  assert.doesNotMatch(r.out, /console-config ok/);
});

test('a listed entry of one of the five keys without an id: api-error before any write', () => {
  const r = run({ values: VALUES, envs: [...baseEnvs({ omit: ['AWS_PARTITION'] }), entry('AWS_PARTITION', { id: '' })] });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::console-config AWS_PARTITION api-error/);
  assert.equal(writesOf(r.reqs).length, 0);
});

test('the list is read page by page: entries on the second and third page are found (PATCH, not POST), pagination.next is followed', () => {
  const filler = Array.from({ length: 7 }, (_, i) => entry(`FILLER_${i}`, { id: `env_filler_${i}`, type: 'sensitive' }));
  const envs = [...filler, ...baseEnvs()]; // the five keys are behind the first page
  const r = run({ values: VALUES, envs, fake: { pageSize: 5 } });
  assert.equal(r.status, 0, r.out);
  const lists = r.reqs.filter(isList);
  assert.ok(lists.length >= 4, `only ${lists.length} list requests (two reads of at least two pages)`);
  assert.ok(lists.some((q) => new URLSearchParams(q.query).has('until')), 'pagination.next was not sent back');
  assert.equal(r.reqs.filter((q) => q.method === 'POST').length, 0, 'an existing entry on a later page was not seen');
  assert.equal(r.reqs.filter((q) => q.method === 'PATCH').length, 5);
});

test('a duplicate that sits on a later page is still found: duplicate-entry, zero writes', () => {
  const filler = Array.from({ length: 6 }, (_, i) => entry(`FILLER_${i}`, { id: `env_filler_${i}`, type: 'sensitive' }));
  const envs = [...baseEnvs(), ...filler, entry('TRUSTED_PROXY', { id: 'env_dup_late' })];
  const r = run({ values: VALUES, envs, fake: { pageSize: 5 } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::console-config TRUSTED_PROXY duplicate-entry/);
  assert.equal(writesOf(r.reqs).length, 0);
});

test('a list that never ends (pagination.next forever): api-error after at most 10 pages, zero writes', () => {
  const r = run({ values: VALUES, fake: { pageSize: 5, endlessPages: true } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /::error::console-config \S+ api-error/);
  assert.equal(r.reqs.filter(isList).length, 10);
  assert.equal(writesOf(r.reqs).length, 0);
});

// ---- review of PR #448: redirect, unexpected exceptions, partial writes -----------------------------------------------------
const okJson = (body) => ({ status: 200, json: async () => body });

test('every request is sent with redirect: "error" (the token must not follow a redirect)', async () => {
  const seen = [];
  const fakeFetch = async (_url, opts) => { seen.push(opts); return okJson({ envs: [] }); };
  await mod.syncConsoleConfig({ configText: configText({ values: { TRUSTED_PROXY: '1' } }), token: TOKEN, projectId: PROJECT, orgId: ORG, fetch: fakeFetch, log: () => {} });
  assert.ok(seen.length > 0, 'no request was made');
  for (const o of seen) assert.equal(o.redirect, 'error');
});

test('an unexpected exception inside the run (Object.hasOwn throws): no throw, nothing on stderr, ::error::console-config FAIL, ok false', async () => {
  const lines = [];
  let err = '';
  const origWrite = process.stderr.write;
  const origHasOwn = Object.hasOwn;
  process.stderr.write = (c) => { err += String(c); return true; };
  Object.hasOwn = () => { throw new Error('boom-stack-Z9'); };
  let r;
  let thrown = null;
  try {
    r = await mod.syncConsoleConfig({ configText: configText({ values: VALUES }), token: TOKEN, projectId: PROJECT, orgId: ORG, fetch: async () => okJson({ envs: [] }), log: (l) => lines.push(l) });
  } catch (e) { thrown = e; } finally { Object.hasOwn = origHasOwn; process.stderr.write = origWrite; }
  assert.equal(thrown, null, 'syncConsoleConfig threw');
  assert.equal(r.ok, false);
  assert.equal(err, '');
  assert.ok(lines.includes('::error::console-config FAIL'), lines.join('\n'));
  assert.ok(!lines.join('\n').includes('boom-stack-Z9'));
});

test('after a failed write, GITHUB_STEP_SUMMARY gets one line with the key names applied so far and no value', () => {
  const sum = join(scratch, `summary-${++counter}.md`);
  writeFileSync(sum, '');
  const r = run({ values: VALUES, fake: { failWriteN: 3 }, env: { GITHUB_STEP_SUMMARY: sum } });
  assert.equal(r.status, 1, r.out);
  const text = readFileSync(sum, 'utf8');
  const lines = text.split('\n').filter(Boolean);
  assert.equal(lines.length, 1, text);
  assert.match(lines[0], /console-config/);
  assert.match(lines[0], /TRUSTED_PROXY/);
  assert.match(lines[0], /DATABASE_POOLER/);
  assert.ok(!/GOOGLE_CLIENT_ID|BUS_ALLOWLIST_GUARD|AWS_PARTITION/.test(lines[0]), 'a key that was not applied is listed');
  for (const v of Object.values(VALUES)) assert.ok(!text.includes(v), 'summary has a value');
  assert.ok(!text.includes(TOKEN) && !text.includes(PROJECT));
});

test('a failure before any write also writes one summary line ("none"); success writes nothing to the summary', () => {
  const sum = join(scratch, `summary-${++counter}.md`);
  writeFileSync(sum, '');
  const bad = run({ values: VALUES, fake: { failList: true }, env: { GITHUB_STEP_SUMMARY: sum } });
  assert.equal(bad.status, 1);
  assert.equal(readFileSync(sum, 'utf8').split('\n').filter(Boolean).length, 1);
  const sum2 = join(scratch, `summary-${++counter}.md`);
  writeFileSync(sum2, '');
  const good = run({ values: VALUES, env: { GITHUB_STEP_SUMMARY: sum2 } });
  assert.equal(good.status, 0, good.out);
  assert.equal(readFileSync(sum2, 'utf8'), '');
});

test('GO-LIVE "stuck" row keeps "Vercel 화면 Redeploy는 하지 않는다" for the partial-write failure', () => {
  assert.match(read('docs/GO-LIVE.md'), /mismatch` 또는 `api-error`[^\n]*Vercel 화면 Redeploy는 하지 않는다/);
});

// ---- docs (review of PR #448) -----------------------------------------------------------------------------------------------
test('GO-LIVE 4-2 note no longer says console is unchanged until #412; it says the five keys come from deploy-console', () => {
  const doc = read('docs/GO-LIVE.md');
  assert.ok(!doc.includes('#412 전까지'));
  assert.match(doc, /console은 #412로 연결됐다/);
});

test('the pre-merge check (Production only, one entry, not Sensitive) is in GO-LIVE 5 and SETUP-VERCEL 8-3', () => {
  for (const f of ['docs/GO-LIVE.md', 'docs/SETUP-VERCEL.md']) {
    const doc = read(f);
    assert.match(doc, /병합\(첫 deploy-console\) 전/, f);
    assert.match(doc, /Production 단독 대상이고, 항목이 하나이고, Sensitive가 아닌지/, f);
    assert.match(doc, /pending` 키를 `values`로 옮기는 PR/, f);
  }
});

test('CONFIG-VARIABLES names the success summary line and the failure line; SETUP-VERCEL marks the two managed keys', () => {
  const doc = read('docs/CONFIG-VARIABLES.md');
  assert.ok(doc.includes('console-config ok applied=N removed=N untouched=N'));
  assert.ok(doc.includes('::error::console-config FAIL'));
  const rows = read('docs/SETUP-VERCEL.md').split('\n').filter((l) => /^\| `(TRUSTED_PROXY|DATABASE_POOLER)` \|/.test(l));
  assert.equal(rows.length, 2);
  for (const l of rows) assert.ok(l.includes('config/dev.json values면 deploy-console이 관리'), l);
});
