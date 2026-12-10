/** Watcher database TLS: the pinned Supabase CA, the URL's sslmode must not override it, what the drop log carries. */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _resetSecretCache } from '@alarmops/core/senders';
import { SUPABASE_ROOT_2021_CA } from '@alarmops/core';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotConfiguredError } from '../src/config.js';
import { dbConnOptions } from '../src/lambda/db.js';
import { createHandler, isConnectionFailure } from '../src/lambda/runtime.js';
import { DAY, FakeDigestStore, KST } from './digestHelpers.js';
import { FakeStore } from './helpers.js';
import { connectCode, startTlsServer, type TlsFixture } from './tlsFixture.js';

const LAM = { AWS_LAMBDA_FUNCTION_NAME: 'alarmops-monitor-watcher' };
const PW = 'DBPASSWORD123';
const URL_OF = (q: string, port = 5432): string => `postgresql://alarmops_monitor:${PW}@db.internal.example:${port}/alarmops${q}`;

describe('dbConnOptions (watcher)', () => {
  it('in Lambda with a TLS sslmode: verified, pinned CA, and no sslmode left in the connection string', () => {
    for (const m of ['require', 'verify-ca', 'verify-full']) {
      const o = dbConnOptions(URL_OF(`?sslmode=${m}&application_name=watcher`), LAM) as { ssl?: unknown; connectionString?: string };
      expect(o.ssl, m).toEqual({ rejectUnauthorized: true, ca: SUPABASE_ROOT_2021_CA });
      expect(o.connectionString, m).toBeTypeOf('string');
      expect(o.connectionString).not.toContain('sslmode');
      expect(o.connectionString).toContain('application_name=watcher');
      expect(o.connectionString).toContain('db.internal.example');
    }
  });

  it('in Lambda without a TLS mode: NotConfiguredError, and the message has no password', () => {
    for (const q of ['', '?sslmode=disable', '?sslmode=allow', '?sslmode=prefer']) {
      const e = (() => { try { dbConnOptions(URL_OF(q), LAM); } catch (x) { return x as Error; } })();
      expect(e, q).toBeInstanceOf(NotConfiguredError);
      expect(e!.message).not.toContain(PW);
    }
  });

  it('outside Lambda: {}', () => {
    expect(dbConnOptions(URL_OF('?sslmode=require'), {})).toEqual({});
  });
});

/** The watcher's defaultMakeStore: { connectionString: url, max: 2, ...timeouts, ...opts }. */
const watcherConfig = (url: string, opts: object): pg.PoolConfig =>
  ({ connectionString: url, max: 2, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 10_000, query_timeout: 10_000, ...opts });

describe('what pg really builds from the watcher settings', () => {
  it('Lambda: the URL carries sslmode=require, yet the client ssl is the pinned CA with verification on', () => {
    const url = URL_OF('?sslmode=require');
    const c = new pg.Client(watcherConfig(url, dbConnOptions(url, LAM)));
    const ssl = c.ssl as unknown as { ca?: string; rejectUnauthorized?: boolean };
    expect(ssl.ca).toBe(SUPABASE_ROOT_2021_CA);
    expect(ssl.rejectUnauthorized).toBe(true);
  });

  it('outside Lambda: ssl comes from the URL (sslmode=require is truthy)', () => {
    const url = URL_OF('?sslmode=require');
    const opts = dbConnOptions(url, {});
    expect(opts).toEqual({});
    expect(new pg.Client(watcherConfig(url, opts)).ssl).toBeTruthy();
  });
});

describe('real TLS handshake against a throwaway server (own CA)', () => {
  let srv: TlsFixture;
  beforeAll(async () => { srv = await startTlsServer(); }, 60_000);
  afterAll(async () => { await srv?.close(); });

  it('without the CA the handshake fails with SELF_SIGNED_CERT_IN_CHAIN; with the test CA it succeeds', async () => {
    const url = `postgresql://u:pw@127.0.0.1:${srv.port}/db?sslmode=require`;
    const opts = dbConnOptions(url, LAM) as { ssl: { rejectUnauthorized: true; ca?: string } };
    const before = srv.secured();
    const { ca: _drop, ...noCa } = opts.ssl;
    expect(await connectCode(watcherConfig(url, { ...opts, ssl: noCa }))).toBe('SELF_SIGNED_CERT_IN_CHAIN');
    expect(srv.secured()).toBe(before);
    expect(await connectCode(watcherConfig(url, { ...opts, ssl: { ...opts.ssl, ca: srv.caPem } }))).toBe('OK');
    expect(srv.secured()).toBe(before + 1);
  }, 30_000);

  it('the pinned Supabase CA does not trust the throwaway server (no fallback to unverified)', async () => {
    const url = `postgresql://u:pw@127.0.0.1:${srv.port}/db?sslmode=require`;
    expect(await connectCode(watcherConfig(url, dbConnOptions(url, LAM)))).not.toBe('OK');
  }, 30_000);
});

describe('source: certificate checks are never switched off', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|mts|js|mjs)$/.test(p) ? [p] : []; });
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const forbidden: [string, RegExp][] = [
    ['reject-unauthorized false', new RegExp('rejectUnauthorized' + String.raw`['"]?\s*[:=]\s*false`)],
    ['tls env switch', new RegExp('NODE_TLS_' + 'REJECT_UNAUTHORIZED')],
    ['identity override', new RegExp('checkServer' + 'Identity')],
  ];
  it('services/monitor/src has none of them', () => {
    const files = walk(src);
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) for (const [label, re] of forbidden) expect(re.test(readFileSync(f, 'utf8')), `${label} in ${f}`).toBe(false);
  });
});

describe('isConnectionFailure: certificate errors', () => {
  it('TLS verification codes are connection failures', () => {
    for (const code of ['ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN']) {
      expect(isConnectionFailure(Object.assign(new Error('x'), { code })), code).toBe(true);
    }
  });
});

describe('monitor.store_dropped carries the error code only', () => {
  const ENV = {
    DATABASE_URL_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:db-AbCdEf',
    SLACK_BOT_TOKEN_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:slack-AbCdEf',
    SES_IDENTITY_ARN: 'arn:aws:ses:ap-northeast-2:111122223333:identity/msp.example',
    SES_FROM_ADDRESS: 'alarmops@msp.example',
    SSO_ALLOWED_DOMAINS: 'msp.example',
  };
  const DB_URL = `postgresql://alarmops_monitor:${PW}@db.internal.example:5432/alarmops?sslmode=require`;
  type Entry = { level: string; msg: string; data: Record<string, unknown> | undefined };

  /** A store whose digest read and watch reads fail separately. `watchError` only hits the watcher's reads. */
  class SplitStore extends FakeDigestStore {
    watchError: Error | null = null;
    close = vi.fn(async () => undefined);
    async heartbeats() { if (this.watchError) throw this.watchError; return super.heartbeats(); }
    async problemNames() { if (this.watchError) throw this.watchError; return super.problemNames(); }
  }

  function setup(store: FakeStore) {
    const entries: Entry[] = [];
    const secrets = { send: vi.fn(async (cmd: { input: { SecretId?: string } }) => ({ SecretString: cmd.input.SecretId === ENV.SLACK_BOT_TOKEN_SECRET_ARN ? 'xoxb-1-TOKENVALUE' : DB_URL })) };
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, ts: '1.1' }), { status: 200 }));
    const handler = createHandler({
      env: ENV, secrets, fetch: fetch as unknown as typeof globalThis.fetch, sesClient: { send: vi.fn(async () => ({ MessageId: 'm' })) },
      makeStore: () => store, log: (level, msg, data) => { entries.push({ level, msg, data: data as Record<string, unknown> | undefined }); },
    });
    return { entries, handler };
  }
  const dropped = (es: Entry[]): Entry[] => es.filter((e) => e.msg === 'monitor.store_dropped');
  const err = (message: string, code?: string): Error => Object.assign(new Error(message), code ? { code } : {});
  const LEAK = ['db.internal.example', 'alarmops_monitor', PW, 'postgresql://', 'xoxb-1-TOKENVALUE'];

  beforeEach(() => { _resetSecretCache(); });

  for (const [label, e, code] of [
    ['certificate error', err('self-signed certificate in certificate chain to db.internal.example as alarmops_monitor', 'SELF_SIGNED_CERT_IN_CHAIN'), 'SELF_SIGNED_CERT_IN_CHAIN'],
    ['login error', err(`password authentication failed for user "alarmops_monitor" ${PW}`, '28P01'), '28P01'],
    ['no code', err('Connection terminated unexpectedly'), 'UNKNOWN'],
  ] as const) {
    it(`${label}: the log fields are exactly { code: ${code} } and nothing leaks`, async () => {
      const store = new SplitStore();
      store.failDb = e;
      const { entries, handler } = setup(store);
      await handler().catch(() => undefined);
      const d = dropped(entries);
      expect(d).toHaveLength(1);
      expect(d[0]!.data).toEqual({ code });
      const text = JSON.stringify(entries);
      for (const s of [...LEAK, e.message]) expect(text, s).not.toContain(s);
      expect(store.close).toHaveBeenCalledTimes(1);
    });
  }

  it('digest and watch both fail on the connection with different codes: one log, the watch code', async () => {
    const store = new SplitStore();
    store.now = KST(DAY, '10:05');
    store.failData = err('password authentication failed', '28P01');
    store.watchError = err('self-signed certificate in certificate chain', 'SELF_SIGNED_CERT_IN_CHAIN');
    const { entries, handler } = setup(store);
    await handler().catch(() => undefined);
    const d = dropped(entries);
    expect(d).toHaveLength(1);
    expect(d[0]!.data).toEqual({ code: 'SELF_SIGNED_CERT_IN_CHAIN' });
  });

  it('only the digest fails on the connection (watch error is something else): the digest code', async () => {
    const store = new SplitStore();
    store.now = KST(DAY, '10:05');
    store.failData = err('password authentication failed', '28P01');
    store.watchError = err('permission denied for table X', '42501');
    const { entries, handler } = setup(store);
    await handler().catch(() => undefined);
    const d = dropped(entries);
    expect(d).toHaveLength(1);
    expect(d[0]!.data).toEqual({ code: '28P01' });
    expect(store.close).toHaveBeenCalledTimes(1);
  });

  it('errors that are not connection failures: no store_dropped, the store is kept', async () => {
    const store = new SplitStore();
    store.now = KST(DAY, '10:05');
    store.failData = err('permission denied for table Incident', '42501');
    store.watchError = err('permission denied for table X', '42501');
    const { entries, handler } = setup(store);
    await handler().catch(() => undefined);
    expect(dropped(entries)).toHaveLength(0);
    expect(store.close).not.toHaveBeenCalled();
  });
});
