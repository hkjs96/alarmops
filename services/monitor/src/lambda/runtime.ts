import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { safeErrorCode } from '@alarmops/core/db-tls';
import { SecretTokenSource, createSesSender, createSlackSender, errorLabel, type SecretsClientLike, type SesClientLike } from '@alarmops/core/senders';
import pg from 'pg';
import { NotConfiguredError, loadConfig } from '../config.js';
import { DigestFailedError, isDigestStore, judgeDigest, runDigest } from '../digest.js';
import { parseAllowedDomains, withAllowedDomains } from '../domains.js';
import { createInvocationLookup } from '../lookup.js';
import { PgMonitorStore } from '../repo.js';
import type { MonitorStore } from '../types.js';
import { DeliveryFailedError, runWatcher, type Logger, type WatchSummary } from '../watcher.js';
import { dbConnOptions, readDatabaseUrl, type DbConnOptions } from './db.js';

/** One JSON line per call (CloudWatch Logs). Callers pass fixed names, counts and codes only. */
export const jsonLog: Logger = (level, msg, data) => {
  const line = JSON.stringify({ level, msg, ...data });
  if (level === 'error') console.error(line); else if (level === 'warn') console.warn(line); else console.log(line);
};

export interface HandlerDeps {
  env?: Record<string, string | undefined>;
  secrets?: SecretsClientLike;
  fetch?: typeof fetch;
  sesClient?: SesClientLike;
  makeStore?: (url: string, opts: DbConnOptions) => MonitorStore;
  log?: Logger;
}

/** What a failed invocation throws: the error's NAME (as a fixed label) only. The driver's text can hold hosts and user names. */
export class MonitorFailedError extends Error {
  constructor(label: string) {
    super(`monitor invocation failed: ${label}`);
    this.name = 'MonitorFailedError';
  }
}

export { safeErrorCode };

/** `opts.connectionString` (Lambda: the URL without ssl parameters) deliberately overrides `url`: see dbConnOptions. */
/** The pool the watcher uses. Exported so a test checks the real merged settings (not a copy of the merge). */
export function monitorPool(url: string, opts: DbConnOptions): pg.Pool {
  const pool = new pg.Pool({ connectionString: url, max: 2, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 10_000, query_timeout: 10_000, ...opts });
  pool.on('error', () => undefined); // an idle client dropping must not crash the container; the next query reconnects
  return pool;
}

export function defaultMakeStore(url: string, opts: DbConnOptions): MonitorStore {
  return new PgMonitorStore(monitorPool(url, opts), jsonLog);
}

const TLS_CODES = ['SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID'];

/**
 * A failure of the connection or the login (not of one statement): the pool is dropped so that the next invocation reads
 * the secret again. Postgres classes 08 (connection) and 28 (invalid authorization), 57P (operator shutdown), the socket
 * error codes, and the pg driver's own texts for a dropped or never-made connection.
 */
export function isConnectionFailure(e: unknown, depth = 0): boolean {
  // A wrapped failure (DigestFailedError keeps the original as `cause`) is judged by its cause.
  const cause = (e as { cause?: unknown } | null)?.cause;
  if (cause !== undefined && depth < 3 && isConnectionFailure(cause, depth + 1)) return true;
  const x = e as { code?: unknown; message?: unknown } | null;
  const code = typeof x?.code === 'string' ? x.code : '';
  if (/^(08|28|57P)/.test(code) || TLS_CODES.includes(code) || ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) return true;
  return /Connection terminated|timeout exceeded when trying to connect|password authentication failed|no pg_hba|Client has encountered a connection error|server does not support SSL|SSL connection is required|self[- ]signed certificate|unable to verify the first certificate|certificate has expired/i.test(typeof x?.message === 'string' ? x.message : '');
}

/**
 * The Lambda handler (EventBridge `rate(1 minute)`; the event is ignored). Order: configuration (a missing setting ends
 * the invocation with NotConfiguredError, before any DB or provider call, so the CloudWatch alarm on Lambda errors
 * reports it), then the 10:00 digest (D-46) in its own try/catch (digest.ts), then the watcher. The digest goes FIRST so
 * that the watcher's digest-stale judgment sees what this very invocation did (the first run after 10:30, e.g. right after a
 * configuration fix, would otherwise raise a false "digest not sent"). A digest failure never stops the watch step: it
 * is thrown at the end (the watch error first). Any failure of the run is thrown (as a MonitorFailedError that names only the
 * error class) so the CloudWatch alarm on Lambda errors reports it.
 * The DB store is built once per container; a failed start is not cached (the next minute tries again), and a store whose
 * connection or login failed is closed and dropped (the next minute reads the secret again, no cold start needed).
 */
export function createHandler(deps: HandlerDeps = {}): (event?: unknown) => Promise<WatchSummary> {
  const log = deps.log ?? jsonLog;
  let store: Promise<MonitorStore> | undefined;
  return async function handler(): Promise<WatchSummary> {
    const env = deps.env ?? process.env;
    try {
      const cfg = loadConfig(env);
      const secrets = deps.secrets ?? (new SecretsManagerClient({ region: env.AWS_REGION ?? 'ap-northeast-2' }) as unknown as SecretsClientLike);
      store ??= (async () => {
        const url = await readDatabaseUrl(secrets, cfg.databaseUrlSecretArn);
        return (deps.makeStore ?? defaultMakeStore)(url, dbConnOptions(url, env));
      })().catch((e) => { store = undefined; throw e; });
      const st = await store;
      // A failure that may come from the connection or the login marks the store for dropping (after both steps ran).
      let connectionFailed = false;
      let digestCode: string | undefined;
      let watchCode: string | undefined;
      const noteFailure = (e: unknown, which: 'digest' | 'watch'): void => {
        if (!isConnectionFailure(e)) return;
        connectionFailed = true;
        if (which === 'watch') watchCode = safeErrorCode(e); else digestCode = safeErrorCode(e);
      };
      // In-memory per invocation: the DB claim, not this, is what stops a duplicate across invocations (lookup.ts).
      const lookup = createInvocationLookup();
      const senders = {
        SLACK: createSlackSender({ tokens: new SecretTokenSource({ arn: cfg.slackBotTokenSecretArn, client: secrets }), fetch: deps.fetch ?? fetch, lookup }),
        EMAIL: createSesSender({ client: deps.sesClient, fromAddress: cfg.sesFromAddress, identityArn: cfg.sesIdentityArn, lookup }),
      };
      // Digest first (own try/catch), then the watch step (it judges digest-stale). Whatever either does, the other still
      // runs, and a digest failure never changes what the watch step did. Both errors surface: the watch error first.
      let digestError: unknown;
      const digestStore = isDigestStore(st) ? withAllowedDomains(st, parseAllowedDomains(env), log) : undefined;
      if (digestStore) {
        try { await runDigest({ store: digestStore, senders, log }); } catch (e) { digestError = e; noteFailure(e, 'digest'); }
      }
      let summary: WatchSummary | undefined;
      let watchError: unknown;
      try {
        summary = await runWatcher({ store: st, senders, log, extraProblems: digestStore ? async (now) => { const p = await judgeDigest(digestStore, now); return p ? [p] : []; } : undefined });
      } catch (e) { watchError = e; noteFailure(e, 'watch'); }
      if (connectionFailed) {
        store = undefined; // the next invocation reads the secret and connects again
        try { await st.close?.(); } catch { /* the original failure is what matters */ }
        log('warn', 'monitor.store_dropped', { code: watchCode ?? digestCode ?? 'UNKNOWN' }); // the code only: never message, host, user or URL
      }
      if (watchError !== undefined) throw watchError;
      if (digestError !== undefined) {
        if (digestError instanceof DigestFailedError) throw new DigestFailedError(digestError.label); // label only: the cause stays inside this function
        log('error', 'digest.failed', { error: errorLabel((digestError as { name?: unknown })?.name) }); // the driver's text can hold hosts and user names
        throw new DigestFailedError('error');
      }
      return summary!;
    } catch (e) {
      if (e instanceof DigestFailedError) { log('error', 'monitor.digest_failed', { label: e.label }); throw e; }
      if (e instanceof DeliveryFailedError) { log('error', 'monitor.delivery_failed', { label: e.label }); throw e; } // fixed label, already safe
      if (e instanceof NotConfiguredError) { log('error', 'monitor.not_configured', { setting: e.setting.split(' ')[0] }); throw e; }
      const label = errorLabel((e as { name?: unknown })?.name);
      log('error', 'monitor.failed', { error: label });
      throw new MonitorFailedError(label);
    }
  };
}
