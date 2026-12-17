/**
 * D-72 (#386): SEV-4/5 are paged only in business hours (D-46: weekdays 09:00-18:00 KST, Korean public holidays excluded).
 * Helper edges (acceptance 1, 2, 9) and the dispatch hold (acceptance 1, 4, 7).
 */
import { describe, expect, it } from 'vitest';
import {
  FakeSender, HOLIDAYS_COVER_UNTIL_YEAR, KOREAN_HOLIDAYS, dispatchJob, isBusinessHours, nextBusinessHoursStart, offHoursHold,
  type Contact, type NotificationJob, type Severity,
} from '../src/index.js';

const kst = (s: string): Date => new Date(`${s}+09:00`);
const iso = (d: Date): string => d.toISOString();

describe('isBusinessHours (D-46 window)', () => {
  it('09:00:00 is inside, 08:59:59 is outside', () => {
    expect(isBusinessHours(kst('2026-11-09T09:00:00'))).toBe(true); // Monday
    expect(isBusinessHours(kst('2026-11-09T08:59:59'))).toBe(false);
  });
  it('18:00:00 is outside, 17:59:59 is inside', () => {
    expect(isBusinessHours(kst('2026-11-09T17:59:59'))).toBe(true);
    expect(isBusinessHours(kst('2026-11-09T18:00:00'))).toBe(false);
  });
  it('weekends and listed holidays are outside at noon', () => {
    expect(isBusinessHours(kst('2026-11-14T12:00:00'))).toBe(false); // Saturday
    expect(isBusinessHours(kst('2026-11-15T12:00:00'))).toBe(false); // Sunday
    expect(KOREAN_HOLIDAYS.has('2026-12-25')).toBe(true);
    expect(isBusinessHours(kst('2026-12-25T12:00:00'))).toBe(false); // Friday, holiday
  });
});

describe('nextBusinessHoursStart', () => {
  const next = (s: string): string => iso(nextBusinessHoursStart(kst(s), { onWarn: () => undefined }));
  it('Friday after 18:00 -> Monday 09:00 KST', () => {
    expect(next('2026-11-13T18:00:00')).toBe(iso(kst('2026-11-16T09:00:00')));
    expect(next('2026-11-13T23:59:59')).toBe(iso(kst('2026-11-16T09:00:00')));
  });
  it('the night before a holiday -> 09:00 of the next business day after the holiday (and its weekend)', () => {
    // 2026-12-25 (Fri) is a holiday: Thursday night -> Monday 12-28
    expect(next('2026-12-24T22:00:00')).toBe(iso(kst('2026-12-28T09:00:00')));
    // Chuseok 2026-09-24..26 (Thu-Sat): Wednesday night -> Monday 09-28
    expect(next('2026-09-23T19:00:00')).toBe(iso(kst('2026-09-28T09:00:00')));
  });
  it('18:00 sharp is off hours (-> next day 09:00); 09:00 sharp is inside (-> itself)', () => {
    expect(next('2026-11-09T18:00:00')).toBe(iso(kst('2026-11-10T09:00:00')));
    expect(next('2026-11-09T09:00:00')).toBe(iso(kst('2026-11-09T09:00:00')));
    expect(next('2026-11-09T12:00:00')).toBe(iso(kst('2026-11-09T12:00:00')));
  });
  it('before 09:00 on a business day -> the same day 09:00; on a weekend -> Monday 09:00', () => {
    expect(next('2026-11-10T03:00:00')).toBe(iso(kst('2026-11-10T09:00:00')));
    expect(next('2026-11-14T10:00:00')).toBe(iso(kst('2026-11-16T09:00:00')));
    expect(next('2026-11-15T10:00:00')).toBe(iso(kst('2026-11-16T09:00:00')));
  });
  it('the KST day, not the UTC day, decides: 16:00Z Friday is already Saturday 01:00 KST', () => {
    expect(iso(nextBusinessHoursStart(new Date('2026-11-13T16:00:00Z'), { onWarn: () => undefined }))).toBe(iso(kst('2026-11-16T09:00:00')));
  });
});

describe('holiday list coverage (acceptance 9)', () => {
  it('past HOLIDAYS_COVER_UNTIL_YEAR it does not throw, falls back to weekdays and warns', () => {
    const warns: string[] = [];
    const friday = kst(`${HOLIDAYS_COVER_UNTIL_YEAR + 1}-01-07T19:00:00`); // a Friday
    expect(friday.getUTCDay()).toBe(5);
    const until = nextBusinessHoursStart(friday, { onWarn: (m) => warns.push(m) });
    expect(iso(until)).toBe(iso(kst(`${HOLIDAYS_COVER_UNTIL_YEAR + 1}-01-10T09:00:00`)));
    expect(isBusinessHours(kst(`${HOLIDAYS_COVER_UNTIL_YEAR + 1}-01-06T10:00:00`), { onWarn: (m) => warns.push(m) })).toBe(true);
    expect(warns.length).toBeGreaterThan(0);
  });
  it('inside the covered years there is no warning', () => {
    const warns: string[] = [];
    nextBusinessHoursStart(kst('2026-11-13T19:00:00'), { onWarn: (m) => warns.push(m) });
    expect(warns).toEqual([]);
  });
  it('a far-future date does not fail either', () => {
    expect(() => nextBusinessHoursStart(kst('2099-06-05T23:00:00'), { onWarn: () => undefined })).not.toThrow();
  });
});

describe('offHoursHold: only SEV-4 and SEV-5, only off hours', () => {
  const night = kst('2026-11-13T22:00:00');
  const noon = kst('2026-11-13T12:00:00');
  it.each(['SEV_4', 'SEV_5'] as Severity[])('%s: held until the next start at night, not at noon', (sev) => {
    expect(offHoursHold(sev, night, { onWarn: () => undefined })).toEqual(kst('2026-11-16T09:00:00'));
    expect(offHoursHold(sev, noon, { onWarn: () => undefined })).toBeNull();
  });
  it.each(['SEV_1', 'SEV_2', 'SEV_3'] as Severity[])('%s: never held', (sev) => {
    expect(offHoursHold(sev, night, { onWarn: () => undefined })).toBeNull();
  });
});

describe('dispatchJob: off-hours hold', () => {
  const NIGHT = kst('2026-11-13T22:00:00'); // Friday
  const MONDAY = kst('2026-11-16T09:00:00');
  const job = (over: Partial<NotificationJob> = {}, severity: Severity = 'SEV_5'): NotificationJob => ({
    id: 'j', idempotencyKey: 'k', incidentId: 'inc', customerId: 'cus', purpose: 'INITIAL', channel: 'EMAIL', targetRef: 'ct', contactId: 'ct', contactName: 'X', stepIndex: 0, repeat: 0,
    payload: { title: 't', severity, text: 'x', stepLabel: 's' }, status: 'SENDING', attempts: 0, claimSeq: 1, nextAttemptAt: NIGHT, dueAt: NIGHT, lastError: null, providerMessageId: null, createdAt: NIGHT,
    ...over,
  } as NotificationJob);
  const contact: Contact = { id: 'ct', kind: 'INTERNAL', customerId: 'cus', name: 'X', active: true, email: 'x@example.test', emailVerifiedAt: kst('2026-10-01T00:00:00') };
  const ctx = (s: FakeSender, over: Record<string, unknown> = {}) => ({ now: NIGHT, senders: { EMAIL: s }, incidentStatus: 'TRIGGERED' as const, slackChannels: [], contact, ...over });

  it.each([['INITIAL', 'TRIGGERED'], ['ESCALATION', 'TRIGGERED'], ['RENOTIFY', 'ACKNOWLEDGED']] as const)('SEV-5 %s at night -> DEFERRED deferred_off_hours until Monday 09:00 KST, nothing sent', async (purpose, status) => {
    const s = new FakeSender('email');
    const out = await dispatchJob(job({ purpose }), ctx(s, { incidentStatus: status, currentSeverity: 'SEV_5' }));
    expect(out).toEqual({ status: 'DEFERRED', reason: 'deferred_off_hours', until: MONDAY });
    expect(s.attempts).toHaveLength(0);
  });
  it('SEV-4 is held too; the same job in business hours is sent', async () => {
    const s = new FakeSender('email');
    expect(await dispatchJob(job({}, 'SEV_4'), ctx(s, { currentSeverity: 'SEV_4' }))).toMatchObject({ status: 'DEFERRED', reason: 'deferred_off_hours' });
    expect((await dispatchJob(job({}, 'SEV_4'), ctx(s, { currentSeverity: 'SEV_4', now: kst('2026-11-13T10:00:00') }))).status).toBe('SENT');
  });
  it('the severity at SEND time decides: queued as SEV-5 but raised to SEV-3 -> sent at night; queued as SEV-2 but lowered to SEV-5 -> held', async () => {
    const s = new FakeSender('email');
    expect((await dispatchJob(job({}, 'SEV_5'), ctx(s, { currentSeverity: 'SEV_3' }))).status).toBe('SENT');
    expect(await dispatchJob(job({ idempotencyKey: 'k2' }, 'SEV_2'), ctx(s, { currentSeverity: 'SEV_5' }))).toMatchObject({ status: 'DEFERRED', reason: 'deferred_off_hours' });
  });
  it('SEV-1..3 are sent at night as before', async () => {
    for (const sev of ['SEV_1', 'SEV_2', 'SEV_3'] as Severity[]) {
      const s = new FakeSender('email');
      expect((await dispatchJob(job({}, sev), ctx(s, { currentSeverity: sev }))).status, sev).toBe('SENT');
    }
  });
  it('a manual escalation (payload.manual) is not held', async () => {
    const s = new FakeSender('email');
    const manual = job({ purpose: 'ESCALATION', payload: { title: 't', severity: 'SEV_5', text: 'x', stepLabel: 's', manual: true } });
    expect((await dispatchJob(manual, ctx(s, { currentSeverity: 'SEV_5' }))).status).toBe('SENT');
  });
  it('a closed incident is still skipped, not held (acceptance 5)', async () => {
    const s = new FakeSender('email');
    expect(await dispatchJob(job(), ctx(s, { incidentStatus: 'RESOLVED', currentSeverity: 'SEV_5' }))).toEqual({ status: 'SKIPPED', reason: 'incident_closed' });
  });
  it('without currentSeverity the job payload severity is used', async () => {
    const s = new FakeSender('email');
    expect(await dispatchJob(job({}, 'SEV_5'), ctx(s))).toMatchObject({ status: 'DEFERRED', reason: 'deferred_off_hours' });
  });
});
