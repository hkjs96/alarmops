import { describe, expect, it } from 'vitest';
import { digestText, runDigest } from '../src/digest.js';
import { PgMonitorStore, SQL, type Queryable } from '../src/repo.js';
import { DAY, FakeDigestStore, KST, emptyData, someData } from './digestHelpers.js';
import { senders } from './helpers.js';

// #328b / D-68: the digest's "해지 체크리스트 ④ 지연" section (a terminated customer whose step 4 is still open 14 days after the offboarding started).

const overdue = (n = 1) => Array.from({ length: n }, (_, i) => ({ customerId: `cust-o${i}`, customerName: `Overdue ${i}`, startedAt: new Date('2026-11-01T00:00:00Z') }));

describe('digestText: step 4 overdue section', () => {
  it('a day with only an overdue offboarding sends the section "해지 체크리스트 ④ 지연 (1곳)", not "해당 없음", with the customer name and no id', () => {
    const text = digestText(DAY, { ...emptyData(), offboardingOverdue: overdue(1) });
    expect(text).toContain('해지 체크리스트 ④ 지연 (1곳)');
    expect(text).toContain('Overdue 0');
    expect(text).not.toContain('해당 없음');
    expect(text).not.toMatch(/cust-o0|\d{12}/);
  });

  it('with suspended incidents too, both sections are in the same text', () => {
    const text = digestText(DAY, { ...someData(), offboardingOverdue: overdue(2) });
    expect(text).toContain('정지 고객의 인시던트');
    expect(text).toContain('해지 고객의 잔여 이벤트');
    expect(text).toContain('해지 체크리스트 ④ 지연 (2곳)');
  });

  it('nothing at all is still the single line 해당 없음, with no overdue section', () => {
    const text = digestText(DAY, emptyData());
    expect(text).toContain('해당 없음');
    expect(text).not.toContain('해지 체크리스트');
  });

  it('is bounded like the other sections: more than 20 overdue customers collapse into one "외 N곳" line', () => {
    const text = digestText(DAY, { ...emptyData(), offboardingOverdue: overdue(30) });
    expect(text).toContain('해지 체크리스트 ④ 지연 (30곳)');
    expect(text).toContain('외 10곳');
  });

  it('runDigest sends the overdue-only text to Slack and e-mail (the day is not skipped as empty)', async () => {
    const store = new FakeDigestStore();
    store.now = KST(DAY, '10:00');
    store.data = { ...emptyData(), offboardingOverdue: overdue(1) };
    const s = senders();
    expect(await runDigest({ store, senders: s.bundle, log: () => undefined })).toMatchObject({ sent: 3, failed: 0 });
    expect(s.slack.sent[0]!.text).toContain('해지 체크리스트 ④ 지연 (1곳)');
    expect(s.email.sent[0]!.text).toContain('해지 체크리스트 ④ 지연 (1곳)');
  });
});

describe('PgMonitorStore.digestData: a permission error on the overdue query', () => {
  const T = new Date('2026-12-02T05:00:00Z');
  /** Answers the digest statements; the overdue one is refused the way the database refuses a missing grant (42501). */
  const refusing = (): Queryable => ({
    async query(text: string): Promise<{ rows: unknown[] }> {
      if (text === SQL.digestOverdue) throw Object.assign(new Error('permission denied for table CustomerOffboarding'), { code: '42501' });
      if (text === SQL.digestSuspended) return { rows: [{ customerId: 'cust-a', n: 3, firstAt: T, lastAt: T }] };
      if (text === SQL.digestResiduals) return { rows: [{ customerId: 'cust-c', sources: 2, lastEventAt: T, total: 17 }] };
      if (text === SQL.digestCustomerNames) return { rows: [{ id: 'cust-a', name: 'Acme Corp' }, { id: 'cust-c', name: 'Gamma Inc' }] };
      throw new Error(`unexpected statement: ${text.slice(0, 60)}`);
    },
  });

  it('the suspended and residual parts are built as before, the overdue list is empty, and digest.overdue_failed is logged without the driver text', async () => {
    const lines: string[] = [];
    const log = (l: string, m: string, d?: Record<string, unknown>) => lines.push(`${l} ${m} ${JSON.stringify(d ?? {})}`);
    const store = new PgMonitorStore(refusing(), log as never);
    const d = await store.digestData(new Date('2026-12-02T01:00:00Z'), new Date('2026-12-03T01:00:00Z'));
    expect(d.suspended).toMatchObject([{ customerId: 'cust-a', customerName: 'Acme Corp', incidents: 3 }]);
    expect(d.terminatedResiduals).toMatchObject([{ customerId: 'cust-c', sources: 2, totalEvents: 17 }]);
    expect(d.offboardingOverdue).toEqual([]);
    const logged = lines.join('\n');
    expect(logged).toContain('digest.overdue_failed');
    expect(logged).not.toMatch(/permission denied|CustomerOffboarding/);
  });

  it('runDigest with that store still sends the digest (the two sections it could build) and the run does not fail', async () => {
    const lines: string[] = [];
    const log = (l: string, m: string, d?: Record<string, unknown>) => lines.push(`${l} ${m} ${JSON.stringify(d ?? {})}`);
    const pg = new PgMonitorStore(refusing(), log as never);
    const store = new FakeDigestStore();
    store.now = KST(DAY, '10:00');
    store.digestData = (from: Date, to: Date) => pg.digestData(from, to);
    const s = senders();
    expect(await runDigest({ store, senders: s.bundle, log })).toMatchObject({ sent: 3, failed: 0 });
    expect(s.slack.sent[0]!.text).toContain('Acme Corp');
    expect(s.slack.sent[0]!.text).toContain('Gamma Inc');
    expect(s.slack.sent[0]!.text).not.toContain('해지 체크리스트');
    expect(lines.join('\n')).toContain('digest.overdue_failed');
  });
});
