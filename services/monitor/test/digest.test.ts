import { FakeSender } from '@alarmops/core';
import { describe, expect, it } from 'vitest';
import { DIGEST_EMAIL_LIMIT, DigestFailedError, digestText, pickEmailRecipients, runDigest } from '../src/digest.js';
import { DAY, FakeDigestStore, KST, RECIPIENTS, emptyData, someData, staffFixture } from './digestHelpers.js';
import { senders } from './helpers.js';

function setup(nowAt: Date) {
  const store = new FakeDigestStore();
  store.now = nowAt;
  const s = senders();
  const lines: string[] = [];
  const run = () => runDigest({ store, senders: s.bundle, log: (l, m, d) => lines.push(`${l} ${m} ${JSON.stringify(d ?? {})}`) });
  return { store, s, run, lines };
}

describe('when the digest is due (D-46)', () => {
  it('sends nothing before 10:00 KST on a business day, and claims nothing', async () => {
    const { store, s, run } = setup(KST(DAY, '09:59'));
    expect(await run()).toMatchObject({ sent: 0, skipped: 'before_digest_time' });
    expect(s.slack.attempts).toHaveLength(0);
    expect(s.email.attempts).toHaveLength(0);
    expect(store.deliveries.size).toBe(0);
  });

  it('sends nothing on a weekend or a public holiday', async () => {
    for (const day of ['2026-12-05', '2026-12-06', '2026-12-25']) {
      const { store, s, run } = setup(KST(day, '11:00'));
      expect(await run()).toMatchObject({ sent: 0, skipped: 'not_business_day' });
      expect(s.slack.attempts).toHaveLength(0);
      expect(store.deliveries.size).toBe(0);
    }
  });

  it('at 10:00 sends once: one Slack message to the MSP channel and one e-mail per all-customer staff', async () => {
    const { store, s, run } = setup(KST(DAY, '10:00'));
    expect(await run()).toMatchObject({ businessDay: DAY, sent: 3, failed: 0 });
    expect(s.slack.sent).toHaveLength(1);
    expect(s.slack.sent[0]).toMatchObject({ to: 'C0MSPDIGEST', channel: 'SLACK_BOT', customerId: null, idempotencyKey: `digest:${DAY}:SLACK:chan-1` });
    expect(s.email.sent.map((m) => m.to).sort()).toEqual(RECIPIENTS.map((id) => `${id}@msp.example`).sort());
    expect(s.email.sent.map((m) => m.idempotencyKey).sort()).toEqual(RECIPIENTS.map((id) => `digest:${DAY}:EMAIL:${id}`).sort());
    expect(Object.values(store.statuses()).every((x) => x === 'SENT')).toBe(true);
    expect(store.deliveries.get(store.key(DAY, 'SLACK', 'chan-1'))?.slackTs).toMatch(/^slack-/);
    expect(store.deliveries.get(store.key(DAY, 'EMAIL', 's-admin'))?.providerMessageId).toMatch(/^ses-/);
    // the same minute again and later the same day: nothing more
    await run();
    store.advance(3 * 3_600_000);
    expect(await run()).toMatchObject({ sent: 0 });
    expect(s.slack.attempts).toHaveLength(1);
    expect(s.email.attempts).toHaveLength(2);
  });

  it('two overlapping runs send once (the claim is first-writer-wins)', async () => {
    const { s, run } = setup(KST(DAY, '10:00'));
    const [a, b] = await Promise.all([run(), run()]);
    expect(a.sent + b.sent).toBe(3);
    expect(s.slack.attempts).toHaveLength(1);
    expect(s.email.attempts).toHaveLength(2);
  });

  it('a late run on the same day still sends (a missed minute is not a missed digest)', async () => {
    const { s, run } = setup(KST(DAY, '17:45'));
    expect(await run()).toMatchObject({ sent: 3 });
    expect(s.slack.sent).toHaveLength(1);
  });

  it('never carries yesterday to the next business day: next morning before 10:00 nothing, after 10:00 only that day', async () => {
    const { store, s, run } = setup(KST('2026-12-04', '09:30'));
    expect(await run()).toMatchObject({ sent: 0 }); // 12-03 was never sent
    expect(store.deliveries.size).toBe(0);
    store.now = KST('2026-12-04', '10:00');
    expect(await run()).toMatchObject({ businessDay: '2026-12-04', sent: 3 });
    expect([...store.deliveries.keys()].every((k) => k.startsWith('2026-12-04|'))).toBe(true);
    expect(s.slack.sent[0]!.idempotencyKey).toBe('digest:2026-12-04:SLACK:chan-1');
  });

  it('the window is [previous business day 10:00, today 10:00): Monday covers the weekend', async () => {
    const { store, run } = setup(KST('2026-12-07', '10:00'));
    await run();
    expect(store.digestCalls.find((c) => c.startsWith('data'))).toBe(`data ${KST('2026-12-04', '10:00').toISOString()} ${KST('2026-12-07', '10:00').toISOString()}`);
  });
});

describe('content', () => {
  it('empty digest: ONE line, "해당 없음", still sent', async () => {
    const { store, s, run } = setup(KST(DAY, '10:00'));
    store.data = emptyData();
    await run();
    for (const m of [s.slack.sent[0]!, s.email.sent[0]!]) {
      expect(m.text).toContain('해당 없음');
      expect(m.text.split('\n')).toHaveLength(1);
    }
    expect(s.slack.sent).toHaveLength(1);
  });

  it('counts per customer (names allowed), nothing that identifies an incident or an AWS account', async () => {
    const { s, run } = setup(KST(DAY, '10:00'));
    await run();
    const text = s.slack.sent[0]!.text;
    expect(text).toContain('Acme Corp');
    expect(text).toContain('Gamma Inc');
    expect(text).toContain('3건');
    expect(text).not.toMatch(/\d{12}/); // an AWS account id
    expect(text).not.toMatch(/arn:aws|inc-[0-9a-f]{12}|cust-[abc]/); // no ARN, incident id or customer id
    expect(text).not.toContain('해당 없음');
    expect(s.email.sent[0]!.text).toBe(text);
  });

  it('digestText is bounded: more than 20 customers collapse into one "외 N곳" line', () => {
    const data = someData();
    data.suspended = Array.from({ length: 30 }, (_, i) => ({ customerId: `c${i}`, customerName: `Customer ${String(i).padStart(2, '0')}`, incidents: 1, firstAt: new Date(), lastAt: new Date() }));
    const text = digestText(DAY, data);
    expect(text).toContain('외 10곳');
    expect(text.length).toBeLessThan(3000);
  });
});

describe('recipients', () => {
  it('with no MSP channel row the Slack digest is skipped (logged) and the e-mail copies still go', async () => {
    const { store, s, run, lines } = setup(KST(DAY, '10:00'));
    store.channels = [];
    expect(await run()).toMatchObject({ sent: 2, failed: 0 });
    expect(s.slack.attempts).toHaveLength(0);
    expect(s.email.sent).toHaveLength(2);
    expect(lines.join('\n')).toContain('digest.no_slack_channel');
    expect([...store.deliveries.keys()].some((k) => k.includes('|SLACK|'))).toBe(false);
  });

  it('e-mail copies go to all-customer MSP staff with a verified e-mail, never to customer contacts', async () => {
    const { s, run } = setup(KST(DAY, '10:00'));
    await run();
    const to = s.email.attempts.map((m) => m.to).sort();
    expect(to).toEqual(['s-admin@msp.example', 's-oper@msp.example']);
  });

  it('pickEmailRecipients: INTERNAL + no customer + active + verified (not in the future) + a linked active MSP user of any role', () => {
    const now = new Date('2026-12-03T01:00:00Z');
    expect(pickEmailRecipients(staffFixture(), now).map((r) => r.contactId)).toEqual(['s-admin', 's-oper']);
    // any role counts (API-CONTRACT 구현 메모 #69: MSP staff always see every customer)
    const roles = staffFixture();
    roles.contacts.push({ ...roles.contacts[0]!, id: 's-viewer', userId: 'user-s-viewer' }, { ...roles.contacts[0]!, id: 's-oper-narrow', userId: 'user-s-oper-narrow' });
    roles.users.push({ id: 'user-s-viewer', role: 'VIEWER', status: 'ACTIVE', customerId: null }, { id: 'user-s-oper-narrow', role: 'OPERATOR', status: 'ACTIVE', customerId: null });
    expect(pickEmailRecipients(roles, now).map((r) => r.contactId)).toEqual(['s-admin', 's-oper', 's-oper-narrow', 's-viewer']);
    // a customer contact that points at an MSP admin's user row must not become a recipient
    const hacked = staffFixture();
    hacked.contacts.push({ ...hacked.contacts[0]!, id: 'x-cust', kind: 'CUSTOMER', customerId: 'cust-a', userId: 'user-s-admin' });
    expect(pickEmailRecipients(hacked, now).map((r) => r.contactId)).toEqual(['s-admin', 's-oper']);
    // and a user row that belongs to a customer does not count even when it says ADMIN
    const tenant = staffFixture();
    tenant.users = tenant.users.map((u) => (u.id === 'user-s-admin' ? { ...u, customerId: 'cust-a' } : u));
    expect(pickEmailRecipients(tenant, now).map((r) => r.contactId)).toEqual(['s-oper']);
  });

  it('M4b: an INTERNAL contact that carries a customerId is excluded even when its linked user has customerId NULL', () => {
    const w = staffFixture();
    expect(w.contacts.find((c) => c.id === 'c-internal-tenant')).toMatchObject({ kind: 'INTERNAL', customerId: 'cust-a' });
    expect(w.users.find((u) => u.id === 'user-c-internal-tenant')).toMatchObject({ customerId: null, status: 'ACTIVE' });
    expect(pickEmailRecipients(w, new Date('2026-12-03T01:00:00Z')).map((r) => r.contactId)).not.toContain('c-internal-tenant');
  });

  it('several enabled MSP channel rows: each is claimed and posted to separately, once', async () => {
    const { store, s, run } = setup(KST(DAY, '10:00'));
    store.channels = [{ id: 'chan-1', slackChannelId: 'C0ONE' }, { id: 'chan-2', slackChannelId: 'C0TWO' }];
    expect(await run()).toMatchObject({ sent: 4, failed: 0 });
    expect(s.slack.sent.map((m) => [m.to, m.idempotencyKey]).sort()).toEqual([['C0ONE', `digest:${DAY}:SLACK:chan-1`], ['C0TWO', `digest:${DAY}:SLACK:chan-2`]]);
    await run();
    expect(s.slack.attempts).toHaveLength(2);
  });

  it('no channel and no recipient: nothing is claimed or sent, it is logged (digest.no_targets) and does not throw', async () => {
    const { store, s, run, lines } = setup(KST(DAY, '10:00'));
    store.channels = [];
    store.staff = { contacts: [], users: [] };
    await expect(run()).resolves.toMatchObject({ sent: 0, failed: 0 });
    expect(store.deliveries.size).toBe(0);
    expect(s.slack.attempts).toHaveLength(0);
    expect(s.email.attempts).toHaveLength(0);
    expect(lines.join('\n')).toContain('digest.no_targets');
  });

  it(`the number of copies is capped at ${DIGEST_EMAIL_LIMIT}`, () => {
    const w = staffFixture();
    for (let i = 0; i < DIGEST_EMAIL_LIMIT + 10; i++) {
      const c = w.contacts[0]!;
      w.contacts.push({ ...c, id: `m-${String(i).padStart(3, '0')}`, userId: `user-m-${i}`, email: `m${i}@msp.example` });
      w.users.push({ id: `user-m-${i}`, role: 'ADMIN', status: 'ACTIVE', customerId: null });
    }
    expect(pickEmailRecipients(w, new Date('2026-12-03T01:00:00Z'))).toHaveLength(DIGEST_EMAIL_LIMIT);
  });

  it('the Slack channel is re-read right before sending: a channel disabled meanwhile is not posted to (row FAILED, no throw)', async () => {
    const { store, s, run } = setup(KST(DAY, '10:00'));
    store.recheckChannels = [];
    expect(await run()).toMatchObject({ sent: 2 });
    expect(s.slack.attempts).toHaveLength(0);
    expect(store.statuses()[store.key(DAY, 'SLACK', 'chan-1')]).toBe('FAILED');
  });
});

describe('failure: at most once, loud at the end', () => {
  it('a failed Slack send marks the row FAILED, does not un-claim, still sends the e-mails, and throws at the end', async () => {
    const { store, s, run } = setup(KST(DAY, '10:00'));
    s.slack.failNext(1);
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DigestFailedError);
    expect((err as DigestFailedError).label).toBe('send_failed');
    expect(store.statuses()[store.key(DAY, 'SLACK', 'chan-1')]).toBe('FAILED');
    expect(s.email.sent).toHaveLength(2);
    // the next minute: not retried (a person re-sends), and it does not throw again
    store.advance(60_000);
    await expect(run()).resolves.toMatchObject({ sent: 0 });
    expect(s.slack.attempts).toHaveLength(1);
  });

  it('an e-mail failure is FAILED for that recipient only', async () => {
    const { store, s, run } = setup(KST(DAY, '10:00'));
    s.email.failNext(1);
    await expect(run()).rejects.toBeInstanceOf(DigestFailedError);
    expect(Object.values(store.statuses()).filter((x) => x === 'FAILED')).toHaveLength(1);
    expect(s.slack.sent).toHaveLength(1);
  });

  it('a sender that never answers is a failure after the timeout', async () => {
    const { store } = setup(KST(DAY, '10:00'));
    const hang = { send: () => new Promise<never>(() => undefined) };
    await expect(runDigest({ store, senders: { SLACK: hang, EMAIL: new FakeSender() }, sendTimeoutMs: 20 })).rejects.toBeInstanceOf(DigestFailedError);
    expect(store.statuses()[store.key(DAY, 'SLACK', 'chan-1')]).toBe('FAILED');
  });

  it('a row that cannot be written after the send is reported (the message went out; the row stays CLAIMED)', async () => {
    const { store, run } = setup(KST(DAY, '10:00'));
    store.failFinish = true;
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DigestFailedError);
    expect((err as DigestFailedError).label).toBe('record_failed');
    expect(Object.values(store.statuses()).every((x) => x === 'CLAIMED')).toBe(true);
  });

  it('the log carries no address, channel id, customer name or token', async () => {
    const { s, run, lines } = setup(KST(DAY, '10:00'));
    s.slack.failNext(1, { error: 'xoxb-secret C0MSPDIGEST s-admin@msp.example' });
    await run().catch(() => undefined);
    const text = lines.join('\n');
    for (const bad of ['xoxb', 'C0MSPDIGEST', '@msp.example', 'Acme', 'Gamma', 'cust-']) expect(text).not.toContain(bad);
  });
});
