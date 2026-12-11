import { FakeSender, type OutboundMessage } from '@alarmops/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { DeliveryFailedError, buildMessage, runWatcher } from '../src/watcher.js';
import { ADDRESS, FakeStore, MIN, SLACK_ID, T0, hb, healthy, senders, staff, world } from './helpers.js';

let store: FakeStore;
let s: ReturnType<typeof senders>;
const logs: unknown[] = [];
const run = () => runWatcher({ store, senders: s.bundle, log: (level, msg, data) => { logs.push({ level, msg, ...data }); } });
const all = (): OutboundMessage[] => [...s.slack.sent, ...s.email.sent];
/** The FakeSender's own send (after a test replaced it). */
const FakeSenderSend = (f: FakeSender) => FakeSender.prototype.send.bind(f);
const degraded = () => { store.rows = healthy().map((r) => (r.name === 'notify' ? hb('notify', { lastStatus: 'DEGRADED' }) : r)); };

beforeEach(() => { store = new FakeStore(); s = senders(); logs.length = 0; });

describe('watcher: open, repeat, recover (API-CONTRACT 5.2)', () => {
  it('healthy ticks send nothing and write no state', async () => {
    const out = await run();
    expect(all()).toHaveLength(0);
    expect(out).toMatchObject({ opened: 0, repeated: 0, recovered: 0 });
    expect([...store.states.values()].filter((x) => x.state === 'PROBLEM')).toHaveLength(0);
  });

  it('alerts at once on DEGRADED: Slack DM + e-mail to the on-call person, keys per the contract', async () => {
    degraded();
    const out = await run();
    expect(out).toMatchObject({ opened: 1, sent: 2 });
    const openedAt = store.state('notify')!.openedAt!.toISOString();
    expect(s.slack.sent.map((m) => [m.channel, m.to, m.idempotencyKey])).toEqual([['SLACK_DM', SLACK_ID.oncall, `monitor:notify:${openedAt}:0:SLACK_DM:oncall`]]);
    expect(s.email.sent.map((m) => [m.channel, m.to, m.idempotencyKey])).toEqual([['EMAIL', ADDRESS.oncall, `monitor:notify:${openedAt}:0:EMAIL:oncall`]]);
    for (const m of all()) { expect(m.customerId).toBeNull(); expect(m.text).toContain('notify'); }
    expect(store.state('notify')).toMatchObject({ state: 'PROBLEM' });
  });

  it('stale (> 3 min), a missing job row and consecutive ERROR also alert; each name has its own state', async () => {
    store.rows = healthy().filter((r) => r.name !== 'group').map((r) => (r.name === 'escalation' ? hb('escalation', { finishedAgeMs: 181_000 }) : r.name === 'reconcile' ? hb('reconcile', { lastStatus: 'ERROR', consecutiveFailures: 3 }) : r));
    const out = await run();
    expect(out.opened).toBe(3);
    expect([...store.states].filter(([, v]) => v.state === 'PROBLEM').map(([k]) => k).sort()).toEqual(['escalation', 'group', 'reconcile']);
    // #318 (D-44 보충): the three opened names go out as one bundle per recipient channel (Slack DM + e-mail), not 3 × 2.
    expect(all()).toHaveLength(2);
    for (const m of all()) for (const n of ['escalation', 'group', 'reconcile']) expect(m.text).toContain(n);
  });

  it('does not repeat before 30 minutes (29 min: nothing), repeats at 30 with repeat=1, then at 60 with repeat=2', async () => {
    degraded();
    await run();
    const openedAt = store.state('notify')!.openedAt!.toISOString();
    store.advance(29 * MIN);
    await run();
    expect(all()).toHaveLength(2);
    store.advance(1 * MIN);
    const out = await run();
    expect(out).toMatchObject({ repeated: 1, opened: 0 });
    expect(all().map((m) => m.idempotencyKey).filter((k) => k.includes(`${openedAt}:1:`)).sort())
      .toEqual([`monitor:notify:${openedAt}:1:EMAIL:oncall`, `monitor:notify:${openedAt}:1:SLACK_DM:oncall`]);
    expect(all()).toHaveLength(4);
    await run(); // same minute again: the claim is gone
    expect(all()).toHaveLength(4);
    store.advance(30 * MIN);
    await run();
    expect(all().filter((m) => m.idempotencyKey.includes(`${openedAt}:2:`))).toHaveLength(2);
  });

  it('sends the recovery once (key ...:recovered:...) and closes; the next problem is a new episode', async () => {
    degraded();
    await run();
    const first = store.state('notify')!.openedAt!.toISOString();
    store.rows = healthy();
    store.advance(2 * MIN);
    const out = await run();
    expect(out).toMatchObject({ recovered: 1, sent: 2 });
    expect(all().filter((m) => m.idempotencyKey.includes(':recovered:')).map((m) => m.idempotencyKey).sort())
      .toEqual([`monitor:notify:${first}:recovered:EMAIL:oncall`, `monitor:notify:${first}:recovered:SLACK_DM:oncall`]);
    expect(store.state('notify')!.state).toBe('OK');
    await run();
    store.advance(40 * MIN);
    await run();
    expect(all()).toHaveLength(4); // nothing more while healthy
    degraded();
    await run();
    expect(all()).toHaveLength(6);
    expect(store.state('notify')!.openedAt!.toISOString()).not.toBe(first);
  });

  it('two overlapping invocations send one alert (open), and one repeat', async () => {
    degraded();
    await Promise.all([run(), run(), run()]);
    expect(all()).toHaveLength(2);
    store.advance(30 * MIN);
    await Promise.all([run(), run()]);
    expect(all()).toHaveLength(4);
    store.rows = healthy();
    await Promise.all([run(), run()]);
    expect(all()).toHaveLength(6); // one recovery pair
  });
});

const failWith = (code: 'RATE_LIMITED' | 'NOT_CONFIGURED' | 'INVALID_DESTINATION' | 'PROVIDER_REJECTED' | 'TIMEOUT' | 'PROVIDER_ERROR' | undefined, retryable = false) => {
  const f = async () => ({ ok: false as const, error: 'x', retryable, ...(code ? { code } : {}) });
  s.slack.send = f; s.email.send = f;
};
const restore = () => { s.slack.send = FakeSenderSend(s.slack); s.email.send = FakeSenderSend(s.email); };
const outcome = async () => (await run().then(() => null, (e: unknown) => e)) as (Error & { label?: string }) | null;

describe('watcher: send failure (nobody may miss it: the run throws a fixed label, so the Lambda Errors alarm fires)', () => {
  it('a delivery that was surely not made (NOT_CONFIGURED) rolls the open claim back, throws all_failed, and the next run tries again', async () => {
    degraded();
    failWith('NOT_CONFIGURED');
    const e = await outcome();
    expect(e).toBeInstanceOf(DeliveryFailedError);
    expect(e!.label).toBe('all_failed');
    expect(store.state('notify')).toMatchObject({ state: 'OK', openedAt: null, lastSentAt: null });
    restore();
    store.advance(1 * MIN);
    await run();
    expect(all()).toHaveLength(2);
    expect(store.state('notify')!.state).toBe('PROBLEM');
  });

  for (const code of ['INVALID_DESTINATION', 'PROVIDER_REJECTED', 'RATE_LIMITED'] as const) {
    it(`${code} is also a sure non-delivery (RATE_LIMITED = HTTP 429, refused before delivery): rolled back`, async () => {
      degraded();
      failWith(code);
      expect((await outcome())!.label).toBe('all_failed');
      expect(store.state('notify')!.state).toBe('OK');
    });
  }

  for (const [name, code, retryable] of [['TIMEOUT', 'TIMEOUT', true], ['an unclassified retryable failure', undefined, true], ['PROVIDER_ERROR', 'PROVIDER_ERROR', true], ['an unclassified permanent failure', undefined, false]] as const) {
    it(`${name} may have been delivered: the claim stays (no duplicate storm), the run still throws all_failed`, async () => {
      degraded();
      failWith(code, retryable);
      expect((await outcome())!.label).toBe('all_failed');
      expect(store.state('notify')!.state).toBe('PROBLEM');
      store.advance(1 * MIN);
      restore();
      await run();
      expect(all()).toHaveLength(0); // the next repeat is due only after 30 minutes
      store.advance(30 * MIN);
      await run();
      expect(all()).toHaveLength(2);
    });
  }

  it('one sure and one ambiguous failure: not rolled back (it is not certain nobody was told)', async () => {
    degraded();
    s.slack.send = async () => ({ ok: false, error: 'x', retryable: false, code: 'NOT_CONFIGURED' });
    s.email.send = async () => ({ ok: false, error: 'x', retryable: true, code: 'TIMEOUT' });
    await outcome();
    expect(store.state('notify')!.state).toBe('PROBLEM');
  });

  it('rolls a repeat claim back to the previous lastSentAt (WHERE lastSentAt = :claimed)', async () => {
    degraded();
    await run();
    const prev = store.state('notify')!.lastSentAt!.getTime();
    store.advance(30 * MIN);
    failWith('NOT_CONFIGURED');
    expect((await outcome())!.label).toBe('all_failed');
    expect(store.state('notify')!.lastSentAt!.getTime()).toBe(prev);
    restore();
    store.advance(1 * MIN);
    await run();
    expect(all()).toHaveLength(4);
  });

  it('rolls a recovery back to PROBLEM so the next run sends it again', async () => {
    degraded();
    await run();
    store.rows = healthy();
    failWith('NOT_CONFIGURED');
    expect((await outcome())!.label).toBe('all_failed');
    expect(store.state('notify')!.state).toBe('PROBLEM');
    restore();
    await run();
    expect(store.state('notify')!.state).toBe('OK');
    expect(all().filter((m) => m.idempotencyKey.includes(':recovered:'))).toHaveLength(2);
  });

  it('keeps the claim and does not throw when at least one recipient was reached', async () => {
    degraded();
    s.slack.failNext(1);
    const out = await run();
    expect(out).toMatchObject({ sent: 1, failed: 1, rolledBack: 0 });
    expect(store.state('notify')!.state).toBe('PROBLEM');
    await run();
    expect(all()).toHaveLength(1);
  });

  it('a rollback that lost the race (someone moved the state) changes nothing, but the failed delivery still throws', async () => {
    degraded();
    failWith('NOT_CONFIGURED');
    const orig = store.rollback.bind(store);
    store.rollback = async (c) => { store.advance(1 * MIN); const st = store.state('notify')!; st.lastSentAt = new Date(store.now); return orig(c); };
    expect((await outcome())!.label).toBe('all_failed');
    expect(store.state('notify')!.state).toBe('PROBLEM');
  });

  it('a sender that throws is an ambiguous failure: claim kept, all_failed', async () => {
    degraded();
    s.slack.send = async () => { throw new Error('boom'); };
    s.email.send = async () => { throw new Error('boom'); };
    expect((await outcome())!.label).toBe('all_failed');
    expect(store.state('notify')!.state).toBe('PROBLEM');
  });

  it('gives up on a sender that never answers (sendWithTimeout, code TIMEOUT): claim kept, all_failed', async () => {
    degraded();
    s.slack.send = () => new Promise(() => undefined);
    s.email.send = () => new Promise(() => undefined);
    const e = await runWatcher({ store, senders: s.bundle, log: () => undefined, sendTimeoutMs: 20 }).then(() => null, (x: unknown) => x as { label?: string });
    expect(e!.label).toBe('all_failed');
    expect(store.state('notify')!.state).toBe('PROBLEM');
  });

  it('a rollback that itself fails throws rollback_failed (no detail in the message)', async () => {
    degraded();
    failWith('NOT_CONFIGURED');
    store.rollback = async () => { throw new Error('db hiccup at 10.0.0.5'); };
    const e = await outcome();
    expect(e!.label).toBe('rollback_failed');
    expect(e!.message).not.toContain('10.0.0.5');
  });

  it('the other names are still handled when one fails (every name is attempted, then the run throws)', async () => {
    store.rows = healthy().map((r) => (r.name === 'notify' || r.name === 'group' ? hb(r.name, { finishedAgeMs: 999_999 }) : r));
    failWith('NOT_CONFIGURED');
    expect((await outcome())!.label).toBe('all_failed');
    expect(store.calls.filter((c) => c === 'claimOpen')).toHaveLength(2);
    expect(store.calls.filter((c) => c === 'rollback')).toHaveLength(2);
  });
});

describe('watcher: failures that must be loud', () => {
  it('a DB failure makes the run throw (so the CloudWatch alarm on Lambda errors fires)', async () => {
    degraded();
    store.failDb = new Error('connection refused');
    await expect(run()).rejects.toThrow();
    expect(all()).toHaveLength(0);
  });

  it('a DB failure after the claim still surfaces; the claim is rolled back so the next minute retries', async () => {
    degraded();
    const orig = store.staffWorld.bind(store);
    store.staffWorld = async () => { await orig(); throw new Error('db gone'); };
    await expect(run()).rejects.toThrow();
    expect(store.state('notify')).toMatchObject({ state: 'OK' });
  });

  it('without any deliverable recipient (no on-call, no ADMIN) the claim is rolled back, logged, and the run throws no_recipient', async () => {
    degraded();
    store.staffData = world({ rotations: [], adminUserIds: new Set() });
    const e = await outcome();
    expect(e).toBeInstanceOf(DeliveryFailedError);
    expect(e!.label).toBe('no_recipient');
    expect(store.state('notify')!.state).toBe('OK');
    expect(logs.some((l) => (l as { msg: string }).msg === 'monitor.no_recipients')).toBe(true);
  });

  it('the error carries a fixed label only: no job name, address or customer', async () => {
    degraded();
    store.staffData = world({ rotations: [], adminUserIds: new Set() });
    expect((await outcome())!.message).toBe('delivery failed: no_recipient');
  });
});

describe('watcher: message contract (purpose, severity, lanes)', () => {
  it('open: INITIAL / SEV_1; repeat: RENOTIFY / SEV_1; recovery: RESOLVED / SEV_3 (the Slack adapter threads RENOTIFY and RESOLVED)', async () => {
    degraded();
    await run();
    const latest = () => [s.slack.sent.at(-1)!, s.email.sent.at(-1)!].map((m) => [m.purpose as string, m.severity]);
    expect(latest()).toEqual([['INITIAL', 'SEV_1'], ['INITIAL', 'SEV_1']]);
    store.advance(30 * MIN);
    await run();
    expect(s.slack.sent).toHaveLength(2);
    expect(latest()).toEqual([['RENOTIFY', 'SEV_1'], ['RENOTIFY', 'SEV_1']]);
    store.rows = healthy();
    await run();
    expect(s.slack.sent).toHaveLength(3);
    expect(latest()).toEqual([['RESOLVED', 'SEV_3'], ['RESOLVED', 'SEV_3']]);
  });

  it('the holiday-data warning is SEV_3', async () => {
    store.now = new Date('2027-12-05T01:00:00Z');
    await run();
    expect(all().map((m) => m.severity)).toEqual(['SEV_3', 'SEV_3']);
  });

  it('buildMessage throws for an SMS, voice or Slack-channel target (runtime guard, D-44)', () => {
    const claim = { kind: 'open' as const, name: 'notify', openedAt: T0, repeat: 0, sentAt: T0, prev: { state: 'OK' as const, openedAt: null, lastSentAt: null } };
    for (const channel of ['SMS', 'VOICE', 'SLACK_BOT']) expect(() => buildMessage(claim, { channel, to: 'x', targetId: 'c' } as never, undefined)).toThrow(/lane/);
    expect(() => buildMessage(claim, { channel: 'EMAIL', to: 'a@b.example', targetId: 'c' }, undefined)).not.toThrow();
  });
});

describe('watcher: recipients', () => {
  it('on-call gap: every ADMIN gets it, nobody else', async () => {
    degraded();
    store.staffData = world({ rotations: [{ ...world().rotations[0]!, members: [] }] });
    await run();
    expect(s.slack.sent.map((m) => m.to).sort()).toEqual([SLACK_ID.admin1, SLACK_ID.admin2]);
    expect(s.email.sent.map((m) => m.to).sort()).toEqual([ADDRESS.admin1, ADDRESS.admin2]);
  });

  it('never sends SMS or voice, whatever the contact has', async () => {
    degraded();
    store.staffData = world({ contacts: [staff('oncall', { phone: '+821012345678', phoneVerifiedAt: new Date('2026-01-01') }), staff('admin1')] });
    await run();
    expect(all().map((m) => m.channel).sort()).toEqual(['EMAIL', 'SLACK_DM']);
    expect(all().every((m) => m.kind === 'SLACK' || m.kind === 'EMAIL')).toBe(true);
  });

  it('only the holding contact is told when on call (override, leave replacement)', async () => {
    degraded();
    store.staffData = world({ leaves: [{ contactId: 'oncall', replacementId: 'other', startDate: '2026-12-03', endDate: '2026-12-03' }] });
    await run();
    expect(s.email.sent.map((m) => m.to)).toEqual([ADDRESS.other]);
  });
});

describe('watcher: holiday data (separate state row)', () => {
  it('stays quiet while the data reaches further than 30 days', async () => {
    await run();
    expect(store.state('holiday-data')).toBeUndefined();
    expect(all()).toHaveLength(0);
  });

  it('warns once the data ends within 30 days, under its own name, and repeats only once a day', async () => {
    store.now = new Date('2027-12-05T01:00:00Z');
    store.rows = healthy();
    await run();
    expect(store.state('holiday-data')).toMatchObject({ state: 'PROBLEM' });
    expect(all()).toHaveLength(2);
    expect(all()[0]!.idempotencyKey).toMatch(/^monitor:holiday-data:/);
    store.advance(30 * MIN);
    await run();
    expect(all()).toHaveLength(2);
    store.advance(24 * 60 * MIN);
    await run();
    expect(all()).toHaveLength(4);
  });

  it('does not touch the heartbeat states (a heartbeat recovery does not close holiday-data)', async () => {
    store.now = new Date('2027-12-05T01:00:00Z');
    store.rows = healthy().map((r) => (r.name === 'notify' ? hb('notify', { lastStatus: 'DEGRADED' }) : r));
    await run();
    store.rows = healthy();
    await run();
    expect(store.state('notify')!.state).toBe('OK');
    expect(store.state('holiday-data')!.state).toBe('PROBLEM');
  });
});

describe('watcher: logs', () => {
  it('carry no token, address, Slack id or provider text, even when the provider echoes them', async () => {
    degraded();
    const echo = `invalid_auth token ${['xoxb', '1234567890', 'SECRETSECRET'].join('-')} for ${ADDRESS.oncall} / ${SLACK_ID.oncall} customer Acme Corp`;
    s.slack.failNext(1, { error: echo }); s.email.failNext(1, { error: echo });
    await outcome();
    store.advance(1 * MIN);
    await outcome();
    const text = JSON.stringify(logs);
    for (const bad of ['xoxb', 'SECRETSECRET', ADDRESS.oncall, 'msp.example', SLACK_ID.oncall, 'Acme', 'invalid_auth']) expect(text).not.toContain(bad);
    expect(logs.length).toBeGreaterThan(0);
  });
});
