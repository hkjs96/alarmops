/**
 * Unit test of the pure function behind `busAllowlistStatus` (#347). ASSUMED location/name (the criteria name none):
 * packages/api/src/busStatus.ts exporting `busAllowlistStatus(account)` and `BUS_CODES`; adjust the import if the implementation differs.
 * The decision table and the allowed codes come from #347 and docs/API-CONTRACT.md (the bus-allowlist function's result codes), not from the code.
 */
import { describe, expect, it } from 'vitest';
import { busAllowlistStatus } from '../src/busStatus.js';

const A = new Date('2026-12-01T00:00:00.000Z');
const R = new Date('2026-12-02T00:00:00.000Z');
const F = new Date('2026-12-03T00:00:00.000Z');
const base = { disabled: false, connectionPurgedAt: null, busAllowedAt: null, busRemovedAt: null, busLastFailedAt: null, busLastCode: null };
const st = (o: Record<string, unknown>) => busAllowlistStatus({ ...base, ...o } as never);
const iso = (d: Date) => d.toISOString();

/** The codes the bus allow-list function documents (API-CONTRACT.md result/code table). */
const ALLOWED = ['INVALID_REQUEST', 'INVALID_ACCOUNT', 'INVALID_REASON', 'INVALID_EXTERNAL_ID', 'DENIED_ACCOUNT', 'ASSUME_ROLE_FAILED', 'ACCOUNT_MISMATCH',
  'CONFIG', 'DESCRIBE_FAILED', 'PUT_FAILED', 'VERIFY_FAILED', 'REMOVE_FAILED', 'STILL_ALLOWED', 'INTERNAL'];

describe('busAllowlistStatus decision table', () => {
  const offs: Array<[string, Record<string, unknown>]> = [['disabled', { disabled: true }], ['purged', { connectionPurgedAt: A }], ['both', { disabled: true, connectionPurgedAt: A }]];

  it('active account', () => {
    expect(st({})).toEqual({ state: 'NONE', code: null, at: null });
    expect(st({ busAllowedAt: A })).toEqual({ state: 'ALLOWED', code: null, at: iso(A) });
    expect(st({ busAllowedAt: A, busLastFailedAt: F, busLastCode: 'PUT_FAILED' })).toEqual({ state: 'ALLOWED', code: null, at: iso(A) });
    expect(st({ busLastFailedAt: F, busLastCode: 'ASSUME_ROLE_FAILED' })).toEqual({ state: 'ADD_FAILED', code: 'ASSUME_ROLE_FAILED', at: iso(F) });
    expect(st({ busAllowedAt: A, busRemovedAt: R })).toEqual({ state: 'REMOVED', code: null, at: iso(R) });
    expect(st({ busRemovedAt: R })).toEqual({ state: 'REMOVED', code: null, at: iso(R) });
    expect(st({ busAllowedAt: A, busRemovedAt: R, busLastFailedAt: F, busLastCode: 'PUT_FAILED' })).toEqual({ state: 'ADD_FAILED', code: 'PUT_FAILED', at: iso(F) });
  });

  it.each(offs)('%s account', (_n, off) => {
    expect(st({ ...off, busAllowedAt: A, busRemovedAt: R })).toEqual({ state: 'REMOVED', code: null, at: iso(R) });
    expect(st({ ...off, busRemovedAt: R, busLastFailedAt: F, busLastCode: 'REMOVE_FAILED' })).toEqual({ state: 'REMOVED', code: null, at: iso(R) });
    expect(st({ ...off, busAllowedAt: A })).toEqual({ state: 'REMOVE_PENDING', code: null, at: null });
    expect(st({ ...off })).toEqual({ state: 'REMOVE_PENDING', code: null, at: null });
    expect(st({ ...off, busAllowedAt: A, busLastFailedAt: F, busLastCode: 'REMOVE_FAILED' })).toEqual({ state: 'REMOVE_PENDING', code: 'REMOVE_FAILED', at: iso(F) });
  });

  it.each(ALLOWED)('allowed code %s passes through unchanged', (code) => {
    expect(st({ busLastFailedAt: F, busLastCode: code })).toEqual({ state: 'ADD_FAILED', code, at: iso(F) });
    expect(st({ disabled: true, busLastFailedAt: F, busLastCode: code })).toEqual({ state: 'REMOVE_PENDING', code, at: iso(F) });
  });

  it.each(['NEW_CODE', 'arn:aws:iam::123456789012:role/AlarmOps-Reader', '123456789012', 'assume_role_failed', 'OTHER_X', ''])('code %j becomes OTHER and is not echoed', (raw) => {
    const r = st({ busLastFailedAt: F, busLastCode: raw });
    expect(r).toEqual({ state: 'ADD_FAILED', code: 'OTHER', at: iso(F) });
    expect(JSON.stringify(r)).not.toContain(raw || '\u0000');
  });

  it('the result has exactly the keys state, code, at', () => {
    for (const o of [{}, { busAllowedAt: A }, { disabled: true }, { busLastFailedAt: F, busLastCode: 'X' }]) expect(Object.keys(st(o)).sort()).toEqual(['at', 'code', 'state']);
  });
});
