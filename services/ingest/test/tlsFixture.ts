/** A throwaway Postgres-looking TLS server (own CA made with openssl in a temp dir). It answers SSLRequest, does the TLS handshake and, once secured, AuthenticationOk + ReadyForQuery. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import pg from 'pg';

export interface TlsFixture { port: number; caPem: string; secured: () => number; close: () => Promise<void> }

const openssl = (dir: string, ...args: string[]): void => { execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' }); };

export async function startTlsServer(): Promise<TlsFixture> {
  const dir = mkdtempSync(join(tmpdir(), 'alarmops-tls-'));
  openssl(dir, 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=Alarmops Test CA',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
  openssl(dir, 'req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'srv.key', '-out', 'srv.csr', '-subj', '/CN=127.0.0.1');
  writeFileSync(join(dir, 'ext.cnf'), 'subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n');
  openssl(dir, 'x509', '-req', '-in', 'srv.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'srv.pem', '-days', '2', '-extfile', 'ext.cnf');
  const caPem = readFileSync(join(dir, 'ca.pem'), 'utf8');
  const key = readFileSync(join(dir, 'srv.key'));
  const cert = readFileSync(join(dir, 'srv.pem'), 'utf8') + caPem; // chain with the CA, so an unknown CA reads as SELF_SIGNED_CERT_IN_CHAIN
  let secured = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((raw) => {
    sockets.add(raw);
    raw.on('close', () => sockets.delete(raw));
    raw.on('error', () => undefined);
    raw.once('data', () => {
      raw.write('S');
      const t = new tls.TLSSocket(raw, { isServer: true, key, cert });
      t.on('error', () => undefined);
      t.on('secure', () => { secured++; });
      t.once('data', () => {
        t.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49])); // R (ok), Z (idle)
      });
    });
  });
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port, caPem, secured: () => secured,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((res) => server.close(() => res()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Connects with a pg.Client built from `config`; resolves with the error code (or 'OK'). */
export async function connectCode(config: pg.ClientConfig): Promise<string> {
  const client = new pg.Client({ ...config, connectionTimeoutMillis: 5_000 });
  client.on('error', () => undefined);
  try {
    await client.connect();
    return 'OK';
  } catch (e) {
    return String((e as { code?: unknown }).code ?? 'NOCODE');
  } finally {
    client.end().catch(() => undefined);
  }
}
