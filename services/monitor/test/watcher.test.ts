import type { OutboundMessage } from '@alarmops/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { runWatcher } from '../src/watcher.js';
import { ADDRESS, FakeStore, MIN, SLACK_ID, T0, hb, healthy, senders, staff, world } from './helpers.js';

let store: FakeStore;
let s: ReturnType<typeof senders>;
const logs: unknown[] = [];
const run = () => runWatcher({ store, senders: s.bundle, log: (level, msg, data) => { logs.push({ level, msg, ...data }); } });
const all = (): OutboundMessage[] => [...s.slack.sent, ...s.email.sent];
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
    expect(all()).toHaveLength(6);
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

describe('watcher: send failure', () => {
  it('rolls the open claim back when nothing was delivered, and the next run tries again', async () => {
    degraded();
    s.slack.failNext(1); s.email.failNext(1);
    const out = await run();
    expect(out).toMatchObject({ opened: 1, rolledBack: 1, sent: 0, failed: 2 });
    expect(store.state('notify')).toMatchObject({ state: 'OK', openedAt: null, lastSentAt: null });
    store.advance(1 * MIN);
    await run();
    expect(all()).toHaveLength(2);
    expect(store.state('notify')!.state).toBe('PROBLEM');
  });

  it('rolls a repeat claim back to the previous lastSentAt (WHERE lastSentAt = :claimed)', async () => {
    degraded();
    await run();
    const prev = store.state('notify')!.lastSentAt!.getTime();
    store.advance(30 * MIN);
    s.slack.failNext(1); s.email.failNext(1);
    await run();
    expect(store.state('notify')!.lastSentAt!.getTime()).toBe(prev);
    store.advance(1 * MIN);
    await run();
    expect(all()).toHaveLength(4);
  });

  it('rolls a recovery back to PROBLEM so the next run sends it again', async () => {
    degraded();
    await run();
    store.rows = healthy();
    s.slack.failNext(1); s.email.failNext(1);
    await run();
    expect(store.state('notify')!.state).toBe('PROBLEM');
    await run();
    expect(store.state('notify')!.state).toBe('OK');
    expect(all().filter((m) => m.idempotencyKey.includes(':recovered:'))).toHaveLength(2);
  });

  it('keeps the claim when at least one recipient was reached (no duplicate to the one who got it)', async () => {
    degraded();
    s.slack.failNext(1);
    const out = await run();
    expect(out).toMatchObject({ sent: 1, failed: 1, rolledBack: 0 });
    expect(store.state('notify')!.state).toBe('PROBLEM');
    await run();
    expect(all()).toHaveLength(1);
  });

  it('a rollback that lost the race (someone else moved the state) does nothing', async () => {
    degraded();
    s.slack.failNext(1); s.email.failNext(1);
    const orig = store.rollback.bind(store);
    store.rollback = async (c) => { store.advance(1 * MIN); const st = store.state('notify')!; st.lastSentAt = new Date(store.now); return orig(c); };
    const out = await run();
    expect(out.rolledBack).toBe(0);
    expect(store.state('notify')!.state).toBe('PROBLEM');
  });

  it('a sender that throws counts as a failed send and the claim is rolled back', async () => {
    degraded();
    s.slack.send = async () => { throw new Error('boom'); };
    s.email.send = async () => { throw new Error('boom'); };
    const out = await run(); // adapters must not throw, but a bug in one must not strand the claim
    expect(out.rolledBack).toBe(1);
    expect(store.state('notify')).toMatchObject({ state: 'OK', openedAt: null });
  });

  it('gives up on a sender that never answers (sendWithTimeout) and rolls back', async () => {
    degraded();
    s.slack.send = () => new Promise(() => undefined);
    s.email.send = () => new Promise(() => undefined);
    const out = await runWatcher({ store, senders: s.bundle, log: () => undefined, sendTimeoutMs: 20 });
    expect(out).toMatchObject({ rolledBack: 1, failed: 2 });
  });
});

describe('watcher: failures that must be loud', () => {
  it('a DB failure makes the run throw (so the CloudWatch alarm on Lambda errors fires)', async () => {
    degraded();
    store.failDb = new Error('connection refused');
    await expect(run()).rejects.toThrow();
    expect(all()).toHaveLength(0);
  });

  it('a DB failure after the claim still surfaces; the claim is not silently dropped', async () => {
    degraded();
    const orig = store.staffWorld.bind(store);
    store.staffWorld = async () => { await orig(); throw new Error('db gone'); };
    await expect(run()).rejects.toThrow();
    expect(store.state('notify')).toMatchObject({ state: 'OK' }); // rolled back so the next minute retries
  });

  it('without any deliverable recipient (no on-call, no ADMIN) the claim is rolled back and logged', async () => {
    degraded();
    store.staffData = world({ rotations: [], adminUserIds: new Set() });
    const out = await run();
    expect(out).toMatchObject({ sent: 0, rolledBack: 1 });
    expect(logs.some((l) => (l as { msg: string }).msg === 'monitor.no_recipients')).toBe(true);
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
    await run();
    store.advance(1 * MIN);
    await run();
    const text = JSON.stringify(logs);
    for (const bad of ['xoxb', 'SECRETSECRET', ADDRESS.oncall, 'msp.example', SLACK_ID.oncall, 'Acme', 'invalid_auth']) expect(text).not.toContain(bad);
    expect(logs.length).toBeGreaterThan(0);
  });
});
