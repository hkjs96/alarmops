// preflight job `db`: read-only check of the dev database (pg_cron job, cron response, Vault secret name, tick heartbeats).
// Everything runs inside one READ ONLY transaction that is rolled back; each item sits in its own savepoint. Nothing is written.
// Output rules: no host, user, password, command text or response body. An error shows its SQLSTATE code only.
// Tests: node --test .github/scripts/preflight-db.test.mjs   (the tests need no node_modules; pg is imported inside main() only)
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Copy of TICK_JOBS in packages/core/src/tick.ts without 'retention' (daily job, judged separately). The test compares the two.
export const TICK_JOBS = ['group', 'reconcile', 'escalation', 'notify'];
// Copy of HEARTBEAT_STALE_SEC in packages/core/src/tick.ts (3 minutes, API-CONTRACT.md). The test compares the two.
export const HEARTBEAT_STALE_SEC = 180;
export const HTTP_RECENT_MIN = 10;
// Copy of SUPABASE_ROOT_2021_CA in packages/core/src/dbTls.ts (this script must not import @alarmops/core). The test compares the two.
export const CA = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----
`;

const SSL_PARAMS = new Set(['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'sslpassword', 'ssl', 'sslnegotiation', 'uselibpqcompat']);

// Copy of stripSslParams in packages/core/src/dbTls.ts: pg would let a URL's sslmode replace the ssl object below.
export function stripSslParams(url) {
  try { new URL(url); } catch { throw new Error('connection string is not a valid URL'); }
  const hashAt = url.indexOf('#');
  const head = hashAt === -1 ? url : url.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const q = head.indexOf('?');
  if (q === -1) return url;
  const kept = head.slice(q + 1).split('&').filter((pair) => {
    if (pair === '') return false;
    const raw = pair.split('=')[0] ?? '';
    let key = raw;
    try { key = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch { /* keep raw */ }
    return !SSL_PARAMS.has(key.toLowerCase());
  });
  return head.slice(0, q) + (kept.length ? '?' + kept.join('&') : '') + hash;
}

const SETUP = 'GO-LIVE 3단계';
const ITEM_IDS = [...TICK_JOBS.map((j) => `heartbeat.${j}`), 'heartbeat.retention', 'cron.job', 'cron.response', 'vault.tick_secret'];

// Only the SQLSTATE code of an error is ever shown (never the message, which can carry a host or a user name).
export function sqlState(e) {
  const c = e && typeof e === 'object' ? e.code : undefined;
  return typeof c === 'string' && /^[A-Z0-9]{5}$/.test(c) ? c : 'UNKNOWN';
}

function errorHint(code) {
  if (code === '28P01' || code === '28000') return '비밀번호·사용자 확인(SETUP-SUPABASE)';
  if (code === '3F000' || code === '42P01') return 'pg_cron·pg_net·Vault 확장이 없음(3단계 확장 켜기)';
  if (code === '57014') return '조회 시간 초과';
  return 'DB 연결·권한 확인(SETUP-SUPABASE)';
}

const ok = (id, detail) => ({ id, ok: true, detail });
const ng = (id, detail) => ({ id, ok: false, detail });

// ---- pure judgments (row shapes: see the test header)
export function judgeHeartbeat(job, rows) {
  const id = `heartbeat.${job}`;
  const row = (rows ?? []).find((r) => r && r.name === job);
  if (job === 'retention') {
    // daily job: no row or an old finish is fine; only ERROR (degraded) is not
    if (row && row.lastStatus === 'ERROR') return ng(id, `lastStatus=ERROR → ${SETUP} 막혔을 때 표(TickHeartbeat)`);
    return ok(id, row ? `lastStatus=${String(row.lastStatus)}` : '행 없음(매일 1회 작업, 정상)');
  }
  if (!row) return ng(id, `TickHeartbeat 행 없음 → ${SETUP} 막혔을 때 표(TickHeartbeat가 안 바뀜)`);
  const age = row.ageSec;
  if (row.lastFinishedAt == null || typeof age !== 'number' || Number.isNaN(age)) return ng(id, `끝난 기록 없음 → ${SETUP} 막혔을 때 표(TickHeartbeat가 안 바뀜)`);
  if (age > HEARTBEAT_STALE_SEC) return ng(id, `${Math.round(age)}초 전이 마지막(기준 ${HEARTBEAT_STALE_SEC}초) → ${SETUP} 막혔을 때 표(TickHeartbeat가 안 바뀜)`);
  if (row.lastStatus !== 'OK') return ng(id, `lastStatus=${String(row.lastStatus)} → ${SETUP} 막혔을 때 표(lastStatus가 ERROR)`);
  return ok(id, `${Math.round(age)}초 전, OK`);
}

export function judgeCronJob(rows) {
  const id = 'cron.job';
  const jobs = rows ?? [];
  if (jobs.length === 0) return ng(id, 'alarmops-tick 작업 없음 → 3-5(cron 등록)');
  if (jobs.length > 1) return ng(id, `alarmops-tick 작업이 ${jobs.length}개(1개여야 함) → 3-5`);
  const j = jobs[0];
  if (j.active !== true) return ng(id, '작업이 꺼져 있음(active=false) → 3-5');
  if (typeof j.command !== 'string' || j.command.includes('<console-host>')) return ng(id, '명령에 <console-host> 자리표시자가 남아 있음 → 3-5');
  return ok(id, '작업 1개, 켜짐, 자리표시자 없음');
}

export function judgeCronResponse(rows) {
  const id = 'cron.response';
  const row = (rows ?? [])[0];
  if (!row || typeof row.ageSec !== 'number' || row.ageSec > HTTP_RECENT_MIN * 60) return ng(id, `최근 ${HTTP_RECENT_MIN}분 안 응답 없음 → 3-5`);
  const code = Number(row.status_code);
  if (code === 200) return ok(id, '최근 응답 200');
  if (code === 401) return ng(id, 'HTTP 401: Vault tick_secret ≠ Vercel TICK_SECRET (3단계 막혔을 때 표)');
  return ng(id, `HTTP ${Number.isInteger(code) ? code : '?'} → 3-5`);
}

export function judgeVault(rows) {
  const id = 'vault.tick_secret';
  const n = Number((rows ?? [])[0]?.count);
  if (n === 1) return ok(id, 'tick_secret 이름 1개(값은 읽지 않음)');
  return ng(id, `Vault에 tick_secret ${Number.isFinite(n) ? n : '?'}개(1개여야 함) → 3-5`);
}

export function renderSummary(items) {
  const lines = ['## preflight: DB', '', '| 항목 | 결과 | 조치·상세 |', '| --- | --- | --- |'];
  for (const i of items) lines.push(`| ${i.id} | ${i.ok ? 'OK' : 'NG'} | ${String(i.detail).replace(/\|/g, '/')} |`);
  lines.push('', 'heartbeat는 /health보다 엄격합니다(lastStatus=ERROR도 NG). /health는 OK인데 이 표는 NG일 수 있습니다(GO-LIVE 4-7).');
  return lines.join('\n') + '\n';
}

// ---- the checks. connect() -> client { query, end }
export async function runDbPreflight({ connect }) {
  let client;
  try {
    client = await connect();
  } catch (e) {
    const hint = errorHint(sqlState(e));
    const items = ITEM_IDS.map((id) => ng(id, `DB 연결 실패(${sqlState(e)}) → ${hint}`));
    return { exitCode: 1, items, summary: renderSummary(items) };
  }
  const items = [];
  const step = async (id, sql, judge) => {
    try {
      await client.query('SAVEPOINT sp');
      const res = await client.query(sql);
      items.push(judge(res.rows));
    } catch (e) {
      const code = sqlState(e);
      items.push(ng(id, `조회 실패(${code}) → ${errorHint(code)}`));
      try { await client.query('ROLLBACK TO SAVEPOINT sp'); } catch { /* the final ROLLBACK ends the transaction */ }
    }
  };
  let began = false;
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    began = true;
    await client.query("SET LOCAL statement_timeout = '5s'");
    const hbSql = 'SELECT "name"::text AS "name", "lastStatus"::text AS "lastStatus", "lastFinishedAt", extract(epoch from (now() - "lastFinishedAt"))::float8 AS "ageSec" FROM "TickHeartbeat"';
    // one query, judged per job: a failure marks all five NG
    let hbRows = null;
    let hbErr = null;
    try {
      await client.query('SAVEPOINT sp');
      hbRows = (await client.query(hbSql)).rows;
    } catch (e) {
      hbErr = sqlState(e);
      try { await client.query('ROLLBACK TO SAVEPOINT sp'); } catch { /* see above */ }
    }
    for (const job of [...TICK_JOBS, 'retention']) {
      items.push(hbErr ? ng(`heartbeat.${job}`, `조회 실패(${hbErr}) → ${errorHint(hbErr)}`) : judgeHeartbeat(job, hbRows));
    }
    await step('cron.job', "SELECT jobname, active, command FROM cron.job WHERE jobname = 'alarmops-tick'", judgeCronJob);
    await step('cron.response', `SELECT status_code, extract(epoch from (now() - created))::float8 AS "ageSec" FROM net._http_response WHERE created > now() - interval '${HTTP_RECENT_MIN} minutes' ORDER BY created DESC LIMIT 1`, judgeCronResponse);
    await step('vault.tick_secret', "SELECT count(*) FROM vault.secrets WHERE name = 'tick_secret'", judgeVault);
  } catch (e) {
    const code = sqlState(e);
    for (const id of ITEM_IDS) if (!items.some((i) => i.id === id)) items.push(ng(id, `조회 실패(${code}) → ${errorHint(code)}`));
  } finally {
    if (began) { try { await client.query('ROLLBACK'); } catch { /* connection already gone */ } }
    try { await client.end(); } catch { /* ignore */ }
  }
  return { exitCode: items.every((i) => i.ok) ? 0 : 1, items, summary: renderSummary(items) };
}

async function main() {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  const { default: pg } = await import('pg');
  const connect = async () => {
    if (!url) throw new Error('no connection string');
    const client = new pg.Client({ connectionString: stripSslParams(url), ssl: { rejectUnauthorized: true, ca: CA }, connectionTimeoutMillis: 10000 });
    // A dropped connection emits 'error' on the client; swallow it so Node never prints its message (which may name the host).
    client.on('error', () => {});
    await client.connect();
    return client;
  };
  const res = await runDbPreflight({ connect });
  process.stdout.write(res.summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, res.summary);
  process.exitCode = res.exitCode;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.log('preflight-db: unexpected error'); process.exit(1); });
}
