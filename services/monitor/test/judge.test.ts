import { describe, expect, it } from 'vitest';
import { judgeHeartbeats, judgeHolidayData } from '../src/judge.js';
import { hb, healthy } from './helpers.js';

describe('judgeHeartbeats (D-44, API-CONTRACT 5.2)', () => {
  it('all healthy: no problem', () => {
    expect(judgeHeartbeats(healthy())).toEqual([]);
  });

  it('notify DEGRADED is a problem; its name is the state name', () => {
    const out = judgeHeartbeats(healthy().map((r) => (r.name === 'notify' ? hb('notify', { lastStatus: 'DEGRADED' }) : r)));
    expect(out.map((p) => p.name)).toEqual(['notify']);
    expect(out[0]!.reason).toMatch(/DEGRADED/);
    expect(out[0]!.reason).not.toMatch(/문자|전화/);
    expect(out[0]!.reason).toContain('발송 채널에 부분 장애');
  });

  it('stale means MORE than 3 minutes: 180 s is fine, 180.001 s is not', () => {
    const at = (ms: number) => judgeHeartbeats(healthy().map((r) => (r.name === 'group' ? hb('group', { finishedAgeMs: ms }) : r))).map((p) => p.name);
    expect(at(180_000)).toEqual([]);
    expect(at(180_001)).toEqual(['group']);
  });

  it('a job with no row at all is stale (the tick never ran or the row is gone)', () => {
    expect(judgeHeartbeats(healthy().filter((r) => r.name !== 'escalation')).map((p) => p.name)).toEqual(['escalation']);
  });

  it('a row that never finished is stale', () => {
    expect(judgeHeartbeats(healthy().map((r) => (r.name === 'reconcile' ? hb('reconcile', { finishedAgeMs: null }) : r))).map((p) => p.name)).toEqual(['reconcile']);
  });

  it('retention runs once a day: never stale (D-45), but consecutive ERROR counts', () => {
    const rows = healthy().map((r) => (r.name === 'retention' ? hb('retention', { finishedAgeMs: 86_400_000 }) : r));
    expect(judgeHeartbeats(rows)).toEqual([]);
    expect(judgeHeartbeats(rows.map((r) => (r.name === 'retention' ? { ...r, lastStatus: 'ERROR' as const, consecutiveFailures: 3 } : r))).map((p) => p.name)).toEqual(['retention']);
  });

  it('consecutive ERROR: 3 in a row; 2, or an OK after errors, is not', () => {
    const with_ = (status: 'OK' | 'ERROR', n: number) => judgeHeartbeats(healthy().map((r) => (r.name === 'notify' ? hb('notify', { lastStatus: status, consecutiveFailures: n }) : r))).map((p) => p.name);
    expect(with_('ERROR', 2)).toEqual([]);
    expect(with_('ERROR', 3)).toEqual(['notify']);
    expect(with_('OK', 5)).toEqual([]);
  });

  it('one name gives one problem even when it is stale AND failing; reasons name the job only (no customer data exists here)', () => {
    const out = judgeHeartbeats(healthy().map((r) => (r.name === 'notify' ? hb('notify', { lastStatus: 'ERROR', consecutiveFailures: 9, finishedAgeMs: 999_999 }) : r)));
    expect(out).toHaveLength(1);
    expect(out[0]!.reason).toMatch(/3|분/);
  });
});

describe('judgeHolidayData', () => {
  it('quiet until 30 days before the last day of the covered year', () => {
    expect(judgeHolidayData(new Date('2027-11-30T00:00:00Z'))).toBeNull();
    expect(judgeHolidayData(new Date('2026-12-03T00:00:00Z'))).toBeNull();
  });
  it('warns from 30 days before (KST date), and after the data has ended', () => {
    expect(judgeHolidayData(new Date('2027-12-01T00:00:00Z'))).toMatchObject({ name: 'holiday-data' });
    expect(judgeHolidayData(new Date('2028-03-01T00:00:00Z'))).toMatchObject({ name: 'holiday-data' });
  });
  it('uses the KST date: 2027-11-30 16:00Z is already 12-01 in Seoul', () => {
    expect(judgeHolidayData(new Date('2027-11-30T16:00:00Z'))).toMatchObject({ name: 'holiday-data' });
  });
  it('takes the covered year as a parameter', () => {
    expect(judgeHolidayData(new Date('2026-12-05T00:00:00Z'), 2026)).toMatchObject({ name: 'holiday-data' });
  });
});
