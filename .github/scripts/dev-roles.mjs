// Applies db/sql/roles.sql to the dev database and then asks the database whether the privileges of the three login roles
// (alarmops_engine, alarmops_ingest, alarmops_monitor) are the ones db/scripts/roles-expected.mjs lists. A step of
// .github/workflows/dev-db.yml that runs after `prisma migrate deploy` (#346). Tests: node --test .github/scripts/dev-roles.test.mjs
//
// Usage:  node .github/scripts/dev-roles.mjs                 apply roles.sql (one transaction), then check
//         node .github/scripts/dev-roles.mjs --check-only    check only, roles.sql is not run
//         anything else: exit 2, psql is not run
//
// Env in (this step only, see dev-db.yml):
//   DIRECT_URL           secret DEV_DIRECT_URL (session connection, port 5432). Split into PG* variables for psql; the URL is
//                        never a psql argument, and psql never sees DIRECT_URL or DATABASE_URL.
//   GITHUB_STEP_SUMMARY  path of the job summary file (optional)
//
// Output: every ::add-mask:: line first (the whole URL, password and user encoded and decoded, DB host), then psql's own
// output of the apply call (job log only, masked there). The summary holds fixed sentences and the table of checks; the
// role names alarmops_* are not secret. The check output is parsed here and never copied to the log.
// Exit: 0 all equal; 1 differences, configuration error, psql failure or malformed check output; 2 bad argument.
// psql is started without a shell (argument array), so no value is ever parsed as a command, and by its fixed path (/usr/bin/psql,
// pg-guard.mjs), not from PATH. sslmode disable/allow/prefer is refused unless the host is localhost (#349).
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as ROLES from '../../db/scripts/roles-expected.mjs';
import { psqlEnv, resolvePsql, sslVerdict } from './pg-guard.mjs';

const SQL_FILE = fileURLToPath(new URL('../../db/sql/roles.sql', import.meta.url));
const PRIVS = ['SELECT', 'INSERT', 'UPDATE'];
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// ------------------------------------------------------------------------------------------------ pure functions
/**
 * The rows to check: {role, target, privilege, expected:boolean}, keys role|target|privilege are unique.
 * @param expected the namespace of db/scripts/roles-expected.mjs
 */
export function buildChecks(expected = ROLES) {
  const { ALL, SPEC, MONITOR_SPEC, DELETE_TABLES } = expected;
  const specs = { ...SPEC, [expected.MONITOR]: MONITOR_SPEC };
  const out = [];
  const seen = new Set();
  const add = (role, target, privilege, exp) => {
    const k = `${role}|${target}|${privilege}`;
    if (seen.has(k)) throw new Error(`duplicate check ${k}`);
    seen.add(k);
    out.push({ role, target, privilege, expected: exp });
  };
  for (const [role, tables] of Object.entries(specs)) {
    for (const [table, spec] of Object.entries(tables)) {
      for (const priv of PRIVS) {
        const want = spec[priv.toLowerCase()];
        if (want === ALL) add(role, table, priv, true);
        else if (Array.isArray(want)) {
          for (const col of want) add(role, `${table}.${col}`, priv, true);
          add(role, `${table}.(other columns)`, priv, false);
        } else add(role, table, priv, false);
      }
      add(role, table, 'DELETE', (DELETE_TABLES?.[role] ?? []).includes(table));
      add(role, table, 'TRUNCATE', false);
      add(role, table, 'REFERENCES', false);
      add(role, table, 'TRIGGER', false);
    }
    add(role, '(role)', 'BYPASSRLS', true);
    add(role, '(role)', 'SUPERUSER', false);
    // Role attributes of db/sql/roles.sql; the values are the ones test-roles.mjs asserts (roles-expected.mjs, ROLE_ATTRS).
    add(role, '(role)', 'LOGIN', expected.ROLE_ATTRS.canlogin);
    add(role, '(role)', 'CREATEDB', expected.ROLE_ATTRS.createdb);
    add(role, '(role)', 'CONNECTION LIMIT', true); // rolconnlimit = ROLE_ATTRS.connlimit, the number is in the check SQL
    // No privilege of the role carries WITH GRANT OPTION (table, column, schema, database, function, type and default-privilege ACLs; not language, foreign data wrapper, foreign server or large object ACLs): the role could pass it on.
    add(role, '(any object)', 'WITH GRANT OPTION', false);
    for (const [priv, want] of Object.entries(expected.DATABASE_PRIVS)) add(role, 'database', priv, want);
    // The roles are NOINHERIT and roles.sql does not remove memberships, so a role granted to one of them would not show in
    // has_table_privilege but SET ROLE would still reach it. These rows are what test-roles.mjs asks too.
    add(role, '(role)', 'CREATEROLE', false);
    add(role, '(role)', 'REPLICATION', false);
    add(role, '(role)', 'INHERIT', false);
    add(role, '(role)', 'MEMBER OF ANY ROLE', false);
    add(role, 'schema public', 'USAGE', true);
    add(role, 'schema public', 'CREATE', false);
    add(role, '(other tables)', 'ANY', false);
  }
  return out;
}

const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
const arr = (list) => (list.length ? `ARRAY[${list.map(lit).join(',')}]::text[]` : 'ARRAY[]::text[]');
const ident = (s) => {
  if (!IDENT_RE.test(s)) throw new Error('unexpected identifier in the expected values');
  return s;
};

/**
 * One SELECT that answers every check, one output line per check: role|target|privilege|t-or-f.
 * Column-granted privileges are asked with has_column_privilege / has_any_column_privilege (has_table_privilege only sees
 * whole-table grants). A role that does not exist answers f everywhere.
 */
export function buildCheckSql(checks, expected = ROLES) {
  const allowedTables = { ...expected.EXPECTED, [expected.MONITOR]: expected.MONITOR_TABLES };
  const specs = { ...expected.SPEC, [expected.MONITOR]: expected.MONITOR_SPEC };
  const rows = [];
  // (kind, role, table, columns, privilege, target)
  const push = (kind, role, tbl, cols, priv, target) => rows.push(`(${[lit(kind), lit(ident(role)), lit(tbl), arr(cols), lit(priv), lit(target)].join(',')})`);
  for (const c of checks) {
    const role = c.role;
    const t = c.target;
    if (t === '(role)' && c.privilege === 'MEMBER OF ANY ROLE') push('M', role, '', [], c.privilege, t);
    else if (t === '(role)' && c.privilege === 'CONNECTION LIMIT') {
      if (!Number.isInteger(expected.ROLE_ATTRS.connlimit)) throw new Error('unexpected connection limit in the expected values');
      push('L', role, String(expected.ROLE_ATTRS.connlimit), [], c.privilege, t);
    } else if (t === '(any object)') push('G', role, '', [], c.privilege, t);
    else if (t === 'database') push('B', role, '', [], c.privilege, t);
    else if (t === '(role)') push('R', role, '', [], c.privilege, t);
    else if (t === 'schema public') push('S', role, '', [], c.privilege, t);
    else if (t === '(other tables)') push('X', role, '', allowedTables[role], c.privilege, t);
    else {
      const m = /^([A-Za-z0-9_]+)(?:\.(.+))?$/.exec(t);
      if (!m) throw new Error('unexpected target in the checks');
      const table = ident(m[1]);
      const tbl = `public."${table}"`;
      const spec = specs[role]?.[table];
      if (['DELETE', 'TRUNCATE', 'TRIGGER'].includes(c.privilege)) push('D', role, tbl, [], c.privilege, t);
      else if (m[2] === '(other columns)') push('O', role, tbl, spec[c.privilege.toLowerCase()], c.privilege, t);
      else if (m[2] !== undefined) push('C', role, tbl, [m[2]], c.privilege, t);
      else if (c.expected) push('A', role, tbl, [], c.privilege, t);
      else push('N', role, tbl, [], c.privilege, t);
    }
  }
  return `WITH c(kind, role, tbl, cols, priv, target) AS (VALUES
${rows.join(',\n')}
)
SELECT role || '|' || target || '|' || priv || '|' || CASE WHEN
  CASE WHEN NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = c.role) THEN false ELSE
    CASE kind
      WHEN 'C' THEN has_column_privilege(role, tbl::regclass, cols[1], priv)
      WHEN 'A' THEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = tbl::regclass AND a.attnum > 0 AND NOT a.attisdropped)
        AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = tbl::regclass AND a.attnum > 0 AND NOT a.attisdropped AND NOT has_column_privilege(role, a.attrelid, a.attnum, priv))
      WHEN 'O' THEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = tbl::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> ALL (cols) AND has_column_privilege(role, a.attrelid, a.attnum, priv))
      WHEN 'N' THEN has_any_column_privilege(role, tbl::regclass, priv)
      WHEN 'D' THEN has_table_privilege(role, tbl::regclass, priv)
      WHEN 'R' THEN COALESCE((SELECT CASE priv WHEN 'BYPASSRLS' THEN r.rolbypassrls WHEN 'SUPERUSER' THEN r.rolsuper
        WHEN 'CREATEROLE' THEN r.rolcreaterole WHEN 'REPLICATION' THEN r.rolreplication WHEN 'INHERIT' THEN r.rolinherit
        WHEN 'LOGIN' THEN r.rolcanlogin WHEN 'CREATEDB' THEN r.rolcreatedb END
        FROM pg_roles r WHERE r.rolname = c.role), false)
      WHEN 'L' THEN COALESCE((SELECT r.rolconnlimit = tbl::int FROM pg_roles r WHERE r.rolname = c.role), false)
      WHEN 'B' THEN has_database_privilege(role, current_database(), priv)
      WHEN 'G' THEN EXISTS (SELECT 1 FROM pg_class k, aclexplode(k.relacl) a WHERE a.is_grantable AND a.grantee = (SELECT r.oid FROM pg_roles r WHERE r.rolname = c.role))
        OR EXISTS (SELECT 1 FROM pg_attribute k, aclexplode(k.attacl) a WHERE a.is_grantable AND a.grantee = (SELECT r.oid FROM pg_roles r WHERE r.rolname = c.role))
        OR EXISTS (SELECT 1 FROM pg_namespace k, aclexplode(k.nspacl) a WHERE a.is_grantable AND a.grantee = (SELECT r.oid FROM pg_roles r WHERE r.rolname = c.role))
        OR EXISTS (SELECT 1 FROM pg_database k, aclexplode(k.datacl) a WHERE a.is_grantable AND a.grantee = (SELECT r.oid FROM pg_roles r WHERE r.rolname = c.role))
        OR EXISTS (SELECT 1 FROM pg_proc k, aclexplode(k.proacl) a WHERE a.is_grantable AND a.grantee = (SELECT r.oid FROM pg_roles r WHERE r.rolname = c.role))
        OR EXISTS (SELECT 1 FROM pg_type k, aclexplode(k.typacl) a WHERE a.is_grantable AND a.grantee = (SELECT r.oid FROM pg_roles r WHERE r.rolname = c.role))
        OR EXISTS (SELECT 1 FROM pg_default_acl k, aclexplode(k.defaclacl) a WHERE a.is_grantable AND a.grantee = (SELECT r.oid FROM pg_roles r WHERE r.rolname = c.role))
      WHEN 'M' THEN EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = c.role)
      WHEN 'S' THEN has_schema_privilege(role, 'public', priv)
      WHEN 'X' THEN EXISTS (SELECT 1 FROM pg_class k WHERE k.relnamespace = 'public'::regnamespace AND k.relkind IN ('r', 'p') AND k.relname <> ALL (cols)
        AND (has_any_column_privilege(role, k.oid, 'SELECT,INSERT,UPDATE,REFERENCES') OR has_table_privilege(role, k.oid, 'DELETE,TRUNCATE,TRIGGER')))
      ELSE false
    END
  END
THEN 't' ELSE 'f' END
FROM c`;
}

/** psql -At output -> Map<'role|target|privilege', 't'|'f'>. A malformed or empty output is an error, not a difference. */
export function parseCheckOutput(stdout) {
  const lines = String(stdout).split(/\r?\n/);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (!lines.length) throw new Error('the check printed nothing');
  const map = new Map();
  for (const line of lines) {
    const m = /^([^|]+)\|([^|]+)\|([^|]+)\|([tf])$/.exec(line);
    if (!m) throw new Error('a line of the check output has an unexpected format');
    const k = `${m[1]}|${m[2]}|${m[3]}`;
    if (map.has(k)) throw new Error('the check output has a duplicate row');
    map.set(k, m[4]);
  }
  return map;
}

export function compare(checks, map) {
  const rows = checks.map((c) => ({
    role: c.role,
    target: c.target,
    privilege: c.privilege,
    expected: c.expected ? 't' : 'f',
    actual: map.get(`${c.role}|${c.target}|${c.privilege}`) ?? 'missing',
  }));
  return { rows, mismatches: rows.filter((r) => r.actual !== r.expected) };
}

// ------------------------------------------------------------------------------------------------ main
const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const summary = (...lines) => {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
};
const HEADER = ['| role | target | privilege | expected | actual |', '| --- | --- | --- | --- | --- |'];
const tableRows = (rows) => rows.map((r) => `| ${r.role} | ${r.target} | ${r.privilege} | ${r.expected} | ${r.actual} |`);

export function main(argv = process.argv.slice(2), { psql: testPsql } = {}) {
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== '--check-only')) {
    console.log('::error::Unknown argument. Usage: dev-roles.mjs [--check-only]');
    return 2;
  }
  const checkOnly = argv.length === 1;

  // ---- parse (nothing is printed yet) ----
  const rawUrl = process.env.DIRECT_URL || '';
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

  // ---- masks first: whatever follows in the log is already covered ----
  const mask = new Set();
  if (rawUrl) mask.add(rawUrl);
  if (db) {
    for (const part of [db.url.password, db.password, db.url.hostname, db.url.host, db.host]) if (part) mask.add(part);
    // The pooled user name carries the project id (postgres.<id>); a bare "postgres" is left readable.
    if (db.url.username !== 'postgres') mask.add(db.url.username);
    if (db.user !== 'postgres') mask.add(db.user);
  }
  for (const value of mask) for (const line of String(value).split(/\r?\n/)) if (line.trim().length >= 4) console.log(`::add-mask::${line}`);

  // ---- configuration ----
  const sslmode = db?.sslmode ?? 'require';
  const ssl = db ? sslVerdict(sslmode, db.host) : 'invalid';
  if (ssl === 'weak') {
    console.log('::error::The sslmode of DIRECT_URL (secret DEV_DIRECT_URL) is below require and the host is not localhost. Nothing was run.');
    summary('### dev roles', '', 'roles.sql was not run and the privileges were not checked: the sslmode of secret DEV_DIRECT_URL is disable, allow or prefer, and the host is not localhost. Use sslmode=require or stronger (docs/SETUP-SUPABASE.md, step 4). The migrations are not affected.');
    return 1;
  }
  if (ssl !== 'ok') {
    console.log('::error::DIRECT_URL (secret DEV_DIRECT_URL) is missing or is not a valid connection string. Nothing was run.');
    summary('### dev roles', '', 'roles.sql was not run and the privileges were not checked: secret DEV_DIRECT_URL is missing or is not a valid connection string (docs/SETUP-SUPABASE.md, step 4). The migrations are not affected.');
    return 1;
  }
  // The psql of the runner image by its fixed path, never from PATH (pg-guard.mjs).
  const psql = resolvePsql(testPsql);
  if (!psql) {
    console.log('::error::psql was not found on the runner. Nothing was run.');
    summary('### dev roles', '', 'roles.sql was not run and the privileges were not checked: psql was not found on the runner. The migrations are not affected.');
    return 1;
  }
  const env = psqlEnv(process.env);
  Object.assign(env, { PGHOST: db.host, PGPORT: db.port, PGUSER: db.user, PGPASSWORD: db.password, PGDATABASE: db.name, PGSSLMODE: sslmode });

  // ---- apply ----
  if (!checkOnly) {
    const a = spawnSync(psql, ['-X', '-v', 'ON_ERROR_STOP=1', '-1', '-f', SQL_FILE], { env, stdio: 'inherit' });
    if (a.status !== 0) {
      const code = a.status === null ? 'none' : String(a.status);
      console.log(`::error::roles.sql was not applied (psql exit code ${code}). The migrations were applied. See the log of this step.`);
      summary(
        '### dev roles',
        '',
        `roles.sql was not applied (psql exit code ${code}). Nothing changed (one transaction). The migrations were applied.`,
        'The step log has the psql message. Pass it to the hub; do not GRANT by hand.',
      );
      return 1;
    }
  }

  // ---- check ----
  const checks = buildChecks();
  const sql = buildCheckSql(checks);
  const c = spawnSync(psql, ['-X', '-v', 'ON_ERROR_STOP=1', '-q', '-A', '-t', '-F', '|', '-c', sql], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const lead = checkOnly ? 'check only' : 'roles.sql was applied';
  if (c.error || c.status !== 0) {
    // psql's stderr is not copied anywhere: it can name the host and the user.
    const code = c.status === null || c.status === undefined ? 'none' : String(c.status);
    console.log(`::error::privileges could not be checked (psql exit code ${code}).`);
    summary('### dev roles', '', `${lead}; privileges could not be checked (psql exit code ${code}). This is not a difference in privileges. Run dev-db again; if it repeats, pass the log to the hub.`);
    return 1;
  }
  let result;
  try {
    result = compare(checks, parseCheckOutput(c.stdout));
  } catch {
    console.log('::error::privileges could not be checked (the output of the check has an unexpected format).');
    summary('### dev roles', '', `${lead}; privileges could not be checked (the output of the check has an unexpected format). This is not a difference in privileges. Pass the log to the hub.`);
    return 1;
  }
  const { rows, mismatches } = result;
  const n = rows.length;
  const k = mismatches.length;
  if (k === 0) {
    const first = checkOnly ? 'check only, roles.sql not run' : 'roles.sql applied';
    console.log(`${first}; 0 of ${n} privileges differ`);
    summary('### dev roles', '', `${first}. 0 of ${n} privileges differ.`, '', '<details><summary>All checked privileges</summary>', '', ...HEADER, ...tableRows(rows), '', '</details>');
    return 0;
  }
  const head = checkOnly ? `check only: ${k} of ${n} privileges differ` : `roles.sql was applied; ${k} of ${n} privileges differ`;
  console.log(`::error::${head}. The rows are in the job summary.`);
  summary('### dev roles', '', `${head}.`, '', ...HEADER, ...tableRows(mismatches), '', '<details><summary>All checked privileges</summary>', '', ...HEADER, ...tableRows(rows), '', '</details>');
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let code = 1;
  try {
    code = main();
  } catch (e) {
    // Never a stack trace: its text could hold a connection detail.
    console.log(`::error::dev-roles.mjs stopped on an unexpected error (${e?.name ?? 'Error'}). Nothing more was run.`);
    summary('### dev roles', '', 'dev-roles.mjs stopped on an unexpected error. This is not a difference in privileges. Pass the log to the hub.');
  }
  process.exit(code);
}
