import { _resetSecretCache } from '@alarmops/core/senders';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DigestFailedError } from '../src/digest.js';
import { createHandler } from '../src/lambda/runtime.js';
import { DeliveryFailedError } from '../src/watcher.js';
import { FakeDigestStore } from './digestHelpers.js';
import { ADDRESS, FakeStore, SLACK_ID, captureConsole, hb, healthy } from './helpers.js';

const TOKEN = ['xoxb', '1111111111', 'TOPSECRETTOKENVALUE'].join('-');
const DB_URL = 'postgresql://alarmops_monitor:DBPASSWORD123@db.internal.example:5432/alarmops?sslmode=require';
const ENV = {
  DATABASE_URL_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:db-AbCdEf',
  SLACK_BOT_TOKEN_SECRET_ARN: 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:slack-AbCdEf',
  SES_IDENTITY_ARN: 'arn:aws:ses:ap-northeast-2:111122223333:identity/msp.example',
  SES_FROM_ADDRESS: 'alarmops@msp.example',
  SSO_ALLOWED_DOMAINS: 'msp.example', // digest e-mail copies go only to the login-allowed domains (user decision 12/6)
};
type Body = { channel: string; text: string };

function deps(store: FakeStore, over: Record<string, unknown> = {}) {
  const fetch = vi.fn(async (_u: unknown, _i?: RequestInit) => new Response(JSON.stringify({ ok: true, ts: '1700000000.000100' }), { status: 200 }));
  const sesSend = vi.fn(async (_c: unknown) => ({ MessageId: 'ses-msg-1' }));
  const secrets = { send: vi.fn(async (cmd: { input: { SecretId?: string } }) => ({ SecretString: cmd.input.SecretId === ENV.SLACK_BOT_TOKEN_SECRET_ARN ? TOKEN : DB_URL })) };
  return { fetch, sesSend, d: { env: ENV, secrets, fetch: fetch as unknown as typeof globalThis.fetch, sesClient: { send: sesSend }, makeStore: () => store, ...over } };
}
const bodies = (f: ReturnType<typeof deps>['fetch']): Body[] => f.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Body);
const degraded = (store: FakeStore) => { store.rows = healthy().map((r) => (r.name === 'notify' ? hb('notify', { lastStatus: 'DEGRADED' }) : r)); };

beforeEach(() => { _resetSecretCache(); });

describe('handler: the 10:00 digest step (D-46)', () => {
  it('a due digest goes out through the real adapters (mocked network), once across two invocations', async () => {
    const store = new FakeDigestStore();
    const { d, fetch, sesSend } = deps(store);
    const h = createHandler(d);
    await h();
    await h();
    expect(bodies(fetch).filter((b) => b.channel === 'C0MSPDIGEST')).toHaveLength(1);
    expect(sesSend).toHaveBeenCalledTimes(2);
    expect(store.calls.indexOf('heartbeats')).toBeGreaterThanOrEqual(0);
  });

  it('a store without digest support (the watcher-only fake) simply skips the step', async () => {
    const store = new FakeStore();
    const { d, fetch, sesSend } = deps(store);
    await createHandler(d)();
    expect(fetch).not.toHaveBeenCalled();
    expect(sesSend).not.toHaveBeenCalled();
  });

  it('a digest failure never blocks the watch step, and still ends the invocation with an error that carries no driver text', async () => {
    const store = new FakeDigestStore();
    degraded(store);
    store.failData = new Error('boom postgresql://u:DBPASSWORD123@db.internal.example');
    const { d, fetch } = deps(store);
    const { error, lines } = await captureConsole(() => createHandler(d)());
    expect(error).toBeInstanceOf(DigestFailedError);
    expect(bodies(fetch).filter((b) => b.channel === SLACK_ID.oncall)).toHaveLength(1); // the watcher's DM went out
    expect(lines.join('\n')).not.toMatch(/DBPASSWORD|db\.internal/);
    expect(String((error as Error).message)).not.toMatch(/DBPASSWORD|db\.internal|boom/);
  });

  it('a digest send failure throws DigestFailedError after the watch step finished', async () => {
    const store = new FakeDigestStore();
    degraded(store);
    const failing = vi.fn(async (_u: unknown, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as Body;
      return new Response(JSON.stringify(b.channel === 'C0MSPDIGEST' ? { ok: false, error: 'channel_not_found' } : { ok: true, ts: '1.1' }), { status: 200 });
    });
    const { d } = deps(store, { fetch: failing });
    expect(await createHandler(d)().catch((x: unknown) => x)).toBeInstanceOf(DigestFailedError);
    expect(failing).toHaveBeenCalledTimes(2); // the watcher's DM and the digest
  });

  it('a watch failure does not skip the digest, and the watch error is the one thrown', async () => {
    const store = new FakeDigestStore();
    degraded(store);
    const sesSend = vi.fn(async (c: { input: { Destination: { ToAddresses: string[] } } }) => {
      if (c.input.Destination.ToAddresses[0] === ADDRESS.oncall) throw Object.assign(new Error('no'), { name: 'MessageRejected' });
      return { MessageId: 'm' };
    });
    const fetchFail = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'channel_not_found' }), { status: 200 }));
    const { d } = deps(store, { fetch: fetchFail, sesClient: { send: sesSend } });
    expect(await createHandler(d)().catch((x: unknown) => x)).toBeInstanceOf(DeliveryFailedError);
    expect([...store.deliveries.keys()].some((k) => k.startsWith('2026-12-03|EMAIL|s-admin'))).toBe(true);
  });
});
