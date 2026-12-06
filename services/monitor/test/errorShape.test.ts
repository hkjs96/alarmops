import { _resetSecretCache } from '@alarmops/core/senders';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DigestFailedError } from '../src/digest.js';
import { createHandler } from '../src/lambda/runtime.js';
import { DAY, FakeDigestStore, KST } from './digestHelpers.js';
import { captureConsole } from './helpers.js';

// What leaves the handler is serialised by the Lambda runtime (enumerable own properties, name, message, stack).
// It must carry a label only: no cause, host, port, address or driver text.
const LEAK = ['db.internal.example', '5432', 'DBPASSWORD123', '10.0.0.7', 'ECONNREFUSED', 'password authentication failed'];
const driverError = (): Error => Object.assign(new Error('connect ECONNREFUSED 10.0.0.7:5432 password authentication failed DBPASSWORD123'), { code: '28P01', address: '10.0.0.7', port: 5432, host: 'db.internal.example' });

const TOKEN = ['xoxb', '1111111111', 'TOPSECRETTOKENVALUE'].join('-');
const DB_URL = 'postgresql://alarmops_monitor:DBPASSWORD123@db.internal.example:5432/alarmops?sslmode=require';
const ENV = {
  DATABASE_URL_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:db-AbCdEf',
  SLACK_BOT_TOKEN_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:slack-AbCdEf',
  SES_IDENTITY_ARN: 'arn:aws:ses:ap-northeast-2:111122223333:identity/msp.example',
  SES_FROM_ADDRESS: 'alarmops@msp.example',
  SSO_ALLOWED_DOMAINS: 'msp.example',
};
const secrets = () => ({ send: vi.fn(async (cmd: { input: { SecretId?: string } }) => ({ SecretString: cmd.input.SecretId === ENV.SLACK_BOT_TOKEN_SECRET_ARN ? TOKEN : DB_URL })) });
const fetchOk = vi.fn(async () => new Response(JSON.stringify({ ok: true, ts: '1.1' }), { status: 200 }));

/** Every way a serialiser could look at the error. */
function views(e: unknown): string {
  const o = e as Record<string, unknown>;
  return [Object.keys(o).join(','), JSON.stringify(o), JSON.stringify(Object.assign({}, o)), JSON.stringify(Object.getOwnPropertyNames(o)), String(o.message), String(o.stack ?? '').split('\n')[0]].join('\n');
}

beforeEach(() => { _resetSecretCache(); });

describe('DigestFailedError keeps its cause out of every serialisation', () => {
  it('the cause is reachable (the runtime judges it) but not enumerable', () => {
    const cause = driverError();
    const e = new DigestFailedError('error', cause);
    expect((e as Error & { cause?: unknown }).cause).toBe(cause);
    expect(Object.keys(e)).not.toContain('cause');
    const v = views(e);
    for (const bad of LEAK) expect(v).not.toContain(bad);
    expect(JSON.parse(JSON.stringify(e))).toEqual({ label: 'error', name: 'DigestFailedError' });
  });
});

describe('what the handler throws carries a label only', () => {
  it('digest data failure with a driver error: the thrown error has no cause and no driver text', async () => {
    const store = Object.assign(new FakeDigestStore(), { close: vi.fn(async () => undefined) });
    store.now = KST(DAY, '10:05');
    store.failData = driverError();
    const { error, lines } = await captureConsole(() => createHandler({ env: ENV, secrets: secrets(), fetch: fetchOk as unknown as typeof fetch, sesClient: { send: vi.fn(async () => ({ MessageId: 'm' })) }, makeStore: () => store })());
    expect(error).toBeInstanceOf(DigestFailedError);
    expect((error as { cause?: unknown }).cause).toBeUndefined();
    expect(Object.getOwnPropertyNames(error)).not.toContain('cause');
    const v = views(error);
    for (const bad of LEAK) expect(v).not.toContain(bad);
    for (const bad of LEAK) expect(lines.join('\n')).not.toContain(bad);
    expect(store.close).toHaveBeenCalledTimes(1); // the connection failure was still recognised
  });

  it('a digest send failure (label send_failed) is thrown as a label-only error as well', async () => {
    const store = new FakeDigestStore();
    store.now = KST(DAY, '10:05');
    const failing = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'channel_not_found' }), { status: 200 }));
    const { error } = await captureConsole(() => createHandler({ env: ENV, secrets: secrets(), fetch: failing as unknown as typeof fetch, sesClient: { send: vi.fn(async () => ({ MessageId: 'm' })) }, makeStore: () => store })());
    expect(error).toBeInstanceOf(DigestFailedError);
    expect((error as { cause?: unknown }).cause).toBeUndefined();
    expect(JSON.parse(JSON.stringify(error))).toEqual({ label: 'send_failed', name: 'DigestFailedError' });
  });
});
