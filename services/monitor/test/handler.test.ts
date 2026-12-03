import { _resetSecretCache } from '@alarmops/core/senders';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotConfiguredError, loadConfig } from '../src/config.js';
import { createInvocationLookup } from '../src/lookup.js';
import { createHandler } from '../src/lambda/runtime.js';
import { ADDRESS, FakeStore, SLACK_ID, captureConsole, hb, healthy } from './helpers.js';

// built at run time so that no token-shaped literal sits in the repository (secret scanning)
const TOKEN = ['xoxb', '1111111111', 'TOPSECRETTOKENVALUE'].join('-');
const DB_URL = 'postgresql://alarmops_monitor:DBPASSWORD123@db.internal.example:5432/alarmops?sslmode=require';
const ENV = {
  DATABASE_URL_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:db-AbCdEf',
  SLACK_BOT_TOKEN_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:slack-AbCdEf',
  SES_IDENTITY_ARN: 'arn:aws:ses:ap-northeast-2:111122223333:identity/msp.example',
  SES_FROM_ADDRESS: 'alarmops@msp.example',
};

const secrets = () => ({
  send: vi.fn(async (cmd: { input: { SecretId?: string } }) => ({ SecretString: cmd.input.SecretId === ENV.SLACK_BOT_TOKEN_SECRET_ARN ? TOKEN : DB_URL })),
});

function deps(store: FakeStore, over: Record<string, unknown> = {}) {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, ts: '1700000000.000100' }), { status: 200 }));
  const sesSend = vi.fn(async () => ({ MessageId: 'ses-msg-1' }));
  return { fetch, sesSend, d: { env: ENV, secrets: secrets(), fetch: fetch as unknown as typeof globalThis.fetch, sesClient: { send: sesSend }, makeStore: () => store, ...over } };
}

beforeEach(() => { _resetSecretCache(); });

describe('loadConfig: fail closed', () => {
  it('reads the four settings', () => {
    expect(loadConfig(ENV)).toEqual({ databaseUrlSecretArn: ENV.DATABASE_URL_SECRET_ARN, slackBotTokenSecretArn: ENV.SLACK_BOT_TOKEN_SECRET_ARN, sesIdentityArn: ENV.SES_IDENTITY_ARN, sesFromAddress: ENV.SES_FROM_ADDRESS });
  });
  for (const name of Object.keys(ENV)) {
    it(`throws NotConfiguredError when ${name} is missing or blank, naming the setting only`, () => {
      for (const v of [undefined, '', '   ']) {
        const e = (() => { try { loadConfig({ ...ENV, [name]: v }); } catch (err) { return err; } })();
        expect(e).toBeInstanceOf(NotConfiguredError);
        expect((e as NotConfiguredError).message).toContain(name);
        expect((e as NotConfiguredError).message).not.toContain('arn:aws');
      }
    });
  }
});

describe('handler', () => {
  for (const name of Object.keys(ENV)) {
    it(`rejects when ${name} is missing, before any DB or provider call`, async () => {
      const store = new FakeStore();
      const { d, fetch, sesSend } = deps(store, { env: { ...ENV, [name]: undefined } });
      const { error, lines } = await captureConsole(() => createHandler(d)());
      expect(error).toBeInstanceOf(NotConfiguredError);
      expect(lines.join('\n')).toContain('monitor.not_configured');
      expect(lines.join('\n')).toContain(name);
      expect(lines.join('\n')).not.toContain('arn:aws');
      expect(store.calls).toEqual([]);
      expect(d.secrets.send).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(sesSend).not.toHaveBeenCalled();
    });
  }

  it('healthy: reads the DB URL once per container, sends nothing, returns counts', async () => {
    const store = new FakeStore();
    const { d, fetch, sesSend } = deps(store);
    const h = createHandler(d);
    const out = await h();
    await h();
    expect(out).toMatchObject({ opened: 0, repeated: 0, recovered: 0, sent: 0 });
    expect(fetch).not.toHaveBeenCalled();
    expect(sesSend).not.toHaveBeenCalled();
    expect(d.secrets.send.mock.calls.filter(([c]) => c.input.SecretId === ENV.DATABASE_URL_SECRET_ARN)).toHaveLength(1);
  });

  it('a problem goes out through the real Slack and SES adapters (mocked network): DM to the Slack user id, mail from the configured identity', async () => {
    const store = new FakeStore();
    store.rows = healthy().map((r) => (r.name === 'notify' ? hb('notify', { lastStatus: 'DEGRADED' }) : r));
    const { d, fetch, sesSend } = deps(store);
    const out = await createHandler(d)();
    expect(out).toMatchObject({ opened: 1, sent: 2 });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://slack.com/api/chat.postMessage');
    expect(JSON.parse(String(init.body))).toMatchObject({ channel: SLACK_ID.oncall });
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    const mail = (sesSend.mock.calls[0] as unknown as [{ input: Record<string, unknown> }])[0].input as { Destination: { ToAddresses: string[] }; FromEmailAddress: string; FromEmailAddressIdentityArn: string };
    expect(mail.Destination.ToAddresses).toEqual([ADDRESS.oncall]);
    expect(mail.FromEmailAddress).toBe(ENV.SES_FROM_ADDRESS);
    expect(mail.FromEmailAddressIdentityArn).toBe(ENV.SES_IDENTITY_ARN);
  });

  it('console output of a whole alerting run holds no token, DB password, address, Slack id or secret ARN', async () => {
    const store = new FakeStore();
    store.rows = healthy().map((r) => (r.name === 'notify' ? hb('notify', { lastStatus: 'DEGRADED' }) : r));
    const failing = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'channel_not_found' }), { status: 200 }));
    const { d } = deps(store, { fetch: failing, sesClient: { send: vi.fn(async () => { throw Object.assign(new Error(`rejected ${ADDRESS.oncall}`), { name: 'MessageRejected' }); }) } });
    const h = createHandler(d);
    const { lines, error } = await captureConsole(async () => { await h().catch(() => undefined); store.advance(60_000); await h().catch(() => undefined); });
    expect(error).toBeUndefined();
    expect(lines.length).toBeGreaterThan(0);
    const text = lines.join('\n');
    for (const bad of [TOKEN, 'TOPSECRET', 'DBPASSWORD', 'db.internal', ADDRESS.oncall, 'msp.example', SLACK_ID.oncall, '111122223333', 'arn:aws']) expect(text).not.toContain(bad);
  });

  it('a DB failure makes the invocation fail with a message that carries neither the URL nor the driver text', async () => {
    const store = new FakeStore();
    store.failDb = new Error(`connect ECONNREFUSED db.internal.example:5432 password=DBPASSWORD123`);
    const { d } = deps(store);
    const { error, lines } = await captureConsole(() => createHandler(d)());
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).not.toMatch(/DBPASSWORD|db\.internal|ECONNREFUSED/);
    expect(lines.join('\n')).not.toMatch(/DBPASSWORD|db\.internal/);
  });

  it('a secret that cannot be read fails the invocation, and is read again on the next one', async () => {
    const store = new FakeStore();
    const { d } = deps(store);
    let fail = true;
    d.secrets.send.mockImplementation(async (cmd: { input: { SecretId?: string } }) => {
      if (fail && cmd.input.SecretId === ENV.DATABASE_URL_SECRET_ARN) throw Object.assign(new Error('nope DBPASSWORD123'), { name: 'AccessDeniedException' });
      return { SecretString: cmd.input.SecretId === ENV.SLACK_BOT_TOKEN_SECRET_ARN ? TOKEN : DB_URL };
    });
    const h = createHandler(d);
    await expect(h()).rejects.toThrow();
    fail = false;
    await expect(h()).resolves.toMatchObject({ sent: 0 });
  });

  it('refuses a connection string without TLS when running in Lambda (the URL is not echoed)', async () => {
    const store = new FakeStore();
    const { d } = deps(store, { env: { ...ENV, AWS_LAMBDA_FUNCTION_NAME: 'monitor' } });
    d.secrets.send.mockImplementation(async (cmd: { input: { SecretId?: string } }) => ({ SecretString: cmd.input.SecretId === ENV.SLACK_BOT_TOKEN_SECRET_ARN ? TOKEN : 'postgresql://alarmops_monitor:DBPASSWORD123@db.internal.example:5432/alarmops' }));
    const makeStore = vi.fn(() => store);
    const e = await createHandler({ ...d, makeStore })().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NotConfiguredError);
    expect(String((e as Error).message)).not.toContain('DBPASSWORD');
    expect(makeStore).not.toHaveBeenCalled();
  });
});

describe('createInvocationLookup (the in-memory SentMessageLookup)', () => {
  it('answers from what this invocation recorded and from nothing else; a new lookup starts empty (the DB claim is the cross-invocation guard)', async () => {
    const a = createInvocationLookup();
    expect(await a.findByKey('k1', null)).toBeNull();
    await a.recordSent('k1', 'U0X', 'ts-1', { incidentId: 'monitor:notify', customerId: null });
    expect(await a.findByKey('k1', null)).toBe('ts-1');
    expect(await a.findByKey('k2', null)).toBeNull();
    expect(await createInvocationLookup().findByKey('k1', null)).toBeNull();
  });
  it('never widens across tenants: a lookup for a customer id finds nothing recorded for MSP-wide (null)', async () => {
    const a = createInvocationLookup();
    await a.recordSent('k1', 'U0X', 'ts-1', { incidentId: 'monitor:notify', customerId: null });
    expect(await a.findByKey('k1', 'cust-1')).toBeNull();
  });
});
