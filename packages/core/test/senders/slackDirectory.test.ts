/**
 * #332 Slack directory adapter (e-mail -> Slack user id, then one DM). Expected values come from the Slack Web API rules
 * (users.lookupByEmail, chat.postMessage) and from the issue's reason list, not from what the adapter returns.
 * Proposed port (implementation follows this): `createSlackDirectory({ tokens, fetch, timeoutMs? })` exported from `src/senders/index.js`
 *   .lookupByEmail(email) -> { ok: true, user: { id, deleted?, is_bot?, is_app_user?, is_restricted?, is_ultra_restricted? } } | { ok: false, reason }
 *   .sendDm(slackUserId)  -> { ok: true } | { ok: false, reason }
 * lookup reasons: users_not_found | missing_scope | timeout | rate_limited | not_configured | slack_error
 * dm reasons:     dm_failed | timeout | rate_limited | not_configured | missing_scope
 * No real network: only the injected fetch is called.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as senders from '../../src/senders/index.js';
import { EMAIL_ADDR, TOKEN, fakeFetch, fakeTokens, slackErr, type Reply } from './harness.js';

const make = (replies: Reply[], tokens: Array<string | null> = [TOKEN], timeoutMs = 40) => {
  const f = fakeFetch(...replies);
  const t = fakeTokens(...tokens);
  const factory = (senders as unknown as Record<string, ((c: unknown) => any) | undefined>).createSlackDirectory!;
  expect(typeof factory, 'createSlackDirectory is exported from senders/index').toBe('function');
  return { f, dir: factory({ tokens: t.source, fetch: f.fn, timeoutMs }) };
};
const FOUND: Reply = { json: { ok: true, user: { id: 'U0FOUND01', deleted: false, is_bot: false, is_app_user: false, is_restricted: false, is_ultra_restricted: false, profile: { email: EMAIL_ADDR, real_name: 'Alice Kim' } } } };
const auth = (c: { init: { headers: Record<string, string> } }) => c.init.headers.Authorization ?? c.init.headers.authorization;
const sentBody = (c: { url: string; init: { body: string } }) => `${c.url} ${c.init.body ?? ''}`;

afterEach(() => { vi.useRealTimers(); });

describe('Slack directory adapter: lookup', () => {
  it('calls users.lookupByEmail once with the Bearer token and the address, and hands back the user flags', async () => {
    const { f, dir } = make([FOUND]);
    const out = await dir.lookupByEmail(EMAIL_ADDR);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url.startsWith('https://slack.com/api/users.lookupByEmail')).toBe(true);
    expect(auth(f.calls[0]!)).toBe(`Bearer ${TOKEN}`);
    expect(decodeURIComponent(sentBody(f.calls[0]!))).toContain(EMAIL_ADDR);
    expect(out.ok).toBe(true);
    expect(out.user).toMatchObject({ id: 'U0FOUND01', deleted: false, is_bot: false });
  });

  it('hands back is_stranger (a Slack Connect user from another workspace) so the caller can refuse it', async () => {
    const { dir } = make([{ json: { ok: true, user: { id: 'U0FOUND01', is_stranger: true } } }]);
    const out = await dir.lookupByEmail(EMAIL_ADDR);
    expect(out.ok).toBe(true);
    expect(out.user).toMatchObject({ id: 'U0FOUND01', is_stranger: true });
  });

  it.each([
    ['users_not_found', slackErr('users_not_found'), 'users_not_found'],
    ['missing_scope', slackErr('missing_scope'), 'missing_scope'],
    ['ratelimited code', slackErr('ratelimited'), 'rate_limited'],
    ['HTTP 429', { status: 429, headers: { 'retry-after': '3' } }, 'rate_limited'],
    ['invalid_auth', slackErr('invalid_auth'), 'not_configured'],
    ['token_revoked', slackErr('token_revoked'), 'not_configured'],
    ['hang', { hang: true }, 'timeout'],
    ['some other code', slackErr('internal_error'), 'slack_error'],
  ] as Array<[string, Reply, string]>)('%s -> reason %s', async (_n, reply, reason) => {
    const { dir } = make([reply]);
    expect(await dir.lookupByEmail(EMAIL_ADDR)).toEqual({ ok: false, reason });
  });

  it('no token: not_configured and Slack is never called', async () => {
    const { f, dir } = make([FOUND], [null]);
    expect(await dir.lookupByEmail(EMAIL_ADDR)).toEqual({ ok: false, reason: 'not_configured' });
    expect(f.calls).toHaveLength(0);
  });

  it('a network error does not throw and carries neither the token nor the address', async () => {
    const { dir } = make([{ throws: new Error(`down ${TOKEN} ${EMAIL_ADDR}`) }]);
    const out = await dir.lookupByEmail(EMAIL_ADDR);
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(JSON.stringify(out)).not.toContain(EMAIL_ADDR);
  });
});

describe('Slack directory adapter: DM', () => {
  it('posts chat.postMessage ONCE with channel = the user id and the Bearer token', async () => {
    const { f, dir } = make([{ json: { ok: true, ts: '1700000000.000100', channel: 'D0DM' } }]);
    expect(await dir.sendDm('U0FOUND01')).toEqual({ ok: true });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.url).toBe('https://slack.com/api/chat.postMessage');
    expect(auth(f.calls[0]!)).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(f.calls[0]!.init.body).channel).toBe('U0FOUND01');
  });

  it.each([
    ['ok:false', slackErr('user_not_found'), 'dm_failed'],
    ['cannot_dm_bot', slackErr('cannot_dm_bot'), 'dm_failed'],
    ['missing_scope', slackErr('missing_scope'), 'missing_scope'],
    ['ratelimited code', slackErr('ratelimited'), 'rate_limited'],
    ['HTTP 429', { status: 429 }, 'rate_limited'],
    ['invalid_auth', slackErr('invalid_auth'), 'not_configured'],
    ['token_revoked', slackErr('token_revoked'), 'not_configured'],
    ['hang', { hang: true }, 'timeout'],
  ] as Array<[string, Reply, string]>)('%s -> reason %s, and no second call', async (_n, reply, reason) => {
    const { f, dir } = make([reply]);
    expect(await dir.sendDm('U0FOUND01')).toEqual({ ok: false, reason });
    expect(f.calls).toHaveLength(1);
  });

  it('no token: not_configured, Slack is never called', async () => {
    const { f, dir } = make([FOUND], [null]);
    expect(await dir.sendDm('U0FOUND01')).toEqual({ ok: false, reason: 'not_configured' });
    expect(f.calls).toHaveLength(0);
  });
});
