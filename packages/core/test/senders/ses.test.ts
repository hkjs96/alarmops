import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEND_TIMEOUT_MS } from '../../src/index.js';
import { createSesSender } from '../../src/senders/index.js';
import { inspectCalls, EMAIL_ADDR, FROM, IDENTITY, MemoryLookup, emailMsg, fakeSes, slackMsg, type SesReply } from './harness.js';

let spies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => { spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {})); });
afterEach(() => { vi.useRealTimers(); spies.forEach((s) => s.mockRestore()); });
const logged = () => inspectCalls(spies);

function setup(replies: SesReply[], cfg: { fromAddress?: string; identityArn?: string } = {}) {
  const s = fakeSes(...replies); const lookup = new MemoryLookup();
  const sender = createSesSender({ client: s.client, fromAddress: 'fromAddress' in cfg ? cfg.fromAddress : FROM, identityArn: 'identityArn' in cfg ? cfg.identityArn : IDENTITY, lookup });
  return { s, lookup, sender };
}

describe('SES adapter', () => {
  it('sends one SendEmail with fixed From + identity ARN and one recipient', async () => {
    const { s, sender, lookup } = setup([{ MessageId: 'ses-1' }]);
    expect(await sender.send(emailMsg())).toEqual({ ok: true, providerMessageId: 'ses-1' });
    expect(s.inputs).toHaveLength(1);
    const i = s.inputs[0];
    expect(i.FromEmailAddress).toBe(FROM);
    expect(i.FromEmailAddressIdentityArn).toBe(IDENTITY);
    expect(i.Destination).toEqual({ ToAddresses: [EMAIL_ADDR] });
    expect(i.Content.Simple.Subject.Data).toContain('CPU high');
    expect(i.Content.Simple.Subject.Data).not.toMatch(/[\r\n]/);
    expect(lookup.recorded[0]).toMatchObject({ key: 'job-1', id: 'ses-1' });
  });
  it('a header-injecting title cannot add lines to the subject', async () => {
    const { s, sender } = setup([{ MessageId: 'ses-1' }]);
    await sender.send(emailMsg({ title: 'x\r\nBcc: evil@example.net' }));
    expect(s.inputs[0].Content.Simple.Subject.Data).not.toMatch(/[\r\n]/);
    expect(s.inputs[0].Destination.ToAddresses).toHaveLength(1);
  });
  it('same key twice -> one SES call, same MessageId', async () => {
    const { s, sender } = setup([{ MessageId: 'ses-1' }, { MessageId: 'ses-2' }]);
    const a = await sender.send(emailMsg()); const b = await sender.send(emailMsg());
    expect(b).toEqual(a); expect(s.inputs).toHaveLength(1);
  });
  it('lookup is asked with the job customerId; lookup failure -> no send, retryable', async () => {
    const { s, sender, lookup } = setup([{ MessageId: 'ses-1' }]);
    await sender.send(emailMsg({ customerId: 'cus-9' }));
    expect(new Set(lookup.seenCustomers)).toEqual(new Set(['cus-9']));
    lookup.failFind = true;
    expect(await sender.send(emailMsg({ idempotencyKey: 'x' }))).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
    expect(s.inputs).toHaveLength(1);
  });
  it('MessageRejected -> PROVIDER_REJECTED, not retryable, address not echoed', async () => {
    const { sender } = setup([{ error: { name: 'MessageRejected', message: `Email address is not verified: ${EMAIL_ADDR}` } }]);
    const r = await sender.send(emailMsg());
    expect(r).toMatchObject({ ok: false, retryable: false, code: 'PROVIDER_REJECTED' });
    expect(JSON.stringify(r)).not.toContain('alice.kim');
    expect(logged()).not.toContain('alice.kim');
  });
  it.each(['TooManyRequestsException', 'ThrottlingException', 'Throttling', 'LimitExceededException'])('%s -> RATE_LIMITED, retryable', async (name) => {
    const { sender } = setup([{ error: { name, status: 429 } }]);
    expect(await sender.send(emailMsg())).toMatchObject({ ok: false, retryable: true, code: 'RATE_LIMITED' });
  });
  it('5xx -> PROVIDER_ERROR, retryable', async () => {
    const { sender } = setup([{ error: { name: 'InternalFailure', status: 500 } }]);
    expect(await sender.send(emailMsg())).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
  });
  it('network failure (no status) -> PROVIDER_ERROR, retryable', async () => {
    const { sender } = setup([{ error: { name: 'TimeoutError', status: 0 } }]);
    expect(await sender.send(emailMsg())).toMatchObject({ ok: false, retryable: true });
  });
  it('AccessDenied -> NOT_CONFIGURED, not retryable', async () => {
    const { sender } = setup([{ error: { name: 'AccessDeniedException', status: 403 } }]);
    expect(await sender.send(emailMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
  });
  it('own timeout below SEND_TIMEOUT_MS -> retryable TIMEOUT', async () => {
    vi.useFakeTimers();
    const { sender } = setup([{ hang: true }]);
    const p = sender.send(emailMsg());
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1);
    expect(await p).toMatchObject({ ok: false, retryable: true, code: 'TIMEOUT' });
  });
  it('missing From or identity ARN -> NOT_CONFIGURED, no call (both needed)', async () => {
    for (const cfg of [{ fromAddress: undefined }, { identityArn: undefined }, { fromAddress: '' }, { identityArn: '' }]) {
      const { s, sender } = setup([{ MessageId: 'ses-1' }], cfg);
      expect(await sender.send(emailMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
      expect(s.inputs).toHaveLength(0);
    }
  });
  it('SMS, VOICE and Slack channels throw', async () => {
    const { s, sender } = setup([{ MessageId: 'ses-1' }]);
    await expect(sender.send(emailMsg({ kind: 'SMS', channel: 'SMS', to: '+821012345678' }))).rejects.toThrow();
    await expect(sender.send(emailMsg({ kind: 'VOICE', channel: 'VOICE', to: '+821012345678' }))).rejects.toThrow();
    await expect(sender.send(slackMsg())).rejects.toThrow();
    expect(s.inputs).toHaveLength(0);
  });
  it('the recipient address never reaches console output, on success or failure', async () => {
    const ok = setup([{ MessageId: 'ses-1' }]); await ok.sender.send(emailMsg());
    const bad = setup([{ error: { name: 'MessageRejected', message: EMAIL_ADDR } }]); await bad.sender.send(emailMsg());
    bad.lookup.failRecord = true;
    const rec = setup([{ MessageId: 'ses-9' }]); rec.lookup.failRecord = true; await rec.sender.send(emailMsg());
    expect(logged()).not.toContain('alice.kim');
  });
  it.each(['SendingPausedException', 'AccountSuspendedException'])('%s -> PROVIDER_ERROR retryable (account state, not our config)', async (name) => {
    const { sender } = setup([{ error: { name, status: 400 } }]);
    const r = await sender.send(emailMsg());
    expect(r).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
    if (!r.ok) expect(r.error).toBe(name === 'SendingPausedException' ? 'ses sending_paused' : 'ses account_suspended');
  });
  it.each(['AccessDeniedException', 'NotFoundException', 'MailFromDomainNotVerifiedException', 'UnrecognizedClientException'])('%s -> NOT_CONFIGURED not retryable', async (name) => {
    const { sender } = setup([{ error: { name, status: 400 } }]);
    expect(await sender.send(emailMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
  });
  it('an unnamed 403 -> NOT_CONFIGURED', async () => {
    const { sender } = setup([{ error: { name: 'Error', status: 403 } }]);
    expect(await sender.send(emailMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
  });
  it('an unknown 4xx -> PROVIDER_REJECTED not retryable', async () => {
    const { sender } = setup([{ error: { name: 'BadRequestException', status: 400 } }]);
    expect(await sender.send(emailMsg())).toMatchObject({ ok: false, retryable: false, code: 'PROVIDER_REJECTED' });
  });
  it('concurrent calls with the same key send once (serialized per key)', async () => {
    const { s, sender } = setup([{ MessageId: 'ses-1' }, { MessageId: 'ses-2' }]);
    const [a, b] = await Promise.all([sender.send(emailMsg()), sender.send(emailMsg())]);
    expect(a).toEqual(b); expect(s.inputs).toHaveLength(1);
  });
  it.each([
    'a@example.com b@example.com', 'a@example.com,b@example.com', 'a@example.com;b@example.com', 'Name <a@example.com>',
    'a@example.com\r\nBcc: b@example.com', 'a@example.com\n', '', 'no-at-sign', `${'a'.repeat(250)}@example.com`,
  ])('invalid recipient %j -> INVALID_DESTINATION not retryable, no call', async (to) => {
    const { s, sender } = setup([{ MessageId: 'ses-1' }]);
    const r = await sender.send(emailMsg({ to }));
    expect(r).toMatchObject({ ok: false, retryable: false, code: 'INVALID_DESTINATION' });
    if (!r.ok) expect(r.error).not.toContain('example.com');
    expect(s.inputs).toHaveLength(0);
  });
  it('raw error objects from SES, lookup and recordSent never reach console', async () => {
    const a = setup([{ error: { name: 'InternalFailure', message: `x ${EMAIL_ADDR}`, status: 500 } }]); await a.sender.send(emailMsg());
    const b = setup([{ MessageId: 'x' }]); b.lookup.failFind = true; await b.sender.send(emailMsg());
    const c = setup([{ MessageId: 'x' }]); c.lookup.failRecord = true; await c.sender.send(emailMsg());
    expect(logged()).not.toContain('alice.kim'); expect(logged()).not.toContain('xoxb-');
  });
  it.each([
    ['AccessDeniedException', 403, 'ses access_denied'], ['MailFromDomainNotVerifiedException', 400, 'ses mail_from_domain_not_verified'],
    ['TooManyRequestsException', 429, 'ses too_many_requests'], ['MessageRejected', 400, 'ses message_rejected'],
    ['SomethingUnlistedExceptionWithLongName', 418, 'ses error http 418'], ['Weird', 0, 'ses error'],
  ])('error text uses a fixed label: %s -> %s', async (name, status, text) => {
    const { sender } = setup([{ error: { name, status } }]);
    const r = await sender.send(emailMsg());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe(text);
  });
});
