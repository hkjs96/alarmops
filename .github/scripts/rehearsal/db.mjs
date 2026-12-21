// Database side of the automatic rehearsal (#334, D-70). Runs only against the dev database (environment `dev`).
//   node .github/scripts/rehearsal/db.mjs precheck   step 0: the test customer, the tick job and the call order (READ ONLY)
//   node .github/scripts/rehearsal/db.mjs read       steps 2-4: incident, call records, automatic resolution (READ ONLY)
//   node .github/scripts/rehearsal/db.mjs tick       step 5: guard, stop the tick, wait for the watcher, resume (the only job that stops the tick)
//   node .github/scripts/rehearsal/db.mjs cleanup    resume the tick and read `active` back (always runs, also after a cancel)
//   node .github/scripts/rehearsal/db.mjs resume     the same resume for a person who finds the tick stopped (rehearsal-resume-tick.yml)
// Environment: DIRECT_URL / DATABASE_URL (masked by mask-db-urls.mjs before this runs), REHEARSAL_CUSTOMER_ID, RESULT_FILE, GITHUB_OUTPUT.
// Rules: every statement is a constant below and every value is bound ($n). Every read is its own BEGIN TRANSACTION READ ONLY with
// statement_timeout and lock_timeout of 10 s, rolled back. The only writes are SQL.pause and SQL.resume (GO-LIVE 5-3). Every read of a
// customer table carries "customerId" = $1. A database error is shown as `Class:CODE` only (lib.errorClass), never its message.
// Tests: node --test .github/scripts/rehearsal/db.test.mjs
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isEntryStrict } from '../entry-guard.mjs';
import { CA, stripSslParams } from '../preflight-db.mjs';
import {
  ALARM_NAME_PREFIX, HOLD_SEC, LIMIT_SEC, POLL_SEC, defaultSleep, errorClass, isBusinessHours, isSafeId, isValidCustomerId,
  loadHolidays, secondsSince, writeResult,
} from './lib.mjs';

// Copy of TICK_JOBS in packages/core/src/tick.ts without 'retention' (daily job). The test compares the two.
export const TICK_JOBS = ['group', 'reconcile', 'escalation', 'notify'];
export const WRITE_NAMES = ['pause', 'resume'];

const join = (...parts) => parts.join(' ');
export const SQL = {
  customer: 'SELECT "status"::text AS "status" FROM "Customer" WHERE "id" = $1',
  // The customer statuses the tick pages for are the ones packages/core/src/tick.ts compares with 'ACTIVE' (D-43). The test compares the literal.
  otherActive: 'SELECT count(*)::int AS "n" FROM "Customer" WHERE "status" = \'ACTIVE\' AND "id" <> $1',
  tickActive: 'SELECT "active" FROM cron.job WHERE jobname = \'alarmops-tick\'',
  reachable: join(
    'SELECT count(*)::int AS "n" FROM "Responder" r JOIN "Contact" c ON c."id" = r."contactId"',
    'WHERE r."customerId" = $1 AND r."role" = \'PAGEABLE\' AND c."active"',
    'AND (c."emailVerifiedAt" IS NOT NULL OR c."slackVerifiedAt" IS NOT NULL OR c."phoneVerifiedAt" IS NOT NULL)',
  ),
  incidentByAlarm: join(
    'SELECT i."id" AS "id" FROM "Incident" i',
    'JOIN "IncidentAlert" ia ON ia."incidentId" = i."id"',
    'JOIN "Alert" a ON a."id" = ia."alertId"',
    'JOIN "ManagedAlarm" m ON m."resourceId" = a."resourceId" AND m."metricKey" = a."metricKey"',
    'WHERE i."customerId" = $1 AND a."customerId" = $1 AND m."customerId" = $1',
    'AND starts_with(m."alarmName", $2) AND i."triggeredAt" >= $3::timestamptz',
    'ORDER BY i."triggeredAt" DESC LIMIT 1',
  ),
  incident: 'SELECT "status"::text AS "status", "resolvedVia"::text AS "resolvedVia", "resolvedAt" FROM "Incident" WHERE "customerId" = $1 AND "id" = $2',
  sent: join(
    'SELECT "channel"::text AS "channel", count(*)::int AS "n" FROM "NotificationLog"',
    'WHERE "customerId" = $1 AND "incidentId" = $2 AND "status" = \'SENT\' GROUP BY "channel"',
  ),
  sentAfter: join(
    'SELECT count(*)::int AS "n" FROM "NotificationLog"',
    'WHERE "customerId" = $1 AND "incidentId" = $2 AND "status" = \'SENT\' AND "at" > $3::timestamptz',
  ),
  problems: 'SELECT count(*)::int AS "n" FROM "MonitorAlertState" WHERE "state" = \'PROBLEM\' AND "name" = ANY($1::text[])',
  heartbeatAfter: 'SELECT count(*)::int AS "n" FROM "TickHeartbeat" WHERE "name" = ANY($1::text[]) AND "lastFinishedAt" > $2::timestamptz',
  // The two sentences of GO-LIVE 5-3 (감시자 시험). Development database only, owner connection, started by a person (D-70, 12/21 보정).
  pause: "select cron.alter_job((select jobid from cron.job where jobname = 'alarmops-tick'), active := false)",
  resume: "select cron.alter_job((select jobid from cron.job where jobname = 'alarmops-tick'), active := true)",
};

// ------------------------------------------------------------------ database helpers
async function ro(client, name, params = []) {
  await client.query('BEGIN TRANSACTION READ ONLY');
  try {
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SET LOCAL lock_timeout = '10s'");
    return (await client.query(SQL[name], params)).rows;
  } finally {
    try { await client.query('ROLLBACK'); } catch { /* the connection is gone; the caller sees the first error */ }
  }
}

async function write(client, name) {
  if (!WRITE_NAMES.includes(name)) throw new Error('not a write statement');
  await client.query("SET statement_timeout = '10s'");
  await client.query("SET lock_timeout = '10s'");
  await client.query(SQL[name]);
}

const end = async (client) => { try { await client?.end(); } catch { /* ignore */ } };
const base = ({ connect, customerId, sleep = defaultSleep, now = () => new Date(), log = (l) => console.log(l), holidays }) => ({ connect, customerId, sleep, now, log, holidays });
const iso = (d) => (d instanceof Date ? d : new Date(d)).toISOString();

async function poll(fn, limitSec, { sleep, now }) {
  const t0 = now();
  for (;;) {
    const value = await fn();
    const sec = secondsSince(now, t0);
    if (value) return { value, sec };
    if (sec >= limitSec) return { value: null, sec };
    await sleep(POLL_SEC * 1000);
  }
}

const pass = (id, sec, extra = {}) => ({ id, status: 'PASS', sec, ...extra });
const fail = (id, sec, code) => ({ id, status: 'FAIL', sec, code });
const skip = (id, code) => ({ id, status: 'SKIP', sec: 0, code });
const say = (log, s) => log(`${s.id}단계: ${s.status}${s.code ? ` (${s.code})` : ''} (${s.sec}초)`);

// ------------------------------------------------------------------ step 0
export async function runPrecheck(deps) {
  const { connect, customerId, now, log } = base(deps);
  const t0 = now();
  const done = (s) => { say(log, s); return { job: 'precheck-db', steps: [s] }; };
  if (!isValidCustomerId(customerId)) return done(fail(0, 0, 'customer'));
  let client;
  try {
    client = await connect();
    const c = await ro(client, 'customer', [customerId]);
    if (c.length === 0) return done(fail(0, secondsSince(now, t0), 'customer'));
    if (c[0].status !== 'ACTIVE') return done(fail(0, secondsSince(now, t0), 'status'));
    const t = await ro(client, 'tickActive');
    if (t[0]?.active !== true) return done(fail(0, secondsSince(now, t0), 'tick_off'));
    const r = await ro(client, 'reachable', [customerId]);
    if (!(Number(r[0]?.n) >= 1)) return done(fail(0, secondsSince(now, t0), 'unreachable'));
    return done(pass(0, secondsSince(now, t0)));
  } catch (e) {
    log(`0단계 DB 오류: ${errorClass(e)}`);
    return done(fail(0, secondsSince(now, t0), 'db'));
  } finally {
    await end(client);
  }
}

// ------------------------------------------------------------------ steps 2-4
export async function runRead(deps) {
  const { connect, customerId, sleep, now, log, holidays } = base(deps);
  const job = 'db-read';
  const start = now();
  const since = new Date(start.getTime() - 120_000); // an incident of this run is newer than the start (with a little clock skew)
  const holdEnd = new Date(start.getTime() + HOLD_SEC * 1000);
  const steps = [];
  const out = (extra = {}) => { steps.sort((a, b) => a.id - b.id); steps.forEach((s) => say(log, s)); return { job, steps, ...extra }; };
  const prevFailed = () => [3, 4].filter((id) => !steps.some((s) => s.id === id)).forEach((id) => steps.push(skip(id, 'prev_failed')));
  if (!isValidCustomerId(customerId)) { steps.push(fail(2, 0, 'customer')); prevFailed(); return out(); }
  let client;
  let incidentId;
  try {
    client = await connect();
    // step 2: the incident of the test alarm
    const s2 = await poll(async () => {
      const rows = await ro(client, 'incidentByAlarm', [customerId, ALARM_NAME_PREFIX, since.toISOString()]);
      return rows[0] ?? null;
    }, LIMIT_SEC.s2, { sleep, now });
    if (!s2.value) { steps.push(fail(2, s2.sec, 'none')); prevFailed(); return out(); }
    if (!isSafeId(s2.value.id)) { steps.push(fail(2, s2.sec, 'bad_id')); prevFailed(); return out(); }
    incidentId = s2.value.id;
    steps.push(pass(2, s2.sec));
  } catch (e) {
    log(`2단계 DB 오류: ${errorClass(e)}`);
    steps.push(fail(2, secondsSince(now, start), 'db'));
    prevFailed();
    await end(client);
    return out();
  }
  try {
    // step 3: call records. The business-hours decision is made at the start of this step (D-72).
    const t3 = now();
    if (!isBusinessHours(t3, holidays ?? new Set())) {
      steps.push(skip(3, 'off_hours'));
    } else {
      try {
        const s3 = await poll(async () => {
          const rows = await ro(client, 'sent', [customerId, incidentId]);
          const channels = {};
          for (const r of rows) if (/^[A-Z_]{1,20}$/.test(String(r.channel)) && Number(r.n) > 0) channels[r.channel] = Number(r.n);
          return Object.keys(channels).length ? channels : null;
        }, LIMIT_SEC.s3, { sleep, now });
        steps.push(s3.value ? pass(3, s3.sec, { channels: s3.value }) : fail(3, s3.sec, 'none'));
      } catch (e) {
        log(`3단계 DB 오류: ${errorClass(e)}`);
        steps.push(fail(3, secondsSince(now, t3), 'db'));
      }
    }
    // step 4: the hold ends at holdEnd; then the incident must close by itself (resolvedVia AUTO) and no call may follow
    const wait = holdEnd.getTime() - now().getTime();
    if (wait > 0) await sleep(wait);
    const t4 = now();
    let resolved = null;
    let manual = false;
    const s4 = await poll(async () => {
      const rows = await ro(client, 'incident', [customerId, incidentId]);
      const r = rows[0];
      if (r?.status === 'RESOLVED') {
        if (r.resolvedVia === 'AUTO' && r.resolvedAt) { resolved = r; return true; }
        manual = true;
        return true;
      }
      return false;
    }, LIMIT_SEC.s4, { sleep, now });
    if (!s4.value || manual) {
      steps.push(fail(4, secondsSince(now, t4), 'not_resolved'));
    } else {
      await sleep(60_000); // one tick period: a call queued before the resolution would have gone out by now
      const after = await ro(client, 'sentAfter', [customerId, incidentId, iso(resolved.resolvedAt)]);
      steps.push(Number(after[0]?.n) > 0 ? fail(4, secondsSince(now, t4), 'new_calls') : pass(4, secondsSince(now, t4)));
    }
  } catch (e) {
    log(`3~4단계 DB 오류: ${errorClass(e)}`);
    if (!steps.some((s) => s.id === 3)) steps.push(fail(3, 0, 'db'));
    steps.push(fail(4, 0, 'db'));
  } finally {
    await end(client);
  }
  return out({ incidentId });
}

// ------------------------------------------------------------------ resume (step 5 end, cleanup, rehearsal-resume-tick)
/** Resume the tick and read `active` back: up to three tries, each on a new connection. 'ON' | 'OFF' (read back false) | 'UNKNOWN'. */
export async function resumeTick({ connect, sleep = defaultSleep, log = (l) => console.log(l) }) {
  let seenOff = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let client;
    try {
      client = await connect();
      await write(client, 'resume');
      const rows = await ro(client, 'tickActive');
      if (rows[0]?.active === true) return 'ON';
      seenOff = true;
    } catch (e) {
      log(`틱 재개 시도 ${attempt} 실패: ${errorClass(e)}`);
    } finally {
      await end(client);
    }
    if (attempt < 3) await sleep(5000);
  }
  return seenOff ? 'OFF' : 'UNKNOWN';
}

export async function runCleanup(deps) {
  const { connect, sleep, log } = base(deps);
  const tick = await resumeTick({ connect, sleep, log });
  log(`틱: ${tick === 'ON' ? '켜짐' : tick === 'OFF' ? '정지됨' : '확인 못 함'}`);
  return { job: 'cleanup-db', steps: [], cleanup: { tick } };
}

// ------------------------------------------------------------------ step 5
async function guard(client, customerId) {
  const c = await ro(client, 'customer', [customerId]);
  if (c.length === 0) return 'no_customer';
  if (Number((await ro(client, 'otherActive', [customerId]))[0]?.n) > 0) return 'other_customers';
  if ((await ro(client, 'tickActive'))[0]?.active !== true) return 'tick_off';
  if (Number((await ro(client, 'problems', [TICK_JOBS]))[0]?.n) > 0) return 'already_problem';
  return null;
}

export async function runTick(deps) {
  const { connect, customerId, sleep, now, log } = base(deps);
  const job = 'db-tick';
  const t0 = now();
  let paused = false;
  let attempted = false; // the pause statement was sent (it may have reached the database even if it threw)
  const done = (s) => { say(log, s); return { job, steps: [s], paused: attempted }; };
  if (!isValidCustomerId(customerId)) return done(skip(5, 'no_customer'));
  let client;
  let result;
  try {
    client = await connect();
    // The guard is closed: any doubt is a SKIP and the tick is not touched. It is read again right before the stop.
    const first = await guard(client, customerId);
    if (first) return done(skip(5, first));
    const second = await guard(client, customerId);
    if (second) return done(skip(5, second));
    // From here on the tick may be stopped: whatever happens, it is resumed below.
    try {
      attempted = true;
      await write(client, 'pause');
      paused = true;
    } catch (e) {
      log(`틱 정지 실패: ${errorClass(e)}`);
      result = fail(5, secondsSince(now, t0), 'pause_failed');
    }
    if (paused) {
      const seen = await poll(async () => Number((await ro(client, 'problems', [TICK_JOBS]))[0]?.n) > 0, LIMIT_SEC.s5pause, { sleep, now });
      if (!seen.value) result = fail(5, secondsSince(now, t0), 'no_problem');
    }
  } catch (e) {
    log(`5단계 DB 오류: ${errorClass(e)}`);
    result = fail(5, secondsSince(now, t0), 'db');
  } finally {
    await end(client);
  }
  // A failed pause may still have reached the database, so it is resumed here too. A database error before the pause touched
  // nothing here; the job still ends in failure, so cleanup-db runs and resumes (GO-LIVE 4-8 says so).
  const touched = paused || result?.code === 'pause_failed';
  if (!touched) return done(result);
  const tick = await resumeTick({ connect, sleep, log });
  const resumedAt = now();
  if (result) return done(result);
  if (tick !== 'ON') return done(fail(5, secondsSince(now, t0), 'no_recovery'));
  let c2;
  try {
    c2 = await connect();
    const rec = await poll(async () => {
      const p = Number((await ro(c2, 'problems', [TICK_JOBS]))[0]?.n);
      const hb = Number((await ro(c2, 'heartbeatAfter', [TICK_JOBS, resumedAt.toISOString()]))[0]?.n);
      return p === 0 && hb >= TICK_JOBS.length;
    }, LIMIT_SEC.s5resume, { sleep, now });
    return done(rec.value ? pass(5, secondsSince(now, t0)) : fail(5, secondsSince(now, t0), 'no_recovery'));
  } catch (e) {
    log(`5단계 DB 오류: ${errorClass(e)}`);
    return done(fail(5, secondsSince(now, t0), 'db'));
  } finally {
    await end(c2);
  }
}

// ------------------------------------------------------------------ entry
async function realConnect() {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  const { default: pg } = await import('pg');
  if (!url) throw new Error('no connection string');
  const client = new pg.Client({ connectionString: stripSslParams(url), ssl: { rejectUnauthorized: true, ca: CA }, connectionTimeoutMillis: 10000 });
  client.on('error', () => {}); // a dropped connection must not print its message (it can name the host)
  await client.connect();
  return client;
}

async function main() {
  const mode = process.argv[2];
  const common = { connect: realConnect, customerId: process.env.REHEARSAL_CUSTOMER_ID };
  let result;
  if (mode === 'precheck') result = await runPrecheck(common);
  else if (mode === 'read') result = await runRead({ ...common, holidays: loadHolidays(fileURLToPath(new URL('../../../', import.meta.url))) });
  else if (mode === 'tick') result = await runTick(common);
  else if (mode === 'cleanup') result = await runCleanup(common);
  else if (mode === 'resume') {
    const tick = await resumeTick({ connect: realConnect });
    const line = `틱: ${tick === 'ON' ? '켜짐' : tick === 'OFF' ? '정지됨' : '확인 못 함'}`;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## rehearsal-resume-tick\n\n${line}\n`);
    process.exitCode = tick === 'ON' ? 0 : 1;
    return;
  } else { console.log('usage: db.mjs precheck|read|tick|cleanup|resume'); process.exit(2); }
  writeResult(process.env.RESULT_FILE, result);
  // The only value that leaves this job: one incident id that passed isSafeId.
  if (result.incidentId && isSafeId(result.incidentId) && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `incident_id=${result.incidentId}\n`);
  // The second value that leaves a job (db-tick only): true|false, so cleanup-db knows whether the tick was ever paused.
  if (mode === 'tick' && typeof result.paused === 'boolean' && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `paused=${result.paused ? 'true' : 'false'}\n`);
  const bad = result.steps.some((s) => s.status === 'FAIL') || (result.cleanup && result.cleanup.tick !== 'ON');
  process.exitCode = bad ? 1 : 0;
}
if (isEntryStrict(import.meta.url, process.argv[1])) {
  main().catch(() => { console.log('rehearsal db: unexpected error'); process.exit(1); });
}
