// node --test .github/scripts/preflight-db.test.mjs   (needs no node_modules; pg is imported dynamically inside main())
//
// Contract of .github/scripts/preflight-db.mjs that these tests fix (expected values come from the issue criteria and from
// packages/core/src/tick.ts / dbTls.ts as text, never from the implementation's own output):
//   export const TICK_JOBS                 the four jobs whose heartbeat must be fresh (tick.ts TICK_JOBS minus 'retention')
//   export const HEARTBEAT_STALE_SEC       180
//   export const CA                        the Supabase root CA PEM (string, same bytes as dbTls.ts SUPABASE_ROOT_2021_CA)
//   export async function runDbPreflight({ connect })
//        connect(): Promise<client>, client = { query(sql, params?) -> {rows}, end() }
//        returns { exitCode, items: [{ id, ok, detail }], summary }   (summary = job summary markdown; main() prints it)
//        item ids: heartbeat.<job> for the four jobs and heartbeat.retention, cron.job, cron.response
//   Row shapes the fake client returns (a query is routed by the table it names):
//        TickHeartbeat      { name, lastStatus, lastFinishedAt (string|null), ageSec (number|null, computed by the DB clock) }
//        cron.job           { jobname, active, command }
//        net._http_response { status_code, ageSec }      (the query itself limits to the last 10 minutes; the implementation also treats ageSec > 600 as no row)
//        vault              { count }                    (select count(*) ... where name = 'tick_secret')
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, mkdtempSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pf from './preflight-db.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const here = fileURLToPath(new URL('./', import.meta.url));
const read = (p) => readFileSync(join(root, p), 'utf8');

// ------------------------------------------------------------------ parsing of the TypeScript sources
function parseTickJobs(src) {
  const m = src.match(/\bTICK_JOBS\b[^=\n]*=\s*\[([^\]]*)\]/);
  if (!m) throw new Error('TICK_JOBS array literal not found in tick.ts');
  const names = [...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]);
  if (names.length === 0) throw new Error('TICK_JOBS has no entries');
  return names;
}
function parseStale(src) {
  const m = src.match(/\bHEARTBEAT_STALE_SEC\s*=\s*(\d+)\s*;/);
  if (!m) throw new Error('HEARTBEAT_STALE_SEC literal not found in tick.ts');
  return Number(m[1]);
}

test('the parsers fail (not guess) on source they cannot read', () => {
  assert.throws(() => parseTickJobs('export const OTHER = [];'));
  assert.throws(() => parseTickJobs('export const TICK_JOBS = jobsFromElsewhere();'));
  assert.throws(() => parseStale('export const HEARTBEAT_STALE_SEC = computeIt();'));
  assert.throws(() => parseStale(''));
});

test('TICK_JOBS minus retention and HEARTBEAT_STALE_SEC equal the literals of packages/core/src/tick.ts', () => {
  const src = read('packages/core/src/tick.ts');
  const jobs = parseTickJobs(src);
  assert.ok(jobs.includes('retention'), 'tick.ts still lists retention');
  assert.deepEqual([...pf.TICK_JOBS].sort(), jobs.filter((j) => j !== 'retention').sort());
  assert.equal(pf.HEARTBEAT_STALE_SEC, parseStale(src));
  assert.equal(parseStale(src), 180);
});

test('CA equals SUPABASE_ROOT_2021_CA of packages/core/src/dbTls.ts byte for byte', () => {
  const m = read('packages/core/src/dbTls.ts').match(/\bSUPABASE_ROOT_2021_CA\s*=\s*`([^`]*)`/);
  assert.ok(m, 'template literal not found in dbTls.ts');
  assert.ok(m[1].startsWith('-----BEGIN CERTIFICATE-----'));
  assert.ok(!m[1].includes('${') && !m[1].includes('\\'), 'the literal is a plain PEM, so source text equals its value');
  assert.ok(Buffer.from(pf.CA, 'utf8').equals(Buffer.from(m[1], 'utf8')));
});

// ------------------------------------------------------------------ no node_modules, no static pg / core import
const sources = readdirSync(here).filter((f) => /^preflight-.*\.mjs$/.test(f) && !f.endsWith('.test.mjs'));

test('preflight-*.mjs: no static import of pg or @alarmops/core; pg only by dynamic import inside main()', () => {
  assert.ok(sources.includes('preflight-db.mjs') && sources.includes('preflight-aws.mjs') && sources.includes('preflight-vars.mjs'), sources.join());
  for (const f of sources) {
    const src = readFileSync(join(here, f), 'utf8');
    assert.ok(!/^\s*import\s[^;]*?from\s*['"](pg|@alarmops\/core)(\/[^'"]*)?['"]/m.test(src), `${f}: static import`);
    assert.ok(!/^\s*import\s*['"](pg|@alarmops\/core)['"]/m.test(src), `${f}: bare import`);
    assert.ok(!/\brequire\(\s*['"](pg|@alarmops\/core)/.test(src), `${f}: require`);
    assert.ok(!/import\(\s*['"]@alarmops\/core/.test(src), `${f}: core import`);
  }
  const db = readFileSync(join(here, 'preflight-db.mjs'), 'utf8');
  const dyn = [...db.matchAll(/import\(\s*['"]pg['"]\s*\)/g)];
  assert.equal(dyn.length, 1, 'exactly one dynamic import of pg');
  const mainAt = db.search(/function\s+main\s*\(/);
  assert.ok(mainAt >= 0, 'main() exists');
  // the dynamic import comes after "function main(" and before the next top-level declaration
  const rest = db.slice(mainAt + 1);
  const next = rest.search(/\n(export\s+)?(async\s+)?function\s|\n(export\s+)?const\s/);
  const body = next < 0 ? rest : rest.slice(0, next);
  assert.ok(/import\(\s*['"]pg['"]\s*\)/.test(body), 'import("pg") is inside main()');
});

test('the preflight modules load in a folder with no node_modules anywhere above it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-nm-'));
  for (const f of [...sources, 'entry-guard.mjs']) copyFileSync(join(here, f), join(dir, f)); // entry-guard.mjs: relative sibling, no node_modules
  for (const f of sources) {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify('file://' + join(dir, f))})`], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
  assert.ok(Number(process.versions.node.split('.')[0]) >= 20);
});

// ------------------------------------------------------------------ fake client
const LEAKS = ['db.leakhost-7f3a.supabase.co', 'leak_db_user_9x', 'LeakPassw0rd!zz', 'leak.person@leak-corp.example', '987654321098'];
const GOOD_CMD = "select net.http_post(url := 'https://alarmops.example.test/api/tick')";

function okRows(over = {}) {
  return {
    heartbeats: ['group', 'reconcile', 'escalation', 'notify'].map((name) => ({ name, lastStatus: 'OK', lastFinishedAt: '2026-12-11T00:00:00Z', ageSec: 30 }))
      .concat([{ name: 'retention', lastStatus: 'OK', lastFinishedAt: '2026-12-10T03:00:00Z', ageSec: 80000 }]),
    jobs: [{ jobname: 'alarmops-tick', active: true, command: GOOD_CMD }],
    responses: [{ status_code: 200, ageSec: 20 }],
    vault: [{ count: 1 }],
    ...over,
  };
}

function fake(rows, { failOn, throwConnect } = {}) {
  const queries = [];
  const client = {
    async query(sql) {
      queries.push(String(sql));
      if (failOn && failOn.test(String(sql))) throw new Error(`boom ${LEAKS.join(' ')}`);
      const s = String(sql);
      if (/TickHeartbeat/i.test(s)) return { rows: rows.heartbeats };
      if (/_http_response/i.test(s)) return { rows: rows.responses };
      if (/vault/i.test(s)) return { rows: rows.vault };
      if (/cron\.job/i.test(s)) return { rows: rows.jobs };
      return { rows: [] };
    },
    async end() {},
  };
  const connect = async () => {
    if (throwConnect) throw new Error(`connect ECONNREFUSED ${LEAKS.join(' ')}`);
    return client;
  };
  return { connect, queries };
}

async function run(rows, opts) {
  const f = fake(rows, opts);
  const writes = [];
  const orig = process.stdout.write;
  process.stdout.write = (c, ...a) => { writes.push(String(c)); return true; };
  let res;
  try { res = await pf.runDbPreflight({ connect: f.connect }); } finally { process.stdout.write = orig; }
  return { ...res, queries: f.queries, stdout: writes.join(''), item: (id) => res.items.find((i) => i.id === id) };
}

const hb = (over, name = 'group') => okRows({ heartbeats: okRows().heartbeats.map((r) => (r.name === name ? { ...r, ...over } : r)) });

test('all OK -> exit 0 and every item ok', async () => {
  const r = await run(okRows());
  assert.equal(r.exitCode, 0);
  assert.ok(r.items.length >= 7);
  assert.ok(r.items.every((i) => i.ok), JSON.stringify(r.items));
});

// ------------------------------------------------------------------ heartbeat
for (const name of ['group', 'reconcile', 'escalation', 'notify']) {
  test(`heartbeat ${name}: 180 s is OK; 181 s, DEGRADED, ERROR, no row, null finish are each NG`, async () => {
    const id = `heartbeat.${name}`;
    assert.equal((await run(hb({ ageSec: 180 }, name))).item(id).ok, true);
    assert.equal((await run(hb({ ageSec: 0 }, name))).item(id).ok, true);
    for (const [label, rows] of [
      ['181 s', hb({ ageSec: 181 }, name)],
      ['DEGRADED', hb({ lastStatus: 'DEGRADED' }, name)],
      ['ERROR', hb({ lastStatus: 'ERROR' }, name)],
      ['no row', okRows({ heartbeats: okRows().heartbeats.filter((x) => x.name !== name) })],
      ['null finish', hb({ lastFinishedAt: null, ageSec: null }, name)],
    ]) {
      const r = await run(rows);
      assert.equal(r.item(id).ok, false, `${name} ${label}`);
      assert.equal(r.exitCode, 1, `${name} ${label}`);
    }
  });
}

test('heartbeat retention: no row or an old finish is OK; ERROR is NG', async () => {
  assert.equal((await run(okRows({ heartbeats: okRows().heartbeats.filter((x) => x.name !== 'retention') }))).item('heartbeat.retention').ok, true);
  assert.equal((await run(hb({ ageSec: 999999 }, 'retention'))).item('heartbeat.retention').ok, true);
  const r = await run(hb({ lastStatus: 'ERROR' }, 'retention'));
  assert.equal(r.item('heartbeat.retention').ok, false);
  assert.equal(r.exitCode, 1);
});

// ------------------------------------------------------------------ cron
test('cron job: exactly one active alarmops-tick without <console-host>; 0, 2, inactive, placeholder are each NG', async () => {
  const J = (over = {}) => ({ jobname: 'alarmops-tick', active: true, command: GOOD_CMD, ...over });
  assert.equal((await run(okRows({ jobs: [J()] }))).item('cron.job').ok, true);
  for (const [label, jobs] of [
    ['zero', []],
    ['two', [J(), J()]],
    ['inactive', [J({ active: false })]],
    ['placeholder', [J({ command: "select net.http_post(url := 'https://<console-host>/api/tick')" })]],
  ]) {
    const r = await run(okRows({ jobs }));
    assert.equal(r.item('cron.job').ok, false, label);
    assert.equal(r.exitCode, 1, label);
  }
});

test('cron response: 200 OK; 401 NG with the tick_secret / TICK_SECRET hint; no row in 10 minutes NG', async () => {
  assert.equal((await run(okRows({ responses: [{ status_code: 200, ageSec: 5 }] }))).item('cron.response').ok, true);
  const r401 = await run(okRows({ responses: [{ status_code: 401, ageSec: 5 }] }));
  assert.equal(r401.item('cron.response').ok, false);
  assert.equal(r401.exitCode, 1);
  assert.match(r401.summary, /tick_secret/);
  assert.match(r401.summary, /TICK_SECRET/);
  const none = await run(okRows({ responses: [] }));
  assert.equal(none.item('cron.response').ok, false);
  assert.equal(none.exitCode, 1);
});

test('cron response: the query is limited to 10 minutes, and a 200 older than 10 minutes is NG', async () => {
  const r = await run(okRows());
  const q = r.queries.filter((s) => /_http_response/i.test(s));
  assert.ok(q.length >= 1);
  for (const s of q) assert.match(s, /interval\s+'10\s+minutes?'|\b600\b/i, s);
  const old200 = await run(okRows({ responses: [{ status_code: 200, ageSec: 601 }] }));
  assert.equal(old200.item('cron.response').ok, false);
  assert.equal(old200.exitCode, 1);
  const edge = await run(okRows({ responses: [{ status_code: 200, ageSec: 600 }] }));
  assert.equal(edge.item('cron.response').ok, true);
});

// ------------------------------------------------------------------ read-only transaction
test('queries: BEGIN ... READ ONLY first, ROLLBACK last, only SELECT/SET LOCAL/SAVEPOINT/ROLLBACK between, no writes, vault by name count only', async () => {
  const r = await run(okRows({ responses: [{ status_code: 401, ageSec: 5 }] }));
  const q = r.queries.map((s) => s.trim());
  assert.match(q[0], /^BEGIN\b[\s\S]*\bREAD\s+ONLY\b/i);
  assert.match(q[q.length - 1], /^ROLLBACK\b/i);
  for (const s of q.slice(1, -1)) assert.match(s, /^(SELECT|SET\s+LOCAL|SAVEPOINT|ROLLBACK)\b/i, s);
  for (const s of q) {
    assert.ok(!/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|GRANT|COMMIT)\b/i.test(s), s);
    assert.ok(!/cron\.schedule|cron\.alter_job|cron\.unschedule|net\.http_|decrypted_secret/i.test(s), s);
  }
  const vault = q.filter((s) => /vault/i.test(s));
  assert.ok(vault.length >= 1, 'the tick_secret presence is looked up');
  for (const s of vault) {
    assert.match(s, /^SELECT\s+count\(\s*\*?\s*\)/i, s);
    assert.match(s, /\bname\s*=/i, s);
    assert.match(s, /^SELECT\s+count\(\s*\*?\s*\)\s+(AS\s+\w+\s+)?FROM\b/i, 'count is the only selected column');
  }
});

test('queries also roll back when a later query fails', async () => {
  const r = await run(okRows(), { failOn: /_http_response/i });
  assert.match(r.queries[r.queries.length - 1].trim(), /^ROLLBACK\b/i);
});

// ------------------------------------------------------------------ errors and leaks
test('a client that throws on a query: that item is NG, exit code 1', async () => {
  for (const re of [/TickHeartbeat/i, /cron\.job/i, /_http_response/i]) {
    const r = await run(okRows(), { failOn: re });
    assert.equal(r.exitCode, 1, String(re));
    assert.ok(r.items.some((i) => !i.ok), String(re));
  }
});

test('connection failure: every item NG, exit code 1', async () => {
  const r = await run(okRows(), { throwConnect: true });
  assert.equal(r.exitCode, 1);
  assert.ok(r.items.length >= 1 && r.items.every((i) => !i.ok), JSON.stringify(r.items));
});

test('no host, DB user, password, mail address or account number in the summary or stdout (results and errors)', async () => {
  const leakyRows = okRows({
    jobs: [{ jobname: 'alarmops-tick', active: true, command: `select net.http_post(url := 'https://${LEAKS[0]}/x', headers := '{"u":"${LEAKS[1]}","p":"${LEAKS[2]}"}') -- ${LEAKS[3]} ${LEAKS[4]}`, username: LEAKS[1], host: LEAKS[0] }],
    responses: [{ status_code: 500, ageSec: 5, content: `${LEAKS.join(' ')}`, error_msg: `${LEAKS.join(' ')}` }],
  });
  for (const r of [await run(leakyRows), await run(okRows(), { throwConnect: true }), await run(okRows(), { failOn: /TickHeartbeat/i }), await run(okRows(), { failOn: /cron\.job/i })]) {
    const text = `${r.summary}\n${r.stdout}\n${JSON.stringify(r.items)}`;
    for (const leak of LEAKS) assert.ok(!text.includes(leak), `leaked ${leak}`);
  }
});

test('exit code is 0 only when every item is OK', async () => {
  assert.equal((await run(okRows())).exitCode, 0);
  assert.equal((await run(hb({ ageSec: 500 }, 'notify'))).exitCode, 1);
});
