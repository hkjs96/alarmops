import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEND_TIMEOUT_MS } from '../../src/index.js';
import { createSlackSender } from '../../src/senders/index.js';
import { inspectCalls, MemoryLookup, NEW_TOKEN, TOKEN, fakeFetch, fakeTokens, slackErr, slackMsg, slackOk, type Reply } from './harness.js';

let spies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => { spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {})); });
afterEach(() => { vi.useRealTimers(); spies.forEach((s) => s.mockRestore()); });
const logged = () => inspectCalls(spies);

function setup(replies: Reply[], tokens: Array<string | null> = [TOKEN, NEW_TOKEN]) {
  const f = fakeFetch(...replies); const lookup = new MemoryLookup(); const t = fakeTokens(...tokens);
  const sender = createSlackSender({ tokens: t.source, fetch: f.fn, lookup });
  return { f, lookup, t, sender };
}
const body = (c: { init: { body: string } }) => JSON.parse(c.init.body);

describe('Slack adapter Retry-After', () => {
  const r429 = (v: string): Reply => ({ status: 429, headers: { 'retry-after': v } });
  it('is passed through up to 3600 s and capped there', async () => {
    for (const [header, want] of [['17', 17], ['3600', 3600], ['3601', 3600], ['86400', 3600]] as const) {
      const { sender } = setup([r429(header)]);
      expect(await sender.send(slackMsg({ idempotencyKey: `k-${header}` }))).toMatchObject({ ok: false, retryable: true, code: 'RATE_LIMITED', retryAfterSec: want });
    }
  });
  it('a missing, negative or non-numeric header gives no retryAfterSec', async () => {
    for (const header of ['', '-5', 'soon']) {
      const { sender } = setup([r429(header)]);
      const out = await sender.send(slackMsg({ idempotencyKey: `k-${header}` }));
      expect(out).toMatchObject({ ok: false, retryable: true, code: 'RATE_LIMITED' });
      expect((out as { retryAfterSec?: number }).retryAfterSec).toBeUndefined();
    }
  });
});

describe('Slack adapter', () => {
  it('posts chat.postMessage with the bot token and returns ts as providerMessageId', async () => {
    const { f, sender, lookup } = setup([slackOk('1700000000.000100')]);
    expect(await sender.send(slackMsg())).toEqual({ ok: true, providerMessageId: '1700000000.000100' });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe('https://slack.com/api/chat.postMessage');
    expect(f.calls[0]!.init.method).toBe('POST');
    expect(f.calls[0]!.init.headers.Authorization ?? f.calls[0]!.init.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(body(f.calls[0]!)).toMatchObject({ channel: 'C0123ABCD', text: 'CPU high on web-1' });
    expect(body(f.calls[0]!).thread_ts).toBeUndefined();
    expect(lookup.recorded).toEqual([{ key: 'job-1', channel: 'C0123ABCD', id: '1700000000.000100', threadTs: undefined }]);
  });
  it('same idempotency key twice: second call answers from the lookup, no second post', async () => {
    const { f, sender } = setup([slackOk('1700000000.000100'), slackOk('1700000000.000200')]);
    const a = await sender.send(slackMsg()); const b = await sender.send(slackMsg());
    expect(b).toEqual(a);
    expect(f.calls).toHaveLength(1);
  });
  it('concurrent calls with the same key on one channel still post once (per-channel serialization)', async () => {
    const { f, sender } = setup([slackOk('1700000000.000100'), slackOk('1700000000.000200')]);
    const [a, b] = await Promise.all([sender.send(slackMsg()), sender.send(slackMsg())]);
    expect(a).toEqual(b); expect(f.calls).toHaveLength(1);
  });
  it('same channel is serialized: the second post starts after the first finished', async () => {
    let inflight = 0; let max = 0;
    const fn = (async () => {
      inflight++; max = Math.max(max, inflight);
      await new Promise((r) => setTimeout(r, 5)); inflight--;
      return { status: 200, ok: true, headers: { get: () => null }, json: async () => ({ ok: true, ts: String(Math.random()) }), text: async () => '' };
    }) as unknown as typeof fetch;
    const sender = createSlackSender({ tokens: fakeTokens(TOKEN).source, fetch: fn, lookup: new MemoryLookup() });
    await Promise.all([1, 2, 3].map((i) => sender.send(slackMsg({ idempotencyKey: `k${i}` }))));
    expect(max).toBe(1);
    max = 0;
    await Promise.all([1, 2, 3].map((i) => sender.send(slackMsg({ idempotencyKey: `o${i}`, to: `C0${i}` }))));
    expect(max).toBeGreaterThan(1);
  });
  it('RENOTIFY goes into the incident thread (first message ts); INITIAL does not', async () => {
    const { f, sender, lookup } = setup([slackOk('1700000000.000100'), slackOk('1700000000.000200')]);
    await sender.send(slackMsg());
    expect(lookup.threads.get('inc-1|C0123ABCD')).toBe('1700000000.000100');
    const r = await sender.send(slackMsg({ idempotencyKey: 'job-2', purpose: 'RENOTIFY' }));
    expect(r).toEqual({ ok: true, providerMessageId: '1700000000.000200' });
    expect(body(f.calls[1]!).thread_ts).toBe('1700000000.000100');
    expect(lookup.recorded[1]).toMatchObject({ key: 'job-2', threadTs: '1700000000.000100' });
  });
  it('RESOLVED (kind used by the resolve notice) also threads', async () => {
    const { f, sender, lookup } = setup([slackOk('1700000000.000300')]);
    lookup.threads.set('inc-1|C0123ABCD', '1700000000.000100');
    await sender.send(slackMsg({ idempotencyKey: 'job-3', purpose: 'RESOLVED' as any }));
    expect(body(f.calls[0]!).thread_ts).toBe('1700000000.000100');
  });
  it('lookup is always asked with the job customerId (tenant condition)', async () => {
    const { sender, lookup } = setup([slackOk('1700000000.000100')]);
    await sender.send(slackMsg({ customerId: 'cus-9', purpose: 'RENOTIFY' }));
    expect(lookup.seenCustomers.length).toBeGreaterThan(0);
    expect(new Set(lookup.seenCustomers)).toEqual(new Set(['cus-9']));
  });
  it('lookup failure: no post (could duplicate), retryable PROVIDER_ERROR', async () => {
    const { f, sender, lookup } = setup([slackOk('1700000000.000100')]); lookup.failFind = true;
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
    expect(f.calls).toHaveLength(0);
  });
  it('recordSent failure after a delivered post still reports success, without leaking', async () => {
    const { sender, lookup } = setup([slackOk('1700000000.000100')]); lookup.failRecord = true;
    expect(await sender.send(slackMsg())).toEqual({ ok: true, providerMessageId: '1700000000.000100' });
    expect(logged()).not.toContain('xoxb-');
  });
  it('429 -> retryable RATE_LIMITED carrying Retry-After', async () => {
    const { f, sender } = setup([{ status: 429, headers: { 'retry-after': '30' }, json: { ok: false, error: 'ratelimited' } }]);
    const r = await sender.send(slackMsg());
    expect(r).toMatchObject({ ok: false, retryable: true, code: 'RATE_LIMITED', retryAfterSec: 30 });
    expect(f.calls).toHaveLength(1); // no in-adapter retry
  });
  it('429 without a usable Retry-After is still RATE_LIMITED', async () => {
    const { sender } = setup([{ status: 429, headers: { 'retry-after': 'soon' } }]);
    const r = await sender.send(slackMsg());
    expect(r).toMatchObject({ ok: false, retryable: true, code: 'RATE_LIMITED' });
  });
  it.each(['channel_not_found', 'not_in_channel', 'is_archived'])('%s -> INVALID_DESTINATION, not retryable', async (e) => {
    const { f, sender } = setup([slackErr(e)]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: false, code: 'INVALID_DESTINATION' });
    expect(f.calls).toHaveLength(1);
  });
  it.each(['invalid_auth', 'token_revoked'])('%s: one token refresh, then the call is made again with the new token', async (e) => {
    const { f, sender, t } = setup([slackErr(e), slackOk('1700000000.000100')]);
    expect(await sender.send(slackMsg())).toEqual({ ok: true, providerMessageId: '1700000000.000100' });
    expect(t.refreshes).toBe(1);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1]!.init.headers.Authorization ?? f.calls[1]!.init.headers.authorization).toBe(`Bearer ${NEW_TOKEN}`);
  });
  it.each(['invalid_auth', 'token_revoked'])('%s twice -> NOT_CONFIGURED, not retryable, refreshed only once', async (e) => {
    const { f, sender, t } = setup([slackErr(e)]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
    expect(t.refreshes).toBe(1);
    expect(f.calls).toHaveLength(2);
  });
  it('invalid_auth and the refresh returns the same token -> no second call', async () => {
    const { f, sender } = setup([slackErr('invalid_auth')], [TOKEN]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
    expect(f.calls).toHaveLength(1);
  });
  it('no token -> NOT_CONFIGURED without calling Slack', async () => {
    const { f, sender } = setup([slackOk('1')], [null]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
    expect(f.calls).toHaveLength(0);
  });
  it('5xx -> retryable PROVIDER_ERROR', async () => {
    const { sender } = setup([{ status: 502 }]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
  });
  it('network error -> retryable PROVIDER_ERROR, error text does not echo the exception', async () => {
    const { sender } = setup([{ throws: new Error(`connect ECONNRESET with ${TOKEN}`) }]);
    const r = await sender.send(slackMsg());
    expect(r).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
    expect(JSON.stringify(r)).not.toContain('xoxb-');
    expect(logged()).not.toContain('xoxb-');
  });
  it('own timeout below SEND_TIMEOUT_MS -> retryable TIMEOUT', async () => {
    vi.useFakeTimers();
    const { sender, f } = setup([{ hang: true }]);
    const p = sender.send(slackMsg());
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS - 1);
    expect(await p).toMatchObject({ ok: false, retryable: true, code: 'TIMEOUT' });
    expect(f.calls[0]!.init.signal?.aborted).toBe(true);
  });
  it('a hung call on a channel does not block the queue forever (next call runs after timeout)', async () => {
    vi.useFakeTimers();
    const { sender } = setup([{ hang: true }, slackOk('1700000000.000100')]);
    const a = sender.send(slackMsg()); const b = sender.send(slackMsg({ idempotencyKey: 'job-2' }));
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);
    expect(await a).toMatchObject({ code: 'TIMEOUT' });
    expect(await b).toEqual({ ok: true, providerMessageId: '1700000000.000100' });
  });
  it('invalid JSON / unknown 200 body -> retryable PROVIDER_ERROR', async () => {
    const { sender } = setup([{ json: 'nope' }]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
  });
  it('unknown Slack error code -> PROVIDER_REJECTED, not retryable; text is the short code only', async () => {
    const { sender } = setup([slackErr('msg_too_long')]);
    const r = await sender.send(slackMsg());
    expect(r).toMatchObject({ ok: false, retryable: false, code: 'PROVIDER_REJECTED' });
    if (!r.ok) expect(r.error.length).toBeLessThan(120);
  });
  it('a hostile error string from Slack is masked', async () => {
    const { sender } = setup([slackErr(`bad ${TOKEN} to alice.kim@example.com`)]);
    const r = await sender.send(slackMsg());
    expect(JSON.stringify(r)).not.toContain('xoxb-');
    expect(JSON.stringify(r)).not.toContain('alice.kim');
  });
  it('SMS and VOICE lanes throw; EMAIL on the Slack adapter throws too', async () => {
    const { sender, f } = setup([slackOk('1')]);
    await expect(sender.send(slackMsg({ kind: 'SMS', channel: 'SMS', to: '+821012345678' }))).rejects.toThrow();
    await expect(sender.send(slackMsg({ kind: 'VOICE', channel: 'VOICE', to: '+821012345678' }))).rejects.toThrow();
    await expect(sender.send(slackMsg({ kind: 'EMAIL', channel: 'EMAIL', to: 'a@example.com' }))).rejects.toThrow();
    expect(f.calls).toHaveLength(0);
  });
  it('SLACK_WEBHOOK (retired, D-66) is never posted: NOT_CONFIGURED, not retryable', async () => {
    const { sender, f } = setup([slackOk('1')]);
    expect(await sender.send(slackMsg({ channel: 'SLACK_WEBHOOK' as never }))).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
    expect(f.calls).toHaveLength(0);
  });
  it('SLACK_DM posts to the user id', async () => {
    const { f, sender } = setup([slackOk('1700000000.000100')]);
    await sender.send(slackMsg({ channel: 'SLACK_DM', to: 'U0123ABCD' }));
    expect(body(f.calls[0]!).channel).toBe('U0123ABCD');
  });
  it('the Authorization header is built in exactly one place and the token is in no other request field or log', async () => {
    const { f, sender } = setup([slackOk('1700000000.000100'), slackErr('channel_not_found'), slackErr('invalid_auth')]);
    await sender.send(slackMsg()); await sender.send(slackMsg({ idempotencyKey: 'b' })); await sender.send(slackMsg({ idempotencyKey: 'c' }));
    for (const c of f.calls) {
      expect(c.url).not.toContain('xoxb');
      expect(c.init.body).not.toContain('xoxb');
      const { Authorization, authorization, ...rest } = c.init.headers as Record<string, string>;
      void Authorization; void authorization;
      expect(JSON.stringify(rest)).not.toContain('xoxb');
    }
    expect(logged()).not.toContain('xoxb-');
    expect(logged()).not.toContain('Bearer');
  });
  it.each([401, 403])('HTTP %i -> auth path: one refresh, then NOT_CONFIGURED not retryable', async (status) => {
    const { f, sender, t } = setup([{ status, json: { ok: false } }]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
    expect(t.refreshes).toBe(1); expect(f.calls).toHaveLength(2);
  });
  it('another 4xx -> PROVIDER_REJECTED not retryable', async () => {
    const { sender } = setup([{ status: 400, json: {} }]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: false, code: 'PROVIDER_REJECTED' });
  });
  it.each(['ratelimited', 'rate_limited'])('200 body %s -> RATE_LIMITED retryable', async (e) => {
    const { sender } = setup([slackErr(e)]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: true, code: 'RATE_LIMITED' });
  });
  it.each(['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'])('%s -> PROVIDER_ERROR retryable', async (e) => {
    const { sender } = setup([slackErr(e)]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
  });
  it.each(['account_inactive', 'not_authed', 'missing_scope'])('%s -> NOT_CONFIGURED not retryable', async (e) => {
    const { sender } = setup([slackErr(e)]);
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
  });
  it('a non-machine error string is replaced by a fixed code', async () => {
    const { sender } = setup([slackErr('Some Long Sentence With Spaces')]);
    const r = await sender.send(slackMsg());
    expect(r).toMatchObject({ code: 'PROVIDER_REJECTED' });
    if (!r.ok) expect(r.error).toContain('unknown_error');
  });
  it('mention injection: <!channel>, <@U..>, <!here> and & are escaped in the posted text', async () => {
    const { f, sender } = setup([slackOk('1700000000.000100')]);
    await sender.send(slackMsg({ text: 'x <!channel> <!here> <@U123> <#C1|a> a & b' }));
    const text = body(f.calls[0]!).text as string;
    expect(text).not.toContain('<'); expect(text).not.toContain('>');
    expect(text).toContain('&lt;!channel&gt;'); expect(text).toContain('a &amp; b');
  });
  it('fetch is called with redirect: error', async () => {
    const { f, sender } = setup([slackOk('1700000000.000100')]);
    await sender.send(slackMsg());
    expect((f.calls[0]!.init as { redirect?: string }).redirect).toBe('error');
  });
  it('raw error objects from fetch, lookup and recordSent never reach console', async () => {
    const a = setup([{ throws: Object.assign(new Error(`ECONN ${TOKEN} ${'alice.kim@example.com'}`), { cause: TOKEN }) }]);
    await a.sender.send(slackMsg());
    const b = setup([slackOk('1')]); b.lookup.failFind = true; await b.sender.send(slackMsg());
    const c = setup([slackOk('1')]); c.lookup.failRecord = true; await c.sender.send(slackMsg());
    expect(logged()).not.toContain(TOKEN); expect(logged()).not.toContain('xoxb-'); expect(logged()).not.toContain('alice.kim');
  });
  it('invalid_auth right after a token swap, refresh held back by the 30 s window -> retryable PROVIDER_ERROR, not permanent', async () => {
    const { f, sender, t } = setup([slackErr('invalid_auth')]);
    t.throttle = true;
    expect(await sender.send(slackMsg())).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
    expect(f.calls).toHaveLength(1);
  });
  it('invalid_auth, then the forced re-read itself fails (PROVIDER_ERROR) -> retryable; NOT_CONFIGURED stays permanent', async () => {
    const a = setup([slackErr('invalid_auth')]); a.t.refreshFails = 'PROVIDER_ERROR';
    expect(await a.sender.send(slackMsg())).toMatchObject({ ok: false, retryable: true, code: 'PROVIDER_ERROR' });
    expect(a.f.calls).toHaveLength(1);
    const b = setup([slackErr('invalid_auth')]); b.t.refreshFails = 'NOT_CONFIGURED';
    expect(await b.sender.send(slackMsg())).toMatchObject({ ok: false, retryable: false, code: 'NOT_CONFIGURED' });
  });
  it('throttled refresh that already carries a newer token (refreshed by another job) -> resend at once and succeed', async () => {
    const { f, sender, t } = setup([slackErr('invalid_auth'), slackOk('1700000000.000100')]);
    t.throttle = true; t.throttledToken = NEW_TOKEN;
    expect(await sender.send(slackMsg())).toEqual({ ok: true, providerMessageId: '1700000000.000100' });
    expect(f.calls).toHaveLength(2);
    expect(f.calls[1]!.init.headers.Authorization ?? f.calls[1]!.init.headers.authorization).toBe(`Bearer ${NEW_TOKEN}`);
  });
});
