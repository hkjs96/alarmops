import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SecretTokenSource, _resetSecretCache, maskArn } from '../../src/senders/index.js';
import { ARN, NEW_TOKEN, TOKEN, inspectCalls } from './harness.js';

const mk = (...vals: Array<string | undefined | Error>) => {
  let i = 0; const seen: any[] = [];
  return { seen, client: { async send(cmd: { input: any }) { seen.push(cmd.input); const v = vals[Math.min(i++, vals.length - 1)]; if (v instanceof Error) throw v; return { SecretString: v }; } } };
};
const named = (name: string, message = 'x') => Object.assign(new Error(message), { name });
let spies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  _resetSecretCache(); vi.useFakeTimers();
  spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => { vi.useRealTimers(); spies.forEach((s) => s.mockRestore()); });
const logged = () => inspectCalls(spies);

describe('SecretTokenSource', () => {
  it('reads the secret by ARN and caches it for ~5 minutes', async () => {
    const m = mk(TOKEN); const src = new SecretTokenSource({ arn: ARN, client: m.client });
    expect(await src.get()).toEqual({ ok: true, token: TOKEN });
    await src.get(); await src.get();
    expect(m.seen).toEqual([{ SecretId: ARN }]);
    vi.advanceTimersByTime(4 * 60_000); await src.get();
    expect(m.seen).toHaveLength(1);
    vi.advanceTimersByTime(2 * 60_000); await src.get();
    expect(m.seen).toHaveLength(2);
  });
  it('the cache is module-level: a second source for the same ARN reuses it', async () => {
    const m = mk(TOKEN);
    await new SecretTokenSource({ arn: ARN, client: m.client }).get();
    await new SecretTokenSource({ arn: ARN, client: m.client }).get();
    expect(m.seen).toHaveLength(1);
  });
  it('forceRefresh reads again and returns the new value', async () => {
    const m = mk(TOKEN, NEW_TOKEN); const src = new SecretTokenSource({ arn: ARN, client: m.client });
    await src.get();
    vi.advanceTimersByTime(31_000);
    expect(await src.get({ forceRefresh: true })).toEqual({ ok: true, token: NEW_TOKEN });
    expect(await src.get()).toEqual({ ok: true, token: NEW_TOKEN });
    expect(m.seen).toHaveLength(2);
  });
  it('missing ARN, empty value, missing secret, access denied -> NOT_CONFIGURED', async () => {
    const nc = { ok: false, reason: 'NOT_CONFIGURED' };
    expect(await new SecretTokenSource({ arn: undefined, client: mk(TOKEN).client }).get()).toEqual(nc);
    expect(await new SecretTokenSource({ arn: '', client: mk(TOKEN).client }).get()).toEqual(nc);
    expect(await new SecretTokenSource({ arn: ARN, client: mk(undefined).client }).get()).toEqual(nc);
    expect(await new SecretTokenSource({ arn: ARN, client: mk(named('ResourceNotFoundException')).client }).get()).toEqual(nc);
    expect(await new SecretTokenSource({ arn: ARN, client: mk(named('AccessDeniedException')).client }).get()).toEqual(nc);
  });
  it('a transient SDK failure is not cached and is reported as retryable', async () => {
    const m = mk(named('InternalServiceError'), TOKEN);
    const src = new SecretTokenSource({ arn: ARN, client: m.client });
    expect(await src.get()).toEqual({ ok: false, reason: 'PROVIDER_ERROR' });
    vi.advanceTimersByTime(16_000);
    expect(await src.get()).toEqual({ ok: true, token: TOKEN });
  });
  it('never logs the value, the raw SDK error or the ARN', async () => {
    await new SecretTokenSource({ arn: ARN, client: mk(named('InternalServiceError', `cannot read ${ARN} value ${TOKEN}`)).client }).get();
    await new SecretTokenSource({ arn: ARN, client: mk(TOKEN).client }).get({ forceRefresh: true });
    const out = logged();
    expect(out).not.toContain('xoxb-');
    expect(out).not.toContain('111122223333');
    expect(out).not.toContain('slack-bot-token');
  });
  it('maskArn keeps no account id', () => {
    expect(maskArn(ARN)).not.toContain('111122223333');
    expect(maskArn(ARN)).toMatch(/secretsmanager/);
  });
  it('empty string and whitespace-only values are NOT_CONFIGURED and not cached', async () => {
    const nc = { ok: false, reason: 'NOT_CONFIGURED' };
    expect(await new SecretTokenSource({ arn: ARN, client: mk('').client }).get()).toEqual(nc);
    vi.advanceTimersByTime(16_000);
    expect(await new SecretTokenSource({ arn: ARN, client: mk('   \n ').client }).get()).toEqual(nc);
    vi.advanceTimersByTime(16_000);
    const m = mk(TOKEN);
    expect(await new SecretTokenSource({ arn: ARN, client: m.client }).get()).toEqual({ ok: true, token: TOKEN });
  });
  it('forceRefresh reads at most once per 30 s per ARN; inside the window the cached value is returned', async () => {
    const m = mk(TOKEN, NEW_TOKEN, 'third'); const src = new SecretTokenSource({ arn: ARN, client: m.client });
    await src.get();
    vi.advanceTimersByTime(10_000);
    expect(await src.get({ forceRefresh: true })).toEqual({ ok: true, token: TOKEN, throttled: true });
    expect(await src.get({ forceRefresh: true })).toEqual({ ok: true, token: TOKEN, throttled: true });
    expect(m.seen).toHaveLength(1);
    vi.advanceTimersByTime(21_000);
    expect(await src.get({ forceRefresh: true })).toEqual({ ok: true, token: NEW_TOKEN });
    expect(m.seen).toHaveLength(2);
    expect(await src.get()).toEqual({ ok: true, token: NEW_TOKEN }); // a normal read is never "throttled"
    const other = mk('other'); // a different ARN has its own window
    expect(await new SecretTokenSource({ arn: ARN + '-b', client: other.client }).get({ forceRefresh: true })).toEqual({ ok: true, token: 'other' });
  });
  it('concurrent reads share one in-flight request', async () => {
    let calls = 0; let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const client = { async send() { calls++; await gate; return { SecretString: TOKEN }; } };
    const a = new SecretTokenSource({ arn: ARN, client }); const b = new SecretTokenSource({ arn: ARN, client });
    const ps = [a.get(), b.get(), a.get({ forceRefresh: true })];
    release();
    expect((await Promise.all(ps)).every((r) => r.ok)).toBe(true);
    expect(calls).toBe(1);
  });
  it('a raw SDK error object is never passed to console (inspect, not JSON)', async () => {
    const err = Object.assign(new Error(`denied ${ARN} ${TOKEN}`), { name: 'InternalServiceError', $response: { body: TOKEN } });
    await new SecretTokenSource({ arn: ARN, client: mk(err).client }).get();
    expect(logged()).not.toContain(TOKEN); expect(logged()).not.toContain('111122223333');
  });
  it('a failure is remembered per ARN for 15 s: the same result, no SDK call; then it tries again', async () => {
    const m = mk(named('InternalServiceError'), named('ResourceNotFoundException'), TOKEN);
    const src = new SecretTokenSource({ arn: ARN, client: m.client });
    expect(await src.get()).toEqual({ ok: false, reason: 'PROVIDER_ERROR' });
    vi.advanceTimersByTime(14_000);
    expect(await src.get()).toEqual({ ok: false, reason: 'PROVIDER_ERROR' });
    expect(await src.get({ forceRefresh: true })).toEqual({ ok: false, reason: 'PROVIDER_ERROR' });
    expect(m.seen).toHaveLength(1);
    vi.advanceTimersByTime(2_000);
    expect(await src.get()).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
    expect(m.seen).toHaveLength(2);
    expect(await src.get()).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
    expect(m.seen).toHaveLength(2);
    // another ARN is unaffected
    expect(await new SecretTokenSource({ arn: ARN + '-b', client: mk(TOKEN).client }).get()).toEqual({ ok: true, token: TOKEN });
    vi.advanceTimersByTime(16_000);
    expect(await src.get()).toEqual({ ok: true, token: TOKEN });
  });
  it('the read_failed warning carries a fixed snake label, even for a long SDK name', async () => {
    await new SecretTokenSource({ arn: ARN, client: mk(named('ResourceNotFoundException', `x ${ARN}`)).client }).get();
    expect(logged()).toContain('resource_not_found');
    _resetSecretCache();
    await new SecretTokenSource({ arn: ARN, client: mk(named('SomethingUnlistedAndVeryLongExceptionName')).client }).get();
    expect(logged()).not.toContain('Unlisted');
  });
});
