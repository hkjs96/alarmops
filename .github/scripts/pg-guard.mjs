// Shared by dev-roles.mjs and register-tick.mjs (#349): which psql is started and which sslmode is accepted. Pure helpers, no output.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The client of the runner image. Not looked up on PATH: an install script of `npm ci` can append to $GITHUB_PATH and put a fake
// psql in front, which would receive PGPASSWORD.
export const PSQL_PATH = '/usr/bin/psql';
export const SSL_MODES = ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'];
const WEAK_SSL = ['disable', 'allow', 'prefer'];
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];

const executable = (p) => {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * The psql to start, or null when there is none. No environment variable changes it. `override` is an argument for code that
 * imports the entry scripts (the tests pass a fake psql); the entry points called by the workflows never pass one, so they
 * always run /usr/bin/psql. An override that is not an absolute executable path gives null (no fall back).
 */
export function resolvePsql(override) {
  if (override !== undefined) return typeof override === 'string' && isAbsolute(override) && executable(override) ? override : null;
  return executable(PSQL_PATH) ? PSQL_PATH : null;
}

export const isLocalHost = (host) => LOCAL_HOSTS.includes(String(host).replace(/^\[|\]$/g, '').toLowerCase());

/** 'ok' | 'invalid' (not a known sslmode) | 'weak' (disable/allow/prefer on a host that is not local). */
export function sslVerdict(sslmode, host) {
  if (!SSL_MODES.includes(sslmode)) return 'invalid';
  if (WEAK_SSL.includes(sslmode) && !isLocalHost(host)) return 'weak';
  return 'ok';
}

// What psql may inherit. Everything else is dropped: LD_*, PERL*, PGHOSTADDR, PGSSLCERT/PGSSLKEY/PGSSLROOTCERT..., PGSERVICE*,
// PGOPTIONS, PGPASSFILE and the like can redirect or alter the connection or load code. PATH is fixed, not inherited.
export const PSQL_ENV_ALLOW = ['LANG', 'LC_ALL', 'TMPDIR', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE', 'PGSSLMODE', 'PGCONNECT_TIMEOUT'];
export const PSQL_PATH_ENV = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

/** The environment psql is started with: the allow list above taken from `base`, and a fixed PATH. HOME is not copied: runPsql sets it. */
export function psqlEnv(base) {
  const env = { PATH: PSQL_PATH_ENV };
  for (const n of PSQL_ENV_ALLOW) if (typeof base[n] === 'string') env[n] = base[n];
  return env;
}

/**
 * spawnSync(psql, args) with HOME set to an empty temporary directory that is removed afterwards, so psql cannot read
 * ~/.postgresql/*.crt|key, ~/.pg_service.conf or ~/.pgpass that an earlier step (an install script) left in the real HOME.
 */
export function runPsql(psql, args, options = {}) {
  const home = mkdtempSync(join(tmpdir(), 'psql-home-'));
  try {
    return spawnSync(psql, args, { ...options, env: { ...options.env, HOME: home } });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** True when the module at `metaUrl` is the script node was started with. Real paths are compared, so a symlink to the script works. */
export function isEntry(metaUrl, argv1) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}
