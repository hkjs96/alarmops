/**
 * #318: problems that open (or repeat, or recover) in the same run go out as ONE message per recipient.
 * Expectations come from the criteria (counts, titles, line order, keys, rollback rules), not from the code's output.
 * Assumed API: `buildBundleMessage(items: { claim: Claim; problem: Problem | undefined }[], target: Target): OutboundMessage`.
 */
import { type OutboundMessage } from '@alarmops/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Claim, Problem, Target } from '../src/types.js';
import { DeliveryFailedError, buildBundleMessage, buildMessage, runWatcher } from '../src/watcher.js';
import { ADDRESS, FakeStore, MIN, SLACK_ID, T0, hb, healthy, senders, staff, world } from './helpers.js';

// lets one test make resolveTargets return a lane that must be refused
const hooks = vi.hoisted(() => ({ targets: null as null | (() => unknown[]) }));
vi.mock('../src/recipients.js', async (orig) => {
  const real = await orig<typeof import('../src/recipients.js')>();
  return { ...real, resolveTargets: (...a: Parameters<typeof real.resolveTargets>) => (hooks.targets ? hooks.targets() : real.resolveTargets(...a)) };
});

let store: FakeStore;
let s: ReturnType<typeof senders>;
const logs: Array<Record<string, unknown>> = [];
const logFn = (level: string, msg: string, data?: Record<string, unknown>) => { logs.push({ level, msg, ...data }); };
type Extra = (now: Date) => Promise<Problem[]>;
const run = (extraProblems?: Extra) => runWatcher({ store, senders: s.bundle, log: logFn as never, ...(extraProblems ? { extraProblems } : {}) });
const all = (): OutboundMessage[] => [...s.slack.sent, ...s.email.sent];
// messages sent after this call, cut per channel (all() is Slack-then-email, not chronological)
const mark = () => { const a = s.slack.sent.length, b = s.email.sent.length; return () => [...s.slack.sent.slice(a), ...s.email.sent.slice(b)]; };
const outcome = async (extra?: Extra) => (await run(extra).then(() => null, (e: unknown) => e)) as (Error & { label?: string }) | null;
const FOUR = ['group', 'reconcile', 'escalation', 'notify'];
const stale = (names: string[]) => { store.rows = healthy().map((r) => (names.includes(r.name) ? hb(r.name, { finishedAgeMs: 600_000 }) : r)); };
const degraded = () => { store.rows = healthy().map((r) => (r.name === 'notify' ? hb('notify', { lastStatus: 'DEGRADED' }) : r)); };
const failWith = (code: 'NOT_CONFIGURED' | 'TIMEOUT' | undefined) => {
  const f = async () => ({ ok: false as const, error: 'x', retryable: code === 'TIMEOUT', ...(code ? { code } : {}) });
  s.slack.send = f; s.email.send = f;
};
const lines = (m: OutboundMessage): string[] => m.text.split('\n').filter((l) => l.startsWith('- '));
const states = (names: string[]) => names.map((n) => store.state(n)?.state);
const claimedLogs = () => logs.filter((l) => l.msg === 'monitor.claimed');
const claim = (name: string, over: Partial<Claim> = {}): Claim => ({ kind: 'open', name, openedAt: T0, repeat: 0, sentAt: T0, prev: { state: 'OK', openedAt: null, lastSentAt: null }, ...over });
const target: Target = { channel: 'EMAIL', to: ADDRESS.oncall, targetId: 'oncall' };
const item = (name: string, over: Partial<Claim> = {}) => ({ claim: claim(name, over), problem: { name, reason: `사유-${name}` } as Problem | undefined });

beforeEach(() => { store = new FakeStore(); s = senders(); logs.length = 0; hooks.targets = null; });

describe('bundle: one message per recipient', () => {
  it('four names open in one run: 2 messages (Slack DM + e-mail to the one on-call person), all four PROBLEM', async () => {
    stale(FOUR);
    await run();
    expect(all()).toHaveLength(2);
    expect(s.slack.sent).toHaveLength(1);
    expect(s.email.sent).toHaveLength(1);
    expect(states(FOUR)).toEqual(['PROBLEM', 'PROBLEM', 'PROBLEM', 'PROBLEM']);
  });

  it('title, line order, reasons, purpose and severity of the open bundle', async () => {
    stale(FOUR);
    await run();
    for (const m of all()) {
      expect(m.title).toBe('[AlarmOps] 문제 4건: 틱 작업 group 외 3');
      expect(m.purpose as string).toBe('INITIAL');
      expect(m.severity).toBe('SEV_1');
      const ls = lines(m);
      expect(ls.map((l) => l.split(':')[0])).toEqual(['- 틱 작업 group', '- 틱 작업 reconcile', '- 틱 작업 escalation', '- 틱 작업 notify']);
      for (const l of ls) expect(l).toContain('10분 전');
    }
  });

  it('a single problem keeps today\'s message: title, keys, recovery', async () => {
    degraded();
    await run();
    const openedAt = store.state('notify')!.openedAt!.toISOString();
    expect(all().map((m) => m.title)).toEqual(['[AlarmOps] 이상: 틱 작업 notify', '[AlarmOps] 이상: 틱 작업 notify']);
    expect(s.slack.sent[0]!.idempotencyKey).toBe(`monitor:notify:${openedAt}:0:SLACK_DM:oncall`);
    store.rows = healthy();
    store.advance(MIN);
    await run();
    const rec = s.email.sent.at(-1)!;
    expect(rec.title).toBe('[AlarmOps] 복구: 틱 작업 notify');
    expect(rec.idempotencyKey).toBe(`monitor:notify:${openedAt}:recovered:EMAIL:oncall`);
  });

  it('open 2 and recover 2 in one run: an open bundle (INITIAL) and a recover bundle (RESOLVED, SEV_3) per recipient', async () => {
    stale(['group', 'reconcile']);
    await run();
    expect(all()).toHaveLength(2);
    stale(['escalation', 'notify']);
    store.advance(MIN);
    const since = mark();
    await run();
    const fresh = since();
    expect(fresh).toHaveLength(4);
    const open = fresh.filter((m) => (m.purpose as string) === 'INITIAL');
    const rec = fresh.filter((m) => (m.purpose as string) === 'RESOLVED');
    expect(open).toHaveLength(2);
    expect(rec).toHaveLength(2);
    for (const m of rec) { expect(m.severity).toBe('SEV_3'); expect(m.title.startsWith('[AlarmOps] 복구 2건: ')).toBe(true); }
    for (const m of open) expect(m.title.startsWith('[AlarmOps] 문제 2건: ')).toBe(true);
  });

  it('names recovered as a bundle do not send another recovery next run; state OK', async () => {
    stale(FOUR);
    await run();
    store.rows = healthy();
    store.advance(MIN);
    await run();
    expect(all()).toHaveLength(4);
    store.advance(MIN);
    await run();
    store.advance(40 * MIN);
    await run();
    expect(all()).toHaveLength(4);
    expect(states(FOUR)).toEqual(['OK', 'OK', 'OK', 'OK']);
  });

  it('only SLACK_DM and EMAIL, even when the contact has a phone', async () => {
    stale(FOUR);
    store.staffData = world({ contacts: [staff('oncall', { phone: '+821012345678', phoneVerifiedAt: new Date('2026-01-01') }), staff('admin1')] });
    await run();
    expect(all().map((m) => m.channel).sort()).toEqual(['EMAIL', 'SLACK_DM']);
    expect(all().every((m) => m.kind === 'SLACK' || m.kind === 'EMAIL')).toBe(true);
  });
});

describe('bundle: ordering', () => {
  it('buildBundleMessage: TICK_JOBS order, then holiday-data, digest-stale, then other names alphabetically', () => {
    const items = ['digest-stale', 'holiday-data', 'notify', 'group', 'zz-x', 'aa-x'].map((n) => item(n));
    const m = buildBundleMessage(items, target);
    expect(m.title.startsWith('[AlarmOps] 문제 6건: 틱 작업 group')).toBe(true);
    expect(lines(m).map((l) => l.split(':')[0])).toEqual(['- 틱 작업 group', '- 틱 작업 notify', '- 공휴일 데이터', '- 10시 요약 발송', '- 틱 작업 aa-x', '- 틱 작업 zz-x']);
    // Each line carries its own problem's reason, not another item's.
    const names = ['group', 'notify', 'holiday-data', 'digest-stale', 'aa-x', 'zz-x'];
    lines(m).forEach((l, i) => expect(l.endsWith(`: 사유-${names[i]}`)).toBe(true));
  });

  it('runWatcher: extra problems returned in reverse still come out sorted after the heartbeat problem', async () => {
    degraded();
    await run(async () => [{ name: 'zz-x', reason: 'r1' }, { name: 'mm-x', reason: 'r2' }, { name: 'aa-x', reason: 'r3' }]);
    expect(all()).toHaveLength(2);
    for (const m of all()) expect(lines(m).map((l) => l.split(':')[0])).toEqual(['- 틱 작업 notify', '- 틱 작업 aa-x', '- 틱 작업 mm-x', '- 틱 작업 zz-x']);
  });
});

describe('bundle: keys', () => {
  it('N>=2 key is monitor:{kind}:...:{channel}:{targetId}; deterministic; differs by name set or openedAt; incidentId monitor:{kind}, customerId null', () => {
    const a = [item('group'), item('notify')];
    const m1 = buildBundleMessage(a, target);
    const m2 = buildBundleMessage([item('group'), item('notify')], target);
    expect(m1.idempotencyKey).toMatch(/^monitor:open:.*:EMAIL:oncall$/);
    expect(m1.idempotencyKey).toBe(m2.idempotencyKey);
    expect(buildBundleMessage([item('group'), item('reconcile')], target).idempotencyKey).not.toBe(m1.idempotencyKey);
    expect(buildBundleMessage([item('group'), item('notify', { openedAt: new Date(T0.getTime() + MIN) })], target).idempotencyKey).not.toBe(m1.idempotencyKey);
    // The repeat number is part of the key: the senders skip a key they already sent, so a 60-min repeat must not reuse the 30-min one.
    const r1 = buildBundleMessage([item('group', { kind: 'repeat', repeat: 1 }), item('notify', { kind: 'repeat', repeat: 1 })], target);
    const r2 = buildBundleMessage([item('group', { kind: 'repeat', repeat: 2 }), item('notify', { kind: 'repeat', repeat: 2 })], target);
    expect(r2.idempotencyKey).not.toBe(r1.idempotencyKey);
    expect(m1.incidentId).toBe('monitor:open');
    expect(m1.customerId).toBeNull();
    const rec = buildBundleMessage([item('group', { kind: 'recover' }), item('notify', { kind: 'recover' })], target);
    expect(rec.idempotencyKey).toMatch(/^monitor:recover:.*:EMAIL:oncall$/);
    expect(rec.incidentId).toBe('monitor:recover');
  });

  it('buildBundleMessage refuses a lane other than SLACK_DM and EMAIL', () => {
    for (const channel of ['SMS', 'VOICE']) expect(() => buildBundleMessage([item('group'), item('notify')], { channel, to: 'x', targetId: 'c' } as never)).toThrow(/lane/);
    expect(() => buildMessage(claim('notify'), target, undefined)).not.toThrow();
  });
});

describe('bundle: repeat interval', () => {
  it('two heartbeat problems: nothing at 29 min, one repeat bundle per recipient at 30 (repeat 1 each)', async () => {
    stale(['group', 'notify']);
    await run();
    expect(all()).toHaveLength(2);
    store.advance(29 * MIN);
    stale(['group', 'notify']);
    await run();
    expect(all()).toHaveLength(2);
    logs.length = 0;
    store.advance(MIN);
    const since = mark();
    await run();
    const fresh = since();
    expect(fresh).toHaveLength(2);
    expect(fresh.map((m) => m.channel).sort()).toEqual(['EMAIL', 'SLACK_DM']);
    for (const m of fresh) { expect(m.title.startsWith('[AlarmOps] 계속 2건: ')).toBe(true); expect(m.purpose as string).toBe('RENOTIFY'); }
    expect(claimedLogs().map((l) => [l.kind, l.repeat])).toEqual([['repeat', 1], ['repeat', 1]]);
  });

  it('holiday-data and digest-stale repeat after 24 hours, not 30 minutes', async () => {
    store.now = new Date('2027-12-05T01:00:00Z');
    const extra: Extra = async () => [{ name: 'digest-stale', reason: 'r' }];
    await run(extra);
    expect(all()).toHaveLength(2);
    store.advance(30 * MIN);
    await run(extra);
    expect(all()).toHaveLength(2);
    store.advance(24 * 60 * MIN - 30 * MIN);
    const since = mark();
    await run(extra);
    expect(all()).toHaveLength(4);
    expect(since()).toHaveLength(2);
    expect(since().every((m) => m.title.startsWith('[AlarmOps] 계속 2건: '))).toBe(true);
  });
});

describe('bundle: delivery failures', () => {
  it('every target fails with a sure-not-sent code: all claims roll back, all_failed, the next run sends the open bundle', async () => {
    stale(FOUR);
    failWith('NOT_CONFIGURED');
    const e = await outcome();
    expect(e).toBeInstanceOf(DeliveryFailedError);
    expect(e!.label).toBe('all_failed');
    expect(states(FOUR)).toEqual(['OK', 'OK', 'OK', 'OK']);
    s.slack.send = FakeSenderSendOf(s.slack); s.email.send = FakeSenderSendOf(s.email);
    store.advance(MIN);
    await run();
    expect(all()).toHaveLength(2);
    expect(all()[0]!.title.startsWith('[AlarmOps] 문제 4건')).toBe(true);
  });

  it('a TIMEOUT among the failures: no claim rolled back, all_failed', async () => {
    stale(FOUR);
    s.slack.send = async () => ({ ok: false, error: 'x', retryable: false, code: 'NOT_CONFIGURED' });
    s.email.send = async () => ({ ok: false, error: 'x', retryable: true, code: 'TIMEOUT' });
    expect((await outcome())!.label).toBe('all_failed');
    expect(states(FOUR)).toEqual(['PROBLEM', 'PROBLEM', 'PROBLEM', 'PROBLEM']);
  });

  it('a sender that throws: no claim rolled back, all_failed', async () => {
    stale(FOUR);
    s.slack.send = async () => { throw new Error('boom'); };
    s.email.send = async () => { throw new Error('boom'); };
    expect((await outcome())!.label).toBe('all_failed');
    expect(states(FOUR)).toEqual(['PROBLEM', 'PROBLEM', 'PROBLEM', 'PROBLEM']);
  });

  it('one recipient reached: the claims stay and the run does not throw, even if the other target failed surely', async () => {
    stale(FOUR);
    s.slack.send = async () => ({ ok: false, error: 'x', retryable: false, code: 'NOT_CONFIGURED' });
    await expect(run()).resolves.toBeDefined();
    expect(s.email.sent).toHaveLength(1);
    expect(states(FOUR)).toEqual(['PROBLEM', 'PROBLEM', 'PROBLEM', 'PROBLEM']);
  });

  it('no recipient: all claims roll back, no sender call, no_recipient', async () => {
    stale(FOUR);
    store.staffData = world({ rotations: [], adminUserIds: new Set() });
    const e = await outcome();
    expect(e!.label).toBe('no_recipient');
    expect(all()).toHaveLength(0);
    expect(states(FOUR)).toEqual(['OK', 'OK', 'OK', 'OK']);
  });

  it('building the message for the second target throws (lane not allowed): no sender call, all claims rolled back, the run throws', async () => {
    stale(FOUR);
    hooks.targets = () => [{ channel: 'EMAIL', to: ADDRESS.oncall, targetId: 'oncall' }, { channel: 'SMS', to: '+821000000000', targetId: 'oncall' }];
    const e = await outcome();
    expect(e).toBeInstanceOf(Error);
    expect(all()).toHaveLength(0);
    expect(states(FOUR)).toEqual(['OK', 'OK', 'OK', 'OK']);
  });

  it('a rollback that fails does not stop the other rollbacks; the run throws rollback_failed', async () => {
    stale(['group', 'notify']);
    failWith('NOT_CONFIGURED');
    const orig = store.rollback.bind(store);
    let n = 0;
    store.rollback = async (c) => { if (n++ === 0) throw new Error('db hiccup'); return orig(c); };
    const e = await outcome();
    expect(e!.label).toBe('rollback_failed');
    expect(n).toBe(2);
    expect(states(['group', 'notify']).filter((x) => x === 'OK')).toHaveLength(1);
  });
});

describe('bundle: one name failing does not starve the others', () => {
  it('claimOpen of A throws: B and C go out as one bundle, the run throws that error, B and C stay PROBLEM', async () => {
    stale(['group', 'reconcile', 'escalation']);
    const orig = store.claimOpen.bind(store);
    store.claimOpen = async (n) => { if (n === 'group') { await orig(n); throw new Error('claim db error'); } return orig(n); };
    const e = await outcome();
    expect(e!.message).toBe('claim db error');
    expect(all()).toHaveLength(2);
    for (const m of all()) expect(lines(m).map((l) => l.split(':')[0])).toEqual(['- 틱 작업 reconcile', '- 틱 작업 escalation']);
    expect(states(['reconcile', 'escalation'])).toEqual(['PROBLEM', 'PROBLEM']);
  });

  it('claimRepeat of A throws: B and C (new) go out as one bundle, the run throws that error, claims kept', async () => {
    stale(['group']);
    await run();
    expect(all()).toHaveLength(2);
    store.advance(30 * MIN);
    stale(['group', 'reconcile', 'escalation']);
    store.claimRepeat = async () => { throw new Error('repeat db error'); };
    const e = await outcome();
    expect(e!.message).toBe('repeat db error');
    expect(all()).toHaveLength(4);
    expect(states(['reconcile', 'escalation'])).toEqual(['PROBLEM', 'PROBLEM']);
  });

  it('extraProblems throws: the two heartbeat problems still go out as one bundle, claims kept, the run throws that error', async () => {
    stale(['group', 'notify']);
    const e = await outcome(async () => { throw new Error('digest check failed'); });
    expect(e!.message).toBe('digest check failed');
    expect(all()).toHaveLength(2);
    for (const m of all()) expect(m.title.startsWith('[AlarmOps] 문제 2건: ')).toBe(true);
    expect(states(['group', 'notify'])).toEqual(['PROBLEM', 'PROBLEM']);
  });
});

describe('bundle: overlap and logs', () => {
  it('two overlapping runs at the same time send the open bundle once per recipient', async () => {
    stale(FOUR);
    await Promise.all([run(), run()]);
    expect(all()).toHaveLength(2);
  });

  it('monitor.claimed once per problem; monitor.bundle_sent once per bundle and monitor.send_failed per failed target, with kind and count', async () => {
    stale(FOUR);
    s.slack.send = async () => ({ ok: false, error: 'x', retryable: false, code: 'NOT_CONFIGURED' });
    await run();
    const claimed = claimedLogs();
    expect(claimed).toHaveLength(4);
    expect(claimed.map((l) => l.name)).toEqual(FOUR);
    for (const l of claimed) expect(l).toMatchObject({ kind: 'open', repeat: 0 });
    const sent = logs.filter((l) => l.msg === 'monitor.bundle_sent');
    const failed = logs.filter((l) => l.msg === 'monitor.send_failed');
    expect(sent).toHaveLength(1);
    expect(failed).toHaveLength(1);
    for (const l of [...sent, ...failed]) { expect(l.kind).toBe('open'); expect(Object.values(l)).toContain(4); }
  });

  it('no log line or error message carries an address, Slack id, token or vendor text, even when the provider echoes them', async () => {
    stale(FOUR);
    const echo = `invalid_auth token ${['xoxb', '1234567890', 'SECRETSECRET'].join('-')} for ${ADDRESS.oncall} / ${SLACK_ID.oncall} customer Acme Corp`;
    s.slack.failNext(1, { error: echo }); s.email.failNext(1, { error: echo });
    const errs: string[] = [];
    const e1 = await outcome(); if (e1) errs.push(e1.message);
    store.advance(MIN);
    const e2 = await outcome(); if (e2) errs.push(e2.message);
    const text = JSON.stringify([logs, errs]);
    for (const bad of ['xoxb', 'SECRETSECRET', ADDRESS.oncall, 'msp.example', SLACK_ID.oncall, 'Acme', 'invalid_auth']) expect(text).not.toContain(bad);
    expect(logs.length).toBeGreaterThan(0);
  });
});

import { FakeSender } from '@alarmops/core';
function FakeSenderSendOf(f: FakeSender) { return FakeSender.prototype.send.bind(f); }
