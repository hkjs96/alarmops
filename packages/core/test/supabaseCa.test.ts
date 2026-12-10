/** The Supabase Root 2021 CA that the Lambdas pin for database TLS, and the URL helper that keeps pg from overriding it. */
import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SUPABASE_ROOT_2021_CA, safeErrorCode, stripSslParams } from '../src/index.js';

const FINGERPRINT = '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA';
const cn = (dn: string): string | undefined => /^CN=(.*)$/m.exec(dn)?.[1];

describe('SUPABASE_ROOT_2021_CA', () => {
  it('is the Supabase Root 2021 CA: fingerprint, names, expiry, CA flag', () => {
    const cert = new X509Certificate(SUPABASE_ROOT_2021_CA);
    expect(cert.fingerprint256).toBe(FINGERPRINT);
    expect(cn(cert.subject)).toBe('Supabase Root 2021 CA');
    expect(cn(cert.issuer)).toBe('Supabase Root 2021 CA');
    expect(new Date(cert.validTo).toISOString().slice(0, 10)).toBe('2031-04-26');
    expect(cert.ca).toBe(true);
  });

  it('holds exactly one PEM block, a CERTIFICATE, and no private key', () => {
    const blocks = [...SUPABASE_ROOT_2021_CA.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----/g)].map((m) => m[1]);
    expect(blocks).toEqual(['CERTIFICATE']);
    expect((SUPABASE_ROOT_2021_CA.match(/-----END [A-Z0-9 ]+-----/g) ?? []).length).toBe(1);
    expect(SUPABASE_ROOT_2021_CA).not.toContain('PRIVATE' + ' KEY');
  });
});

describe('stripSslParams', () => {
  const SSL = ['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'sslpassword', 'ssl', 'sslnegotiation', 'uselibpqcompat'];

  it('removes only the TLS parameters; user, password, host, port, database and other parameters stay', () => {
    const q = [...SSL.map((k) => `${k}=x`), 'application_name=alarmops', 'connect_timeout=5'].join('&');
    const out = new URL(stripSslParams(`postgresql://app_user:p4ss-w0rd@db.example.test:6543/appdb?${q}`));
    expect(out.protocol).toBe('postgresql:');
    expect(out.username).toBe('app_user');
    expect(out.password).toBe('p4ss-w0rd');
    expect(out.hostname).toBe('db.example.test');
    expect(out.port).toBe('6543');
    expect(out.pathname).toBe('/appdb');
    expect([...out.searchParams.keys()].sort()).toEqual(['application_name', 'connect_timeout']);
    expect(out.searchParams.get('application_name')).toBe('alarmops');
  });

  it('each TLS parameter alone is removed', () => {
    for (const k of SSL) expect(new URL(stripSslParams(`postgresql://u:p@h:5432/db?${k}=v`)).searchParams.has(k), k).toBe(false);
  });

  it('a URL without TLS parameters keeps its query', () => {
    expect(new URL(stripSslParams('postgresql://u:p@h:5432/db?application_name=a')).searchParams.get('application_name')).toBe('a');
  });

  it('a malformed URL is rejected with an error that does not carry the input', () => {
    const bad = 'not a url but holds s3cr3t-pw';
    let err: unknown;
    try { stripSslParams(bad); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(Error);
    const text = JSON.stringify({ m: (err as Error).message, n: (err as Error).name, c: (err as { cause?: unknown }).cause });
    expect(text).not.toContain('s3cr3t');
    expect(text).not.toContain('not a url');
  });
});

describe('safeErrorCode', () => {
  const withCode = (code: unknown): Error => Object.assign(new Error('x'), { code });

  it('returns a plain upper-case code unchanged', () => {
    for (const c of ['SELF_SIGNED_CERT_IN_CHAIN', '28P01', '08006']) expect(safeErrorCode(withCode(c)), c).toBe(c);
  });

  it('UNKNOWN for a missing, lower-case, URL-like, spaced or too long code', () => {
    expect(safeErrorCode(new Error('x'))).toBe('UNKNOWN');
    expect(safeErrorCode(null)).toBe('UNKNOWN');
    expect(safeErrorCode(withCode(42))).toBe('UNKNOWN');
    for (const c of ['econnreset', 'has space', 'a:b', 'postgres://u:p@h/db', 'A/B', 'A'.repeat(65)]) expect(safeErrorCode(withCode(c)), c).toBe('UNKNOWN');
  });

  it('an outer error without a code uses the code in its cause chain, up to depth 3', () => {
    const d = (cause?: unknown) => Object.assign(new Error('w'), { cause });
    expect(safeErrorCode(d(withCode('28P01')))).toBe('28P01');
    expect(safeErrorCode(d(d(d(withCode('08006')))))).toBe('08006');
    expect(safeErrorCode(d(d(d(d(withCode('08006'))))))).toBe('UNKNOWN');
    expect(safeErrorCode(Object.assign(withCode('08006'), { cause: withCode('28P01') }))).toBe('08006');
  });
});
