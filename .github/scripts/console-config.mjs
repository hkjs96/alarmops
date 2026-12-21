// Applies the five console settings of config/<env>.json to the Vercel production environment (D-69, issue #412,
// docs/CONFIG-VARIABLES.md "콘솔 배포의 값 결정"). Runs in deploy-console BEFORE `vercel pull`, with the Vercel token.
//
//   node .github/scripts/console-config.mjs --config config/dev.json
//   environment: VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID (checked before the arguments)
//
// Only the five keys in CONSOLE_KEYS are ever written, deleted or read back (decrypted). The four human-entered keys
// (HUMAN_KEYS) are never read or written: in `values` they stop the run (config-var-only-key). Every decision is made before the
// first write. The API host is fixed. Requests are not retried: any failure ends the run (exit 1) and the next run writes the same
// values again (idempotent).
//
// Output safety: key names, fixed words, reason codes and HTTP status numbers only. No value, no response body, no token, no project
// or team id. Nothing is written to stderr. The only file written is $GITHUB_STEP_SUMMARY, one line of key names after a failure. Imports: node: built-ins and two files of this folder only (the token is
// in the environment of this process, so nothing else may run in it).
import { appendFileSync, readFileSync } from 'node:fs';
import { checkConfigText } from './config-schema.mjs';
import { isEntryStrict } from './entry-guard.mjs';

export const CONSOLE_KEYS = ['TRUSTED_PROXY', 'DATABASE_POOLER', 'GOOGLE_CLIENT_ID', 'BUS_ALLOWLIST_GUARD', 'AWS_PARTITION'];
export const HUMAN_KEYS = ['CONSOLE_ORIGIN', 'SSO_ALLOWED_DOMAINS', 'SES_IDENTITY_ARN', 'SES_FROM_ADDRESS'];
export const VERCEL_TYPE = 'encrypted';
export const READABLE_TYPES = ['plain', 'encrypted'];
export const ERROR_CODES = ['missing-setting', 'config-unreadable', 'unsafe-char', 'schema-invalid', 'config-var-only-key', 'duplicate-entry',
  'shared-target', 'existing-secret-type', 'api-error', 'mismatch'];

const API = 'https://api.vercel.com';
const TIMEOUT_MS = 15000;
const MAX_PAGES = 10;
const UNSAFE = /[\s"'\\=\u0000-\u001f\u007f]/;

class Stop extends Error {}

/**
 * Pure of the file system and the network except for the injected `fetch`. Returns { ok, applied, removed, untouched, done } (done = key names written or removed so far).
 * `log(line)` gets every output line. Never throws.
 */
export async function syncConsoleConfig(args) {
  const done = [];
  let result;
  try {
    result = await syncInner(args, done, () => {});
  } catch {
    // an exception nobody planned for (no message, no stack: they could carry a value)
    result = null;
  }
  if (result === null || result === undefined) {
    const log = typeof args?.log === 'function' ? args.log : () => {};
    try { log('::error::console-config run api-error op=internal status=none'); log('::error::console-config FAIL'); } catch { /* nothing left to do */ }
    return { ok: false, applied: 0, removed: 0, untouched: 0, done };
  }
  return result;
}

async function syncInner({ configText, token, projectId, orgId, fetch: doFetch = globalThis.fetch, log = () => {} }, done, markFailed) {
  let failed = false;
  const fail = (where, code, extra = '') => { failed = true; markFailed(); log(`::error::console-config ${where} ${code}${extra}`); };
  const counts = { applied: 0, removed: 0, untouched: 0 };
  const finish = () => {
    if (failed) { log('::error::console-config FAIL'); return { ok: false, ...counts, done }; }
    log(`console-config ok applied=${counts.applied} removed=${counts.removed} untouched=${counts.untouched}`);
    return { ok: true, ...counts, done };
  };

  // ---- 1. the config: unsafe characters first, then the schema ---------------------------------------------------------
  let parsed = null;
  try { parsed = JSON.parse(configText); } catch { /* the schema check reports it */ }
  const section = parsed && typeof parsed === 'object' && parsed.values && typeof parsed.values === 'object' && !Array.isArray(parsed.values) ? parsed.values : {};
  for (const k of [...CONSOLE_KEYS, ...HUMAN_KEYS]) {
    if (Object.hasOwn(section, k) && typeof section[k] === 'string' && UNSAFE.test(section[k])) fail(k, 'unsafe-char');
  }
  if (failed) return finish();
  for (const p of checkConfigText('dev.json', configText).problems) fail(p.loc, 'schema-invalid');
  if (failed) return finish();

  // ---- 2. keys that only a person puts into Vercel ---------------------------------------------------------------------
  for (const k of HUMAN_KEYS) if (Object.hasOwn(parsed.values, k)) fail(k, 'config-var-only-key');
  if (failed) return finish();

  const offKeys = Array.isArray(parsed.off) ? parsed.off : [];
  const plan = CONSOLE_KEYS.map((k) => (Object.hasOwn(parsed.values, k) ? { key: k, mode: 'values', value: parsed.values[k] }
    : offKeys.includes(k) ? { key: k, mode: 'off' } : { key: k, mode: 'pending' }));

  // ---- the API --------------------------------------------------------------------------------------------------------
  const team = typeof orgId === 'string' && orgId.startsWith('team_') ? `teamId=${encodeURIComponent(orgId)}` : '';
  const url = (path, query = '') => `${API}${path}${[team, query].filter(Boolean).length ? `?${[team, query].filter(Boolean).join('&')}` : ''}`;
  const base = `/projects/${encodeURIComponent(projectId)}/env`;
  /** One request. Returns the parsed JSON body (or {}) on 2xx; on anything else logs `api-error` and stops the run. */
  async function call(where, op, method, path, query, body) {
    let res;
    try {
      res = await doFetch(url(path, query), {
        method,
        redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      fail(where, 'api-error', ` op=${op} status=none`);
      throw new Stop();
    }
    if (!res || !Number.isInteger(res.status) || res.status < 200 || res.status > 299) {
      fail(where, 'api-error', ` op=${op} status=${Number.isInteger(res?.status) ? res.status : 'none'}`);
      throw new Stop();
    }
    try { return await res.json(); } catch { return {}; }
  }
  /** All entries of the project (follows pagination.next, at most MAX_PAGES pages). Memory only. */
  async function listEntries() {
    const all = [];
    let until = '';
    for (let page = 1; ; page += 1) {
      const body = await call('list', 'list', 'GET', `/v10${base}`, `limit=100${until ? `&until=${encodeURIComponent(until)}` : ''}`);
      if (!body || !Array.isArray(body.envs)) { fail('list', 'api-error', ' op=list status=shape'); throw new Stop(); }
      all.push(...body.envs);
      const next = body.pagination?.next;
      if (next === undefined || next === null) return all;
      if (page >= MAX_PAGES) { fail('list', 'api-error', ' op=list status=pages'); throw new Stop(); }
      until = String(next);
    }
  }
  const targets = (e) => (Array.isArray(e.target) ? e.target : typeof e.target === 'string' ? [e.target] : []);
  /** The production entries of one of the five keys (other keys and other targets are not looked at). */
  const productionEntries = (entries, key) => entries.filter((e) => e && e.key === key && targets(e).includes('production'));

  try {
    // ---- 3. read the list and decide everything before the first write ---------------------------------------------------
    const before = await listEntries();
    const found = new Map();
    for (const p of plan) {
      if (p.mode === 'pending') continue;
      const hits = productionEntries(before, p.key);
      if (hits.length > 1) { fail(p.key, 'duplicate-entry'); continue; }
      if (hits.length === 1) {
        const e = hits[0];
        if (targets(e).length !== 1) fail(p.key, 'shared-target');
        else if (!READABLE_TYPES.includes(e.type)) fail(p.key, 'existing-secret-type');
        else found.set(p.key, e.id);
        if (typeof e.id !== 'string' || e.id === '') fail(p.key, 'api-error', ' op=list status=shape');
      }
    }
    if (failed) return finish();

    // ---- 4. writes: the five keys, fixed order, stop at the first failure -------------------------------------------------
    for (const p of plan) {
      if (p.mode === 'pending') { counts.untouched += 1; log(`console-config ${p.key} source=pending untouched`); continue; }
      const id = found.get(p.key);
      if (p.mode === 'off') {
        if (id === undefined) { counts.untouched += 1; log(`console-config ${p.key} source=off absent`); continue; }
        await call(p.key, 'DELETE', 'DELETE', `/v9${base}/${encodeURIComponent(id)}`);
        counts.removed += 1;
        done.push(p.key);
        log(`console-config ${p.key} source=off removed`);
        continue;
      }
      const body = { key: p.key, value: p.value, type: VERCEL_TYPE, target: ['production'] };
      if (id === undefined) await call(p.key, 'POST', 'POST', `/v10${base}`, '', body);
      else await call(p.key, 'PATCH', 'PATCH', `/v9${base}/${encodeURIComponent(id)}`, '', body);
      counts.applied += 1;
      done.push(p.key);
      log(`console-config ${p.key} source=config applied`);
    }

    // ---- 5. read back: the only requests that decrypt, and only for the five keys ----------------------------------------
    const after = await listEntries();
    for (const p of plan) {
      if (p.mode === 'pending') continue;
      const hits = productionEntries(after, p.key);
      if (p.mode === 'off') {
        if (hits.length > 0) fail(p.key, 'mismatch');
        continue;
      }
      if (hits.length !== 1 || typeof hits[0].id !== 'string' || hits[0].id === '') { fail(p.key, 'mismatch'); continue; }
      const one = await call(p.key, 'read', 'GET', `/v1${base}/${encodeURIComponent(hits[0].id)}`);
      if (one && one.value === p.value) log(`console-config ${p.key} match`);
      else fail(p.key, 'mismatch');
    }
  } catch (e) {
    if (!(e instanceof Stop)) fail('run', 'api-error', ' op=internal status=none');
  }
  return finish();
}

/** CLI. Environment first (missing-setting, exit 1), then the arguments (usage, exit 2). */
async function main() {
  const out = [];
  const say = (line) => out.push(line);
  const flush = () => process.stdout.write(out.join('\n') + '\n');
  const env = { VERCEL_TOKEN: process.env.VERCEL_TOKEN, VERCEL_ORG_ID: process.env.VERCEL_ORG_ID, VERCEL_PROJECT_ID: process.env.VERCEL_PROJECT_ID };
  const missing = Object.keys(env).filter((n) => typeof env[n] !== 'string' || env[n].trim() === '');
  if (missing.length > 0) {
    for (const n of missing) say(`::error::console-config ${n} missing-setting`);
    say('::error::console-config FAIL');
    flush();
    process.exitCode = 1;
    return;
  }
  const argv = process.argv.slice(2);
  if (argv.length !== 2 || argv[0] !== '--config' || argv[1] === '') {
    say('usage: console-config.mjs --config <config file>');
    flush();
    process.exitCode = 2;
    return;
  }
  let configText = null;
  try { configText = readFileSync(argv[1], 'utf8'); } catch { /* reported below */ }
  if (configText === null) {
    say('::error::console-config config config-unreadable');
    say('::error::console-config FAIL');
    flush();
    process.exitCode = 1;
    return;
  }
  const r = await syncConsoleConfig({ configText, token: env.VERCEL_TOKEN, projectId: env.VERCEL_PROJECT_ID, orgId: env.VERCEL_ORG_ID, log: say });
  flush();
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (!r.ok && typeof summaryFile === 'string' && summaryFile !== '') {
    // key names only, never a value; tells the person which keys were already written before the run stopped
    const names = r.done.length > 0 ? r.done.join(', ') : 'none';
    try { appendFileSync(summaryFile, `console-config stopped. Keys already written or removed: ${names}. Do not Redeploy in the Vercel screen; run deploy-console again.\n`); } catch { /* the log above has the result */ }
  }
  process.exitCode = r.ok ? 0 : 1;
}

if (isEntryStrict(import.meta.url, process.argv[1])) {
  try { await main(); } catch { process.stdout.write('::error::console-config FAIL\n'); process.exitCode = 1; }
}
