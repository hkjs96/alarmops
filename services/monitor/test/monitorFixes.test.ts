import { _resetSecretCache } from '@alarmops/core/senders';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandler, isConnectionFailure } from '../src/lambda/runtime.js';
import { DIGEST_STATE_NAME } from '../src/digest.js';
import { DAY, FakeDigestStore, KST, staffFixture } from './digestHelpers.js';
import { FakeStore, captureConsole } from './helpers.js';

const TOKEN = ['xoxb', '1111111111', 'TOPSECRETTOKENVALUE'].join('-');
const DB_URL = 'postgresql://alarmops_monitor:DBPASSWORD123@db.internal.example:5432/alarmops?sslmode=require';
const ENV = {
  DATABASE_URL_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:db-AbCdEf',
  SLACK_BOT_TOKEN_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:slack-AbCdEf',
  SES_IDENTITY_ARN: 'arn:aws:ses:ap-northeast-2:111122223333:identity/msp.example',
  SES_FROM_ADDRESS: 'alarmops@msp.example',
  SSO_ALLOWED_DOMAINS: 'msp.example',
};

function deps(store: FakeStore, over: Record<string, unknown> = {}) {
  const fetch = vi.fn(async (_u: unknown, _i?: RequestInit) => new Response(JSON.stringify({ ok: true, ts: '1700000000.000100' }), { status: 200 }));
  const sesSend = vi.fn(async (_c: unknown) => ({ MessageId: 'ses-msg-1' }));
  const secrets = { send: vi.fn(async (cmd: { input: { SecretId?: string } }) => ({ SecretString: cmd.input.SecretId === ENV.SLACK_BOT_TOKEN_SECRET_ARN ? TOKEN : DB_URL })) };
  return { fetch, sesSend, secrets, d: { env: ENV, secrets, fetch: fetch as unknown as typeof globalThis.fetch, sesClient: { send: sesSend }, makeStore: () => store, ...over } };
}
const mailTo = (sesSend: ReturnType<typeof deps>['sesSend']): string[] => sesSend.mock.calls.flatMap(([c]) => (c as { input: { Destination: { ToAddresses: string[] } } }).input.Destination.ToAddresses);

beforeEach(() => { _resetSecretCache(); });

describe('digest e-mail copies: only login-allowed domains (D-55, user decision 12/6)', () => {
  const withOutsider = (): FakeDigestStore => {
    const s = new FakeDigestStore();
    s.staff = { ...staffFixture(), contacts: staffFixture().contacts.map((c) => (c.id === 's-oper' ? { ...c, email: 'oper@outside.example' } : c)) };
    return s;
  };

  it('a contact outside the allowed domain gets no copy; the log has the count and no address', async () => {
    const store = withOutsider();
    const { d, sesSend } = deps(store);
    const { lines } = await captureConsole(async () => { await createHandler(d)(); });
    expect(mailTo(sesSend)).toEqual(['s-admin@msp.example']);
    const text = lines.join('\n');
    expect(text).toContain('digest.recipients_excluded');
    expect(text).not.toContain('outside.example');
  });

  it('SSO_ALLOWED_DOMAINS not set on the Lambda: no e-mail copy at all (fail closed), the Slack digest still goes, the run does not fail', async () => {
    const store = new FakeDigestStore();
    const { d, sesSend, fetch } = deps(store, { env: { ...ENV, SSO_ALLOWED_DOMAINS: undefined } });
    await createHandler(d)();
    expect(sesSend).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('a connection or authentication failure drops the cached store (a corrected secret is read on the next minute)', () => {
  const closing = (store: FakeStore) => Object.assign(store, { close: vi.fn(async () => undefined) });

  for (const [label, err] of [
    ['password authentication failed (28P01)', Object.assign(new Error('password authentication failed for user "x"'), { code: '28P01' })],
    ['connection refused', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ['connection terminated', new Error('Connection terminated unexpectedly')],
    ['connect timeout', new Error('timeout exceeded when trying to connect')],
  ] as const) {
    it(`${label}: the pool is closed, the secret is read again and a new store is made`, async () => {
      const store = closing(new FakeStore());
      store.failDb = err;
      const made: FakeStore[] = [];
      const { d, secrets } = deps(store, { makeStore: () => { const s = made.length === 0 ? store : closing(new FakeStore()); made.push(s); return s; } });
      const h = createHandler(d);
      await captureConsole(async () => { await h().catch(() => undefined); });
      expect(store.close).toHaveBeenCalledTimes(1);
      await expect(h()).resolves.toMatchObject({ sent: 0 });
      expect(made).toHaveLength(2);
      expect(secrets.send.mock.calls.filter(([c]) => c.input.SecretId === ENV.DATABASE_URL_SECRET_ARN)).toHaveLength(2);
    });
  }

  it('the digest step: a data-read connection failure (wrapped in DigestFailedError) also drops the store', async () => {
    const store = Object.assign(new FakeDigestStore(), { close: vi.fn(async () => undefined) });
    store.now = KST(DAY, '10:05');
    store.failData = Object.assign(new Error('password authentication failed'), { code: '28P01' });
    const { d } = deps(store);
    const { error } = await captureConsole(() => createHandler(d)());
    expect(error).toBeDefined();
    expect(store.close).toHaveBeenCalledTimes(1);
  });

  it('a digest data failure that is not a connection failure keeps the store', async () => {
    const store = Object.assign(new FakeDigestStore(), { close: vi.fn(async () => undefined) });
    store.now = KST(DAY, '10:05');
    store.failData = Object.assign(new Error('permission denied for table Incident'), { code: '42501' });
    const { d } = deps(store);
    await captureConsole(() => createHandler(d)());
    expect(store.close).not.toHaveBeenCalled();
  });

  it('"ssl" in an ordinary message is not a connection failure; the driver real connection errors are', () => {
    for (const m of ['invalid ssl option in report template', 'class SslConfig is undefined', 'something about SSL in a log line']) expect(isConnectionFailure(new Error(m)), m).toBe(false);
    for (const m of ['The server does not support SSL connections', 'self-signed certificate in certificate chain', 'unable to verify the first certificate', 'Connection terminated due to connection timeout']) expect(isConnectionFailure(new Error(m)), m).toBe(true);
  });

  it('another error (permission denied) keeps the store: no reconnect storm', async () => {
    const store = closing(new FakeStore());
    store.failDb = Object.assign(new Error('permission denied for table X'), { code: '42501' });
    const makeStore = vi.fn(() => store);
    const { d } = deps(store, { makeStore });
    const h = createHandler(d);
    await captureConsole(async () => { await h().catch(() => undefined); await h().catch(() => undefined); });
    expect(store.close).not.toHaveBeenCalled();
    expect(makeStore).toHaveBeenCalledTimes(1);
  });

  it('a failing close() does not hide the original failure', async () => {
    const store = Object.assign(new FakeStore(), { close: vi.fn(async () => { throw new Error('close failed'); }) });
    store.failDb = new Error('Connection terminated unexpectedly');
    const { d } = deps(store);
    const { error } = await captureConsole(() => createHandler(d)());
    expect(String((error as Error).message)).toContain('monitor invocation failed');
  });
});

describe('digest-stale is judged after the digest ran in the same invocation', () => {
  it('the first run after 10:30 (e.g. the configuration was just fixed) sends the digest and raises no digest-stale', async () => {
    const store = new FakeDigestStore();
    store.now = KST(DAY, '10:45');
    const { d, sesSend, fetch } = deps(store);
    const out = await createHandler(d)();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sesSend).toHaveBeenCalled();
    expect(out).toMatchObject({ opened: 0 });
    expect(store.state(DIGEST_STATE_NAME)?.state ?? 'OK').toBe('OK');
  });

  it('the digest failing does not stop the watch step, and the failure is still thrown at the end', async () => {
    const store = new FakeDigestStore();
    store.now = KST(DAY, '10:05');
    store.failData = new Error('boom');
    const { d } = deps(store);
    const { error, lines } = await captureConsole(() => createHandler(d)());
    expect(error).toBeDefined();
    expect(store.calls).toContain('heartbeats');
    expect(lines.join('\n')).toContain('monitor.digest_failed');
  });

  it('a digest that really did not go out is still reported (a FAILED row opens digest-stale)', async () => {
    const store = new FakeDigestStore();
    store.now = KST(DAY, '10:45');
    await store.claimDigest(DAY, 'SLACK', 'chan-1');
    await store.finishDigest(DAY, 'SLACK', 'chan-1', { status: 'FAILED', slackTs: null, providerMessageId: null });
    const { d } = deps(store);
    const out = await createHandler(d)();
    expect(out).toMatchObject({ opened: 1 });
  });
});
