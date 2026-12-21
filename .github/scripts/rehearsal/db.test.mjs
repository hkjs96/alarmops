// node --test .github/scripts/rehearsal/db.test.mjs   (#334, D-70; needs no node_modules, no database)
//
// Contract of .github/scripts/rehearsal/db.mjs that these tests fix. The database is replaced by a fake client that routes a query by
// the exported SQL text, so a query that is not in the SQL table (or a write outside the two constants) fails the test.
//   export const SQL                 { name: text }   names: customer otherActive tickActive reachable incidentByAlarm incident sent sentAfter problems heartbeatAfter pause resume
//   export const WRITE_NAMES         ['pause', 'resume']   the only statements that write
//   export const TICK_JOBS           the four jobs of packages/core/src/tick.ts without retention
//   export async function runPrecheck({ connect, customerId, sleep, now, log })          -> { job: 'precheck-db', steps: [{ id: 0, ... }] }
//   export async function runRead({ connect, customerId, sleep, now, log, holidays })  -> { job: 'db-read', steps: [2, 3, 4], incidentId? }
//   export async function runTick({ connect, customerId, sleep, now, log })             -> { job: 'db-tick', steps: [{ id: 5, ... }] }
//   export async function runCleanup({ connect, sleep, now, log })                      -> { job: 'cleanup-db', steps: [], cleanup: { tick: 'ON'|'OFF'|'UNKNOWN' } }
// connect() -> client { query(text, params), end() }; it may be called more than once (a dropped connection is replaced to resume the tick).
// Row shapes returned by the fake, per SQL name:
//   customer [{ status }] | [] ; otherActive [{ n }] ; tickActive [{ active }] | [] ; reachable [{ n }] ;
//   incidentByAlarm [{ id }] | [] ; incident [{ status, resolvedVia, resolvedAt (ISO) }] ; sent [{ channel, n }] ; sentAfter [{ n }] ;
//   problems [{ n }] ; heartbeatAfter [{ n }]
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as db from './db.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (p) => readFileSync(`${root}${p}`, 'utf8');
const { SQL } = db;

const CUSTOMER = 'clx0testcustomer01';
const INCIDENT = 'inc-0123456789ab-20261221100100';
const PREFIX = '[SQS] alarmops-rehearsal-ci ';
const MON_10 = Date.parse('2026-12-21T01:00:00Z'); // Monday 10:00 KST
const SAT_10 = Date.parse('2026-12-26T01:00:00Z'); // Saturday 10:00 KST
const NO_HOLIDAYS = new Set();
const SCOPED = ['reachable', 'incidentByAlarm', 'incident', 'sent', 'sentAfter']; // customer tables: "customerId" = $1
const GLOBAL = ['otherActive', 'tickActive', 'problems', 'heartbeatAfter']; // cron.job, other customers, TickHeartbeat, MonitorAlertState
const WRITES = ['pause', 'resume'];

const leaky = (code) => Object.assign(new Error('connection to db.example.invalid:5432 failed for postgres.abcdef with password hunter2 on 111122223333'), { code });

function harness(handlers, { start = MON_10, connectError } = {}) {
  const clock = { t: 0 };
  const rec = { queries: [], connects: 0, logs: [] };
  const connect = async () => {
    rec.connects++;
    const id = rec.connects;
    if (typeof connectError === 'function' ? connectError(id) : connectError) throw leaky('28P01');
    let tx = null;
    let txSets = new Set();
    const sessionSets = new Set();
    return {
      async query(text, params = []) {
        if (text === 'BEGIN TRANSACTION READ ONLY') { assert.equal(tx, null); tx = 'ro'; txSets = new Set(); return { rows: [] }; }
        if (text === 'ROLLBACK') { tx = null; return { rows: [] }; }
        let m = text.match(/^SET LOCAL (statement_timeout|lock_timeout) = '10s'$/);
        if (m) { assert.equal(tx, 'ro'); txSets.add(m[1]); return { rows: [] }; }
        m = text.match(/^SET (statement_timeout|lock_timeout) = '10s'$/);
        if (m) { assert.equal(tx, null); sessionSets.add(m[1]); return { rows: [] }; }
        const name = Object.keys(SQL).find((k) => SQL[k] === text);
        assert.ok(name, `SQL that is not in the SQL table: ${text.slice(0, 70)}`);
        if (WRITES.includes(name)) {
          assert.equal(tx, null, `${name} must not run inside a READ ONLY transaction`);
          assert.ok(sessionSets.has('statement_timeout') && sessionSets.has('lock_timeout'), 'timeouts are set before a write');
        } else {
          assert.equal(tx, 'ro', `${name} must run inside BEGIN TRANSACTION READ ONLY`);
          assert.ok(txSets.has('statement_timeout') && txSets.has('lock_timeout'), 'statement_timeout and lock_timeout (10 s) are set in each READ ONLY transaction');
        }
        rec.queries.push({ name, params, t: clock.t, client: id });
        const f = handlers[name];
        if (!f) throw new Error(`no handler for ${name}`);
        const count = rec.queries.filter((q) => q.name === name).length;
        return { rows: await f({ params, t: clock.t, count, client: id, rec }) };
      },
      async end() {},
    };
  };
  return {
    clock, rec, connect,
    sleep: async (ms) => { clock.t += ms / 1000; },
    now: () => new Date(start + clock.t * 1000),
    log: (l) => rec.logs.push(String(l)),
    count: (n) => rec.queries.filter((q) => q.name === n).length,
    args(extra = {}) { return { connect, customerId: CUSTOMER, sleep: this.sleep, now: this.now, log: this.log, holidays: NO_HOLIDAYS, ...extra }; },
  };
}
const step = (r, id) => r.steps.find((s) => s.id === id);
const assertNoLeak = (h, r) => {
  const text = [...h.rec.logs, JSON.stringify(r ?? {})].join('\n');
  assert.doesNotMatch(text, /example\.invalid|hunter2|postgres\.abcdef|111122223333|postgres:\/\/|@/, 'no host, user, password, account or address');
};

const precheckOk = () => ({
  customer: () => [{ status: 'ACTIVE' }],
  tickActive: () => [{ active: true }],
  reachable: () => [{ n: 1 }],
});

// ------------------------------------------------------------------ the SQL table
test('SQL table: exactly the planned names; constants only; two writes, both fixed statements', () => {
  assert.deepEqual(Object.keys(SQL).sort(), [...SCOPED, ...GLOBAL, 'customer', ...WRITES].sort());
  assert.deepEqual([...db.WRITE_NAMES].sort(), WRITES);
  for (const [k, v] of Object.entries(SQL)) {
    assert.equal(typeof v, 'string', k);
    assert.doesNotMatch(v, /\$\{|`/, `${k}: no interpolation`);
    if (!WRITES.includes(k)) assert.match(v, /^SELECT /, k);
  }
  assert.equal(SQL.pause, "select cron.alter_job((select jobid from cron.job where jobname = 'alarmops-tick'), active := false)");
  assert.equal(SQL.resume, "select cron.alter_job((select jobid from cron.job where jobname = 'alarmops-tick'), active := true)");
});

test('SQL table: every customer-table SELECT has the customer condition; the others are global on purpose', () => {
  for (const k of SCOPED) assert.match(SQL[k], /"customerId" = \$1/, k);
  assert.match(SQL.customer, /FROM "Customer" WHERE "id" = \$1/);
  assert.match(SQL.otherActive, /"id" <> \$1/);
  assert.match(SQL.tickActive, /FROM cron\.job WHERE jobname = 'alarmops-tick'/);
  assert.match(SQL.problems, /FROM "MonitorAlertState"/);
  assert.match(SQL.heartbeatAfter, /FROM "TickHeartbeat"/);
  for (const k of GLOBAL) assert.doesNotMatch(SQL[k], /"(Incident|IncidentEvent|NotificationLog|ManagedAlarm|Responder|Contact|Alert|IncidentAlert)"/, `${k} reads no customer table`);
});

test('SQL table: values are bound ($n), the alarm link is by name prefix with starts_with, no LIKE built from input', () => {
  assert.match(SQL.incidentByAlarm, /starts_with\(m\."alarmName", \$2\)/);
  assert.match(SQL.incidentByAlarm, /i\."triggeredAt" >= \$3::timestamptz/);
  assert.doesNotMatch(Object.values(SQL).join('\n'), /\bLIKE\b/i);
  assert.match(SQL.sent, /"incidentId" = \$2/);
  assert.match(SQL.sentAfter, /"at" > \$3::timestamptz/);
  assert.match(SQL.sentAfter, /"status" = 'SENT'/);
  assert.match(SQL.sent, /"status" = 'SENT'/);
});

test('the "customer status the tick pages" constant is the one packages/core/src/tick.ts compares with', () => {
  const tick = read('packages/core/src/tick.ts');
  assert.match(tick, /statusOf\(c, [^)]*\)\) === 'ACTIVE'/);
  assert.match(SQL.otherActive, /"status" = 'ACTIVE'/);
});

test('TICK_JOBS equal packages/core/src/tick.ts without retention', () => {
  const m = read('packages/core/src/tick.ts').match(/\bTICK_JOBS\b[^=\n]*=\s*\[([^\]]*)\]/);
  const jobs = [...m[1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]).filter((j) => j !== 'retention');
  assert.deepEqual([...db.TICK_JOBS].sort(), jobs.sort());
});

test('source: db.mjs writes only through SQL.pause and SQL.resume', () => {
  const src = read('.github/scripts/rehearsal/db.mjs');
  assert.ok((src.match(/SQL\.pause/g) ?? []).length >= 1);
  assert.doesNotMatch(src, /query\(\s*['"](INSERT|UPDATE|DELETE|TRUNCATE|DROP|CREATE)/i);
  assert.doesNotMatch(src, /query\(\s*`/, 'no template-literal query text');
  assert.doesNotMatch(src, /query\([^)]*\+/, 'no string concatenation in a query call');
});

// ------------------------------------------------------------------ step 0
test('precheck: PASS when the customer is ACTIVE, the tick is on and a verified person is in the call order; reads only', async () => {
  const h = harness(precheckOk());
  const r = await db.runPrecheck(h.args());
  assert.equal(r.job, 'precheck-db');
  assert.equal(step(r, 0).status, 'PASS');
  assert.equal(h.count('pause') + h.count('resume'), 0);
  for (const q of h.rec.queries) if (SCOPED.includes(q.name) || q.name === 'customer') assert.equal(q.params[0], CUSTOMER, q.name);
});

test('precheck: no or malformed customer id is FAIL customer without a single query', async () => {
  for (const bad of [undefined, '', ' ', 'a b', "x'; drop", 'x'.repeat(65)]) {
    const h = harness(precheckOk());
    const r = await db.runPrecheck(h.args({ customerId: bad }));
    assert.equal(step(r, 0).status, 'FAIL', String(bad));
    assert.equal(step(r, 0).code, 'customer', String(bad));
    assert.equal(h.rec.queries.length, 0);
  }
});

test('precheck: each missing prerequisite names its own code', async () => {
  const cases = [
    ['customer', { customer: () => [] }],
    ['status', { customer: () => [{ status: 'SUSPENDED' }] }],
    ['status', { customer: () => [{ status: 'TERMINATED' }] }],
    ['tick_off', { tickActive: () => [{ active: false }] }],
    ['tick_off', { tickActive: () => [] }],
    ['unreachable', { reachable: () => [{ n: 0 }] }],
  ];
  for (const [code, over] of cases) {
    const h = harness({ ...precheckOk(), ...over });
    const r = await db.runPrecheck(h.args());
    assert.equal(step(r, 0).status, 'FAIL', code);
    assert.equal(step(r, 0).code, code);
  }
});

test('precheck: a failing connection or query is FAIL db and shows no host, user, password or message', async () => {
  let h = harness(precheckOk(), { connectError: true });
  let r = await db.runPrecheck(h.args());
  assert.equal(step(r, 0).code, 'db');
  assertNoLeak(h, r);
  h = harness({ ...precheckOk(), reachable: () => { throw leaky('57014'); } });
  r = await db.runPrecheck(h.args());
  assert.equal(step(r, 0).code, 'db');
  assertNoLeak(h, r);
});

// ------------------------------------------------------------------ steps 2-4
function readHandlers(o = {}) {
  const incidentAt = o.incidentAt ?? 40;
  const resolveAt = o.resolveAt ?? 500;
  return {
    incidentByAlarm: ({ params, t }) => {
      assert.equal(params[0], CUSTOMER);
      assert.equal(params[1], PREFIX);
      assert.ok(!Number.isNaN(Date.parse(params[2])));
      return t >= incidentAt ? [{ id: o.incidentId ?? INCIDENT }] : [];
    },
    sent: ({ params, t }) => {
      assert.deepEqual(params, [CUSTOMER, o.incidentId ?? INCIDENT]);
      return t >= (o.sentAt ?? 70) && !o.noSent ? [{ channel: 'SLACK_DM', n: 1 }] : [];
    },
    incident: ({ params, t }) => {
      assert.deepEqual(params, [CUSTOMER, o.incidentId ?? INCIDENT]);
      if (t < resolveAt || o.neverResolve) return [{ status: 'TRIGGERED', resolvedVia: null, resolvedAt: null }];
      return [{ status: 'RESOLVED', resolvedVia: o.via ?? 'AUTO', resolvedAt: new Date(MON_10 + resolveAt * 1000).toISOString() }];
    },
    sentAfter: ({ params }) => {
      assert.equal(params[0], CUSTOMER);
      assert.equal(params[1], o.incidentId ?? INCIDENT);
      assert.equal(params[2], new Date(MON_10 + (o.resolveAt ?? 500) * 1000).toISOString(), 'counted after resolvedAt');
      return [{ n: o.newCalls ?? 0 }];
    },
  };
}

test('read: steps 2, 3, 4 PASS; the incident id is the only value handed on; reads only, all with the customer id', async () => {
  const h = harness(readHandlers());
  const r = await db.runRead(h.args());
  assert.equal(r.job, 'db-read');
  for (const id of [2, 3, 4]) assert.equal(step(r, id).status, 'PASS', String(id));
  assert.ok(step(r, 2).sec >= 40 && step(r, 2).sec <= 60, String(step(r, 2).sec));
  assert.deepEqual(step(r, 3).channels, { SLACK_DM: 1 });
  assert.equal(r.incidentId, INCIDENT);
  assert.equal(h.count('pause') + h.count('resume'), 0);
  for (const q of h.rec.queries) assert.equal(q.params[0], CUSTOMER, q.name);
  assert.ok(h.rec.queries.filter((q) => q.name === 'incident').every((q) => q.t >= 480 - 1), 'step 4 judges after the hold (8 min)');
});

test('read: step 3 is judged by the clock at the START of step 3 (D-72): before 18:00 it must send', async () => {
  const h = harness(readHandlers({ sentAt: 0 }), { start: Date.parse('2026-12-21T08:58:30Z') }); // 17:58:30 KST, step 3 starts about 17:59:10
  const r = await db.runRead(h.args());
  assert.equal(step(r, 3).status, 'PASS');
});

test('read: outside business hours step 3 is SKIP off_hours and is not queried; the run goes on to step 4', async () => {
  for (const start of [SAT_10, Date.parse('2026-12-21T09:00:20Z') /* 18:00:20 KST, Monday */]) {
    const h = harness(readHandlers({ resolveAt: 500 }), { start });
    const r = await db.runRead(h.args());
    assert.equal(step(r, 3).status, 'SKIP');
    assert.equal(step(r, 3).code, 'off_hours');
    assert.equal(h.count('sent'), 0);
    assert.equal(step(r, 2).status, 'PASS');
  }
});

test('read: a public holiday on a weekday is off hours too', async () => {
  const h = harness(readHandlers(), { start: MON_10 });
  const r = await db.runRead(h.args({ holidays: new Set(['2026-12-21']) }));
  assert.equal(step(r, 3).code, 'off_hours');
});

test('read: no incident within 5 minutes is FAIL none; steps 3 and 4 are SKIP prev_failed', async () => {
  const h = harness(readHandlers({ incidentAt: 1e9 }));
  const r = await db.runRead(h.args());
  assert.equal(step(r, 2).status, 'FAIL');
  assert.equal(step(r, 2).code, 'none');
  assert.ok(step(r, 2).sec >= 300 && step(r, 2).sec <= 330);
  for (const id of [3, 4]) { assert.equal(step(r, id).status, 'SKIP', String(id)); assert.equal(step(r, id).code, 'prev_failed'); }
  assert.equal(r.incidentId, undefined);
});

test('read: an incident id that is not a plain id is refused (FAIL bad_id) and never handed on', async () => {
  for (const bad of ['inc 1; rm -rf', "x'y", '${{ github }}', 'a'.repeat(65), '']) {
    const h = harness(readHandlers({ incidentId: bad }));
    const r = await db.runRead(h.args());
    assert.equal(step(r, 2).status, 'FAIL', bad);
    assert.equal(step(r, 2).code, 'bad_id');
    assert.equal(r.incidentId, undefined);
  }
});

test('read: no SENT row within 5 minutes is FAIL none for step 3 only', async () => {
  const h = harness(readHandlers({ noSent: true }));
  const r = await db.runRead(h.args());
  assert.equal(step(r, 3).status, 'FAIL');
  assert.equal(step(r, 3).code, 'none');
  assert.equal(step(r, 4).status, 'PASS');
});

test('read: not RESOLVED within 10 minutes after the hold, or resolved by a person, is FAIL not_resolved', async () => {
  let h = harness(readHandlers({ neverResolve: true }));
  let r = await db.runRead(h.args());
  assert.equal(step(r, 4).code, 'not_resolved');
  assert.ok(h.clock.t >= 480 + 600 && h.clock.t <= 480 + 660, String(h.clock.t));
  h = harness(readHandlers({ via: 'MANUAL' }));
  r = await db.runRead(h.args());
  assert.equal(step(r, 4).status, 'FAIL');
  assert.equal(step(r, 4).code, 'not_resolved');
});

test('read: a call sent after the resolution is FAIL new_calls', async () => {
  const h = harness(readHandlers({ newCalls: 1 }));
  const r = await db.runRead(h.args());
  assert.equal(step(r, 4).status, 'FAIL');
  assert.equal(step(r, 4).code, 'new_calls');
});

test('read: a failing query is FAIL db for the step it hit, with no leak, and does not throw', async () => {
  const h = harness({ ...readHandlers(), incidentByAlarm: () => { throw leaky('08006'); } });
  const r = await db.runRead(h.args());
  assert.equal(step(r, 2).status, 'FAIL');
  assert.equal(step(r, 2).code, 'db');
  assertNoLeak(h, r);
});

// ------------------------------------------------------------------ step 5
function tickHandlers(o = {}) {
  const base = {
    customer: () => [{ status: 'ACTIVE' }],
    otherActive: ({ count }) => [{ n: o.otherActive ? o.otherActive(count) : 0 }],
    tickActive: () => [{ active: o.tickOff ? false : true }],
    problems: ({ t }) => {
      if (o.problemsAlready) return [{ n: 1 }];
      const t0 = h_state.pausedAt;
      if (t0 == null) return [{ n: 0 }];
      if (o.noProblem) return [{ n: 0 }];
      if (t - t0 < (o.problemAfter ?? 120)) return [{ n: 0 }];
      if (h_state.resumedAt == null) return [{ n: 1 }];
      return [{ n: o.noRecovery ? 1 : t - h_state.resumedAt >= 40 ? 0 : 1 }];
    },
    heartbeatAfter: ({ t }) => [{ n: h_state.resumedAt != null && t - h_state.resumedAt >= 30 ? 4 : 0 }],
    pause: ({ t }) => { if (o.pauseFails) throw leaky('42501'); h_state.pausedAt = t; return []; },
    resume: ({ t, count }) => { if (o.resumeFails && count <= o.resumeFails) throw leaky('57014'); h_state.resumedAt = t; return []; },
  };
  return base;
}
let h_state = {};

test('tick: guards close first; any of them is SKIP with its code and the tick is not touched (no pause, no resume)', async () => {
  const cases = [
    ['no_customer', { customerId: '' }, {}],
    ['no_customer', { customerId: 'a b' }, {}],
    ['no_customer', {}, { customer: () => [] }],
    ['other_customers', {}, { otherActive: () => 2 }],
    ['tick_off', {}, { tickOff: true }],
    ['already_problem', {}, { problemsAlready: true }],
    ['other_customers', {}, { otherActive: (count) => (count >= 2 ? 1 : 0) }], // appears between the first check and the re-check before the pause
  ];
  for (const [code, args, over] of cases) {
    h_state = {};
    const hd = tickHandlers(over);
    if (over.customer) hd.customer = over.customer;
    const h = harness(hd);
    const r = await db.runTick(h.args(args));
    assert.equal(step(r, 5).status, 'SKIP', code);
    assert.equal(step(r, 5).code, code);
    assert.equal(h.count('pause'), 0, `${code}: no pause`);
    assert.equal(h.count('resume'), 0, `${code}: no resume`);
  }
});

test('tick: the guard is read again right before the pause (two reads of other customers and of the tick, then the pause)', async () => {
  h_state = {};
  const h = harness(tickHandlers());
  await db.runTick(h.args());
  const names = h.rec.queries.map((q) => q.name);
  const pauseAt = names.indexOf('pause');
  assert.ok(pauseAt > 0);
  assert.ok(names.slice(0, pauseAt).filter((n) => n === 'otherActive').length >= 2);
  assert.ok(names.slice(0, pauseAt).filter((n) => n === 'tickActive').length >= 2);
});

test('tick: PASS = PROBLEM seen, resumed, OK again and the heartbeat moved; pause once, resume once, in that order', async () => {
  h_state = {};
  const h = harness(tickHandlers());
  const r = await db.runTick(h.args());
  assert.equal(r.job, 'db-tick');
  assert.equal(step(r, 5).status, 'PASS');
  assert.equal(h.count('pause'), 1);
  assert.equal(h.count('resume'), 1);
  const names = h.rec.queries.map((q) => q.name);
  assert.ok(names.indexOf('pause') < names.indexOf('resume'));
  assert.ok(step(r, 5).sec >= 120);
  assert.deepEqual(h.rec.queries.find((q) => q.name === 'problems').params, [db.TICK_JOBS]);
});

test('tick: PROBLEM never shows within 6 minutes is FAIL no_problem, and the tick is resumed', async () => {
  h_state = {};
  const h = harness(tickHandlers({ noProblem: true }));
  const r = await db.runTick(h.args());
  assert.equal(step(r, 5).status, 'FAIL');
  assert.equal(step(r, 5).code, 'no_problem');
  assert.ok(h_state.resumedAt != null, 'resumed');
  assert.ok(h_state.resumedAt - h_state.pausedAt >= 360 && h_state.resumedAt - h_state.pausedAt <= 400);
});

test('tick: no recovery within 3 minutes after the resume is FAIL no_recovery', async () => {
  h_state = {};
  const h = harness(tickHandlers({ noRecovery: true }));
  const r = await db.runTick(h.args());
  assert.equal(step(r, 5).code, 'no_recovery');
  assert.ok(h.clock.t - h_state.resumedAt >= 180 && h.clock.t - h_state.resumedAt <= 215);
});

test('tick: a failed pause is FAIL pause_failed with no leak, and a resume is still attempted', async () => {
  h_state = {};
  const h = harness(tickHandlers({ pauseFails: true }));
  const r = await db.runTick(h.args());
  assert.equal(step(r, 5).code, 'pause_failed');
  assert.ok(h.count('resume') >= 1);
  assertNoLeak(h, r);
});

test('tick: a connection that drops after the pause is replaced and the tick is resumed anyway', async () => {
  h_state = {};
  const hd = tickHandlers();
  let dropped = false;
  const inner = hd.problems;
  hd.problems = (ctx) => { if (ctx.client === 1 && h_state.pausedAt != null && !dropped) { dropped = true; throw leaky('08006'); } return inner(ctx); };
  const h = harness(hd);
  const r = await db.runTick(h.args());
  assert.equal(step(r, 5).status, 'FAIL');
  assert.equal(step(r, 5).code, 'db');
  assert.ok(h_state.resumedAt != null, 'resumed');
  assert.ok(h.rec.connects >= 2, 'a new connection was opened to resume');
  assertNoLeak(h, r);
});

// ------------------------------------------------------------------ cleanup / resume
test('cleanup: resume, then read active = true back: tick ON', async () => {
  h_state = {};
  const h = harness({ ...tickHandlers(), tickActive: () => [{ active: h_state.resumedAt != null }] });
  const r = await db.runCleanup(h.args());
  assert.equal(r.job, 'cleanup-db');
  assert.deepEqual(r.cleanup, { tick: 'ON' });
  assert.equal(h.count('resume'), 1);
});

test('cleanup: a resume that fails twice is tried a third time and then confirmed', async () => {
  h_state = {};
  const h = harness({ ...tickHandlers({ resumeFails: 2 }), tickActive: () => [{ active: h_state.resumedAt != null }] });
  const r = await db.runCleanup(h.args());
  assert.equal(h.count('resume'), 3);
  assert.deepEqual(r.cleanup, { tick: 'ON' });
});

test('cleanup: if active is still false after three tries the tick is OFF (not a guess)', async () => {
  h_state = {};
  const h = harness({ ...tickHandlers(), resume: () => [], tickActive: () => [{ active: false }] });
  const r = await db.runCleanup(h.args());
  assert.equal(h.count('resume'), 3);
  assert.deepEqual(r.cleanup, { tick: 'OFF' });
});

test('cleanup: no connection is UNKNOWN, never ON, and shows no host or password', async () => {
  const h = harness(tickHandlers(), { connectError: true });
  const r = await db.runCleanup(h.args());
  assert.deepEqual(r.cleanup, { tick: 'UNKNOWN' });
  assertNoLeak(h, r);
});

test('cleanup runs the resume even when nothing else ran (no customer id needed)', async () => {
  h_state = {};
  const h = harness({ ...tickHandlers(), tickActive: () => [{ active: h_state.resumedAt != null }] });
  const r = await db.runCleanup({ connect: h.connect, sleep: h.sleep, now: h.now, log: h.log });
  assert.equal(r.cleanup.tick, 'ON');
});

test('nothing in any scenario wrote anything but the two statements (the fake rejects any other text)', async () => {
  h_state = {};
  const h = harness({ ...tickHandlers(), ...readHandlers() });
  await db.runRead(h.args());
  await db.runTick(h.args());
  const written = new Set(h.rec.queries.filter((q) => WRITES.includes(q.name)).map((q) => q.name));
  for (const w of written) assert.ok(WRITES.includes(w));
});

// ------------------------------------------------------------------ #443 docs-auditor A1: tell the workflow whether the tick was paused
test('tick: result.paused is false for every guard SKIP and a database error before the pause', async () => {
  for (const over of [{ tickOff: true }, { problemsAlready: true }, { otherActive: () => 2 }]) {
    h_state = {};
    const r = await db.runTick(harness(tickHandlers(over)).args());
    assert.equal(step(r, 5).status, 'SKIP');
    assert.strictEqual(r.paused, false);
  }
  h_state = {};
  const r = await db.runTick(harness({ ...tickHandlers(), customer: () => { throw leaky('08006'); } }).args());
  assert.strictEqual(r.paused, false);
  assert.strictEqual((await db.runTick(harness(tickHandlers()).args({ customerId: '' }))).paused, false);
});

test('tick: result.paused is true once the pause went out (PASS, no_problem, and a failed pause that may have reached the database)', async () => {
  for (const over of [{}, { noProblem: true }, { pauseFails: true }]) {
    h_state = {};
    const r = await db.runTick(harness(tickHandlers(over)).args());
    assert.strictEqual(r.paused, true, JSON.stringify(over));
  }
});
