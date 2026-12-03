import { describe, expect, it } from 'vitest';
import { DIGEST_STATE_NAME, judgeDigest, runDigest } from '../src/digest.js';
import { HOLIDAY_REPEAT_MINUTES, REPEAT_MINUTES, runWatcher } from '../src/watcher.js';
import { DAY, FakeDigestStore, KST, staffFixture } from './digestHelpers.js';
import { senders } from './helpers.js';

const at = (store: FakeDigestStore, day: string, hhmm: string): FakeDigestStore => { store.now = KST(day, hhmm); return store; };

describe('judgeDigest (digest-stale, security recommendation 1)', () => {
  it('the state name is a fixed lower-case label', () => { expect(DIGEST_STATE_NAME).toBe('digest-stale'); });

  it('no problem before 10:30 KST, even with nothing sent yet', async () => {
    expect(await judgeDigest(at(new FakeDigestStore(), DAY, '10:29'))).toBeNull();
  });
  it('no problem on weekends and holidays', async () => {
    expect(await judgeDigest(at(new FakeDigestStore(), '2026-12-05', '12:00'))).toBeNull();
    expect(await judgeDigest(at(new FakeDigestStore(), '2026-12-25', '12:00'))).toBeNull();
  });
  it('after 10:30 with targets but no DigestDelivery row at all: PROBLEM', async () => {
    const p = await judgeDigest(at(new FakeDigestStore(), DAY, '10:30'));
    expect(p).toMatchObject({ name: 'digest-stale' });
    expect(p!.reason).not.toMatch(/@|C0MSP|Acme/);
  });
  it('only an e-mail recipient (no Slack channel) still counts as "a place to send to"', async () => {
    const store = at(new FakeDigestStore(), DAY, '10:30');
    store.channels = [];
    expect(await judgeDigest(store)).not.toBeNull();
  });
  it('no_targets day (no channel, no recipient) is not a problem', async () => {
    const store = at(new FakeDigestStore(), DAY, '11:00');
    store.channels = [];
    store.staff = { contacts: [], users: [] };
    expect(await judgeDigest(store)).toBeNull();
  });
  it('all rows SENT: no problem', async () => {
    const store = at(new FakeDigestStore(), DAY, '10:00');
    await runDigest({ store, senders: senders().bundle });
    store.now = KST(DAY, '12:00');
    expect(await judgeDigest(store)).toBeNull();
  });
  it('any FAILED row: PROBLEM', async () => {
    const store = at(new FakeDigestStore(), DAY, '10:00');
    const s = senders();
    s.slack.failNext(1);
    await runDigest({ store, senders: s.bundle }).catch(() => undefined);
    store.now = KST(DAY, '10:31');
    expect(await judgeDigest(store)).toMatchObject({ name: 'digest-stale' });
  });
  it('a CLAIMED row left behind is a problem once it is 15 minutes past the 10:30 line, not before', async () => {
    const store = at(new FakeDigestStore(), DAY, '10:44');
    await store.claimDigest(DAY, 'SLACK', 'chan-1');
    await store.claimDigest(DAY, 'EMAIL', 's-admin');
    await store.finishDigest(DAY, 'EMAIL', 's-admin', { status: 'SENT', slackTs: null, providerMessageId: 'm' });
    expect(await judgeDigest(store)).toBeNull();
    store.now = KST(DAY, '10:45');
    expect(await judgeDigest(store)).toMatchObject({ name: 'digest-stale' });
  });
  it("yesterday's rows do not count for today", async () => {
    const store = at(new FakeDigestStore(), '2026-12-04', '11:00');
    await store.claimDigest(DAY, 'SLACK', 'chan-1');
    await store.finishDigest(DAY, 'SLACK', 'chan-1', { status: 'FAILED', slackTs: null, providerMessageId: null });
    expect(await judgeDigest(store)).toMatchObject({ name: 'digest-stale' }); // today has no rows at all
    const sent = at(new FakeDigestStore(), '2026-12-04', '11:00');
    await runDigest({ store: Object.assign(sent, { now: KST('2026-12-04', '10:00') }), senders: senders().bundle });
    sent.now = KST('2026-12-04', '11:00');
    expect(await judgeDigest(sent)).toBeNull();
  });
});

describe('the watcher reports digest-stale through its normal path', () => {
  it('opens once, repeats only every 24 hours, recovers when the next business day is fine; staff recipients are told by e-mail/Slack DM', async () => {
    const store = at(new FakeDigestStore(), DAY, '10:30');
    store.staffData = { ...store.staffData, contacts: staffFixture().contacts.filter((c) => c.id === 's-admin' || c.id === 's-oper').map((c) => ({ ...c, kind: 'INTERNAL' as const })), adminUserIds: new Set(['user-s-admin']) };
    store.staffData.rotations = [];
    const s = senders();
    const run = () => runWatcher({ store, senders: s.bundle, extraProblems: (now) => judgeDigest(store, now).then((p) => (p ? [p] : [])) });
    expect(await run()).toMatchObject({ opened: 1 });
    const first = s.slack.sent.length + s.email.sent.length;
    expect(first).toBeGreaterThan(0);
    expect(s.email.sent[0]!.title).toContain('요약');
    store.advance(REPEAT_MINUTES * 60_000);
    expect(await run()).toMatchObject({ opened: 0, repeated: 0 }); // not at 30 minutes
    store.advance((HOLIDAY_REPEAT_MINUTES - REPEAT_MINUTES) * 60_000);
    // next day 10:30 + 24h = day after: still a business day with no rows -> repeat counts as the 24h interval
    store.now = KST('2026-12-04', '10:30');
    expect(await run()).toMatchObject({ repeated: 1 });
    // a sent digest on the next business day lets the problem recover
    store.now = KST('2026-12-07', '10:00');
    await runDigest({ store, senders: s.bundle });
    store.now = KST('2026-12-07', '10:31');
    expect(await run()).toMatchObject({ recovered: 1 });
  });
});
