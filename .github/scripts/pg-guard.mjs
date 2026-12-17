// Shared by dev-roles.mjs and register-tick.mjs (#349): which psql is started and which sslmode is accepted. Pure helpers, no output.
import { accessSync, constants } from 'node:fs';
import { isAbsolute } from 'node:path';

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
 * The psql to start, or null when there is none. Test-only injection: ALARMOPS_TEST_PSQL (an absolute path) is honoured only when
 * GITHUB_ACTIONS is not "true", so on a runner it is never used, whatever an earlier step wrote into the environment.
 */
export function resolvePsql(env = process.env) {
  const injected = env.ALARMOPS_TEST_PSQL;
  if (injected && env.GITHUB_ACTIONS !== 'true') return isAbsolute(injected) && executable(injected) ? injected : null;
  return executable(PSQL_PATH) ? PSQL_PATH : null;
}

export const isLocalHost = (host) => LOCAL_HOSTS.includes(String(host).replace(/^\[|\]$/g, '').toLowerCase());

/** 'ok' | 'invalid' (not a known sslmode) | 'weak' (disable/allow/prefer on a host that is not local). */
export function sslVerdict(sslmode, host) {
  if (!SSL_MODES.includes(sslmode)) return 'invalid';
  if (WEAK_SSL.includes(sslmode) && !isLocalHost(host)) return 'weak';
  return 'ok';
}

/** The environment psql is started with: the caller's, without the injection variable. */
export function psqlEnv(base, drop = []) {
  const env = { ...base };
  for (const n of ['ALARMOPS_TEST_PSQL', ...drop]) delete env[n];
  return env;
}
