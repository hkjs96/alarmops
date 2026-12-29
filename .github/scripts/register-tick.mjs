// Registers the 1-minute tick (db/sql/tick-cron.sql: pg_cron + pg_net call POST /api/internal/tick, D-23) in the dev
// database. It is the last step of .github/workflows/dev-db.yml and runs after the migrations were applied.
// Guide: docs/GO-LIVE.md 3-5. Tests: node --test .github/scripts/register-tick.test.mjs
//
// Env in (this step only, see dev-db.yml):
//   CONSOLE_ORIGIN       GitHub variable (environment dev): https://<project>.vercel.app, the same value as the Vercel variable.
//                        Not a secret. Unset or blank -> the step is skipped with a warning (exit 0), nothing is run.
//   DIRECT_URL           secret DEV_DIRECT_URL (session connection, port 5432). Split into PG* variables for psql; neither the
//                        URL nor its parts are written to the summary, and psql never sees DIRECT_URL, DATABASE_URL or
//                        CONSOLE_ORIGIN.
//   GITHUB_STEP_SUMMARY  path of the job summary file (optional)
//
// Output: every ::add-mask:: line first (the whole URL, password and user encoded and decoded, DB host, console host),
// then psql's own output (job log only, masked there). The summary holds fixed sentences and the psql exit code only.
// psql is started without a shell (argument array), so no value is ever parsed as a command, and by its fixed path (/usr/bin/psql,
// pg-guard.mjs), not from PATH. sslmode disable/allow/prefer is refused unless the host is localhost (#349).
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isEntryStrict } from './entry-guard.mjs';
import { psqlEnv, resolvePsql, runPsql, sslVerdict } from './pg-guard.mjs';

const SQL_FILE = fileURLToPath(new URL('../../db/sql/tick-cron.sql', import.meta.url));
// #325: the tick secret goes to this host every minute, so the form is strict: https:// + a lowercase dotted DNS name, nothing else.
// The last label must start with a letter (no IPv4 literal), there is no port, path (not even a trailing "/"), query, fragment,
// user info, IPv6 literal, whitespace or control character, and no single-label host (localhost).
const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
const HOST_RE = `(${LABEL}\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?`;
const ORIGIN_RE = new RegExp(`^https://(${HOST_RE})$`);

/** Why a CONSOLE_ORIGIN value is refused. Returns a fixed reason code only, never a part of the value. */
export function originReason(raw) {
  const m = ORIGIN_RE.exec(raw);
  if (m && m[1].length <= 253) return null;
  if (m) return 'too_long';
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return 'whitespace';
  if (!raw.startsWith('https://')) return 'scheme';
  const rest = raw.slice('https://'.length);
  const auth = rest.split(/[/?#]/, 1)[0];
  if (auth.includes('@')) return 'userinfo';
  if (/^\[/.test(auth)) return 'ip';
  if (rest.length > auth.length) return rest[auth.length] === '/' ? 'path' : rest[auth.length] === '?' ? 'query' : 'fragment';
  if (/:\d*$/.test(auth)) return 'port';
  if (/[A-Z]/.test(auth)) return 'uppercase';
  if (/^\d+(\.\d+){3}$/.test(auth)) return 'ip';
  if (!auth.includes('.')) return 'no_dot';
  return 'format';
}

const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const STOP = "An earlier registration stays and keeps running. To stop it: select cron.unschedule('alarmops-tick').";
const summary = (...lines) => {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
};

/** Runs the step. Exits the process. `testPsql` is for importing tests only; the entry point below passes nothing. */
export function main({ psql: testPsql } = {}) {
  const rawUrl = process.env.DIRECT_URL || '';
  const rawOriginUntrimmed = process.env.CONSOLE_ORIGIN || '';
  const rawOrigin = rawOriginUntrimmed.trim();

  // ---- parse (nothing is printed yet) ----
  let db = null;
  if (rawUrl && !/\s/.test(rawUrl)) {
    try {
      const u = new URL(rawUrl);
      const port = u.port ? Number(u.port) : 5432;
      if (['postgresql:', 'postgres:'].includes(u.protocol) && u.hostname && u.username && u.password && port > 0 && port < 65536 && u.pathname.length >= 2) {
        db = {
          url: u,
          host: u.hostname.replace(/^\[|\]$/g, ''),
          port: String(port),
          user: safeDecode(u.username),
          password: safeDecode(u.password),
          name: safeDecode(u.pathname.slice(1)),
          sslmode: u.searchParams.get('sslmode'),
        };
      }
    } catch {
      db = null;
    }
  }
  const originReasonCode = rawOrigin ? originReason(rawOriginUntrimmed) : null;
  const consoleHost = rawOrigin && !originReasonCode ? rawOriginUntrimmed.slice('https://'.length) : null;

  // ---- masks first: whatever follows in the log is already covered ----
  const mask = new Set();
  if (rawUrl) mask.add(rawUrl);
  if (db) {
    for (const part of [db.url.password, db.password, db.url.hostname, db.url.host, db.host]) if (part) mask.add(part);
    // The pooled user name carries the project id (postgres.<id>); a bare "postgres" is left readable.
    if (db.url.username !== 'postgres') mask.add(db.url.username);
    if (db.user !== 'postgres') mask.add(db.user);
  }
  if (consoleHost) mask.add(consoleHost);
  for (const value of mask) for (const line of String(value).split(/\r?\n/)) if (line.trim().length >= 4) console.log(`::add-mask::${line}`);

  // ---- CONSOLE_ORIGIN ----
  if (!rawOrigin) {
    console.log(`::warning::Tick not registered: GitHub variable CONSOLE_ORIGIN (environment dev) is not set. See docs/GO-LIVE.md 3-5. ${STOP}`);
    summary(
      '### dev tick',
      '',
      'Tick not registered: GitHub variable CONSOLE_ORIGIN (environment dev) is not set. The migrations are not affected.',
      'Set it as described in docs/GO-LIVE.md 3-5 (step 3), then start a new dev-db run (Run workflow, not Re-run).',
      STOP,
    );
    process.exit(0);
  }
  if (!consoleHost) {
    console.log(`::error::GitHub variable CONSOLE_ORIGIN (environment dev) is not https://<host> (reason=${originReasonCode}). Nothing was registered. ${STOP}`);
    summary(
      '### dev tick',
      '',
      `Tick not registered: GitHub variable CONSOLE_ORIGIN (environment dev) is not https://<host>: reason=${originReasonCode} (lowercase host with a dot; no path, trailing "/", port, query, fragment, user info, IP address or whitespace).`,
      'Fix the variable as described in docs/GO-LIVE.md 3-5, then start a new dev-db run (Run workflow, not Re-run). The migrations are not affected.',
      STOP,
    );
    process.exit(1);
  }

  // ---- DIRECT_URL ----
  const sslmode = db?.sslmode ?? 'require';
  const ssl = db ? sslVerdict(sslmode, db.host) : 'invalid';
  if (ssl === 'weak') {
    console.log('::error::The sslmode of DIRECT_URL (secret DEV_DIRECT_URL) is below require and the host is not localhost. Nothing was registered.');
    summary(
      '### dev tick',
      '',
      'Tick not registered: the sslmode of secret DEV_DIRECT_URL is disable, allow or prefer, and the host is not localhost. Use sslmode=require or stronger (docs/SETUP-SUPABASE.md, step 4). The migrations are not affected.',
    );
    process.exit(1);
  }
  if (ssl !== 'ok') {
    console.log('::error::DIRECT_URL (secret DEV_DIRECT_URL) is missing or is not a valid connection string. Nothing was registered.');
    summary(
      '### dev tick',
      '',
      'Tick not registered: secret DEV_DIRECT_URL is missing or is not a valid connection string (docs/SETUP-SUPABASE.md, step 4). The migrations are not affected.',
    );
    process.exit(1);
  }

  // ---- psql ----
  // The psql of the runner image by its fixed path, never from PATH (pg-guard.mjs).
  const psql = resolvePsql(testPsql);
  if (!psql) {
    console.log('::error::psql was not found on the runner. Nothing was registered.');
    summary('### dev tick', '', 'Tick not registered: psql was not found on the runner. The migrations are not affected. See docs/GO-LIVE.md 3-5.');
    process.exit(1);
  }

  const env = psqlEnv(process.env);
  Object.assign(env, {
    PGHOST: db.host,
    PGPORT: db.port,
    PGUSER: db.user,
    PGPASSWORD: db.password,
    PGDATABASE: db.name,
    PGSSLMODE: sslmode,
  });
  const r = runPsql(psql, ['-X', '-v', 'ON_ERROR_STOP=1', '-v', `console_host=${consoleHost}`, '-f', SQL_FILE], { env, stdio: 'inherit' });

  if (r.status === 0) {
    console.log('tick registered');
    summary('### dev tick', '', 'tick registered: the job alarmops-tick runs every minute (check TickHeartbeat as in docs/GO-LIVE.md 3-5, step 4).');
    process.exit(0);
  }
  const code = r.status === null ? 'none' : String(r.status);
  console.log(`::error::migrations were applied, tick was not registered (psql exit code ${code}). See the log of this step and docs/GO-LIVE.md 3-5.`);
  summary(
    '### dev tick',
    '',
    `migrations were applied, tick was not registered (psql exit code ${code}).`,
    'The step log has the psql message. Follow the matching row of the table "막혔을 때" in docs/GO-LIVE.md 3-5, then start a new dev-db run (Run workflow, not Re-run). Nothing in the cron job changed (one transaction).',
  );
  process.exit(1);
}

if (isEntryStrict(import.meta.url, process.argv[1])) main();
