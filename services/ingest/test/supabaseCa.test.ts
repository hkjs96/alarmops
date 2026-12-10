/** Ingest database TLS: the pinned Supabase CA, and the URL's sslmode must not override it. */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPABASE_ROOT_2021_CA } from '@alarmops/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotConfiguredError } from '../src/config.js';
import { dbConnOptions } from '../src/lambda/dbOptions.js';
import { connectCode, startTlsServer, type TlsFixture } from './tlsFixture.js';

const LAM = { AWS_LAMBDA_FUNCTION_NAME: 'alarmops-ingest-webhook' };
const PW = 'DBPASSWORD123';
const URL_OF = (q: string, port = 5432): string => `postgresql://engine:${PW}@db.internal.example:${port}/postgres${q}`;

type Opts = { ssl?: { rejectUnauthorized?: boolean; ca?: string }; connectionString?: string; pooler?: string };
const opts = (url: string, env: Record<string, string | undefined>): Opts => dbConnOptions(url, env) as Opts;

describe('dbConnOptions (ingest)', () => {
  it('in Lambda with a TLS sslmode: verified, pinned CA, no sslmode in the connection string', () => {
    for (const m of ['require', 'verify-ca', 'verify-full']) {
      const o = opts(URL_OF(`?sslmode=${m}&application_name=ingest`), LAM);
      expect(o.ssl, m).toEqual({ rejectUnauthorized: true, ca: SUPABASE_ROOT_2021_CA });
      expect(o.connectionString, m).toBeTypeOf('string');
      expect(o.connectionString).not.toContain('sslmode');
      expect(o.connectionString).toContain('application_name=ingest');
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

  it('the transaction pooler is kept: port 6543 or DATABASE_POOLER=transaction', () => {
    expect(opts(URL_OF('?sslmode=require', 6543), LAM).pooler).toBe('transaction');
    expect(opts(URL_OF('?sslmode=require'), { ...LAM, DATABASE_POOLER: 'transaction' }).pooler).toBe('transaction');
    expect(opts(URL_OF('?sslmode=require'), LAM).pooler).toBeUndefined();
    expect(opts(URL_OF('?sslmode=require', 6543), LAM).ssl).toEqual({ rejectUnauthorized: true, ca: SUPABASE_ROOT_2021_CA });
  });
});

/** The runtime's merge order: { connectionString: url, max: 2, ...opts }. */
const ingestConfig = (url: string, o: object): pg.PoolConfig => ({ connectionString: url, max: 2, ...o });

describe('what pg really builds from the ingest settings', () => {
  it('Lambda: the URL carries sslmode=require, yet the client ssl is the pinned CA with verification on', () => {
    const url = URL_OF('?sslmode=require');
    const c = new pg.Client(ingestConfig(url, dbConnOptions(url, LAM)));
    const ssl = c.ssl as unknown as { ca?: string; rejectUnauthorized?: boolean };
    expect(ssl.ca).toBe(SUPABASE_ROOT_2021_CA);
    expect(ssl.rejectUnauthorized).toBe(true);
  });

  it('outside Lambda: the Pool config has ssl undefined and the client ssl comes from the URL', () => {
    const url = URL_OF('?sslmode=require');
    const cfg = ingestConfig(url, dbConnOptions(url, {}));
    expect(cfg.ssl).toBeUndefined();
    expect(new pg.Client(cfg).ssl).toBeTruthy();
  });
});

describe('real TLS handshake against a throwaway server (own CA)', () => {
  let srv: TlsFixture;
  beforeAll(async () => { srv = await startTlsServer(); }, 60_000);
  afterAll(async () => { await srv?.close(); });

  it('without the CA the handshake fails with SELF_SIGNED_CERT_IN_CHAIN; with the test CA it succeeds', async () => {
    const url = `postgresql://u:pw@127.0.0.1:${srv.port}/db?sslmode=require`;
    const o = opts(url, LAM) as { ssl: { rejectUnauthorized: true; ca?: string } };
    const before = srv.secured();
    const { ca: _drop, ...noCa } = o.ssl;
    expect(await connectCode(ingestConfig(url, { ...o, ssl: noCa }))).toBe('SELF_SIGNED_CERT_IN_CHAIN');
    expect(srv.secured()).toBe(before);
    expect(await connectCode(ingestConfig(url, { ...o, ssl: { ...o.ssl, ca: srv.caPem } }))).toBe('OK');
    expect(srv.secured()).toBe(before + 1);
  }, 30_000);

  it('the pinned Supabase CA does not trust the throwaway server (no fallback to unverified)', async () => {
    const url = `postgresql://u:pw@127.0.0.1:${srv.port}/db?sslmode=require`;
    expect(await connectCode(ingestConfig(url, dbConnOptions(url, LAM)))).not.toBe('OK');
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
  it('services/ingest/src has none of them', () => {
    const files = walk(src);
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) for (const [label, re] of forbidden) expect(re.test(readFileSync(f, 'utf8')), `${label} in ${f}`).toBe(false);
  });
});
