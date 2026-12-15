/**
 * #347 review blocker: the engine-normalized codes (API-CONTRACT busAllowlistStatus "code") must pass through, not become OTHER,
 * and BUS_CODES must equal the list written in the contract doc.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUS_CODES, busAllowlistStatus } from '../src/busStatus.js';

const F = new Date('2026-12-03T00:00:00.000Z');
const base = { disabled: false, connectionPurgedAt: null, busAllowedAt: null, busRemovedAt: null, busLastFailedAt: F };
const ENGINE = ['FUNCTION_ERROR', 'BAD_RESPONSE', 'INVOKE_TIMEOUT', 'INVOKE_FAILED', 'ACCOUNT_GONE'];

describe('engine-normalized bus codes (#347)', () => {
  it.each(ENGINE)('%s is not turned into OTHER', (code) => {
    expect(busAllowlistStatus({ ...base, busLastCode: code })).toEqual({ state: 'ADD_FAILED', code, at: F.toISOString() });
    expect(busAllowlistStatus({ ...base, disabled: true, busLastCode: code })).toEqual({ state: 'REMOVE_PENDING', code, at: F.toISOString() });
  });

  it('BUS_CODES equals the code list in docs/API-CONTRACT.md', () => {
    const doc = readFileSync(new URL('../../../docs/API-CONTRACT.md', import.meta.url), 'utf8');
    const para = doc.split('\n').find((l) => l.includes('`code`는 고정 목록의 값만 싣는다'));
    expect(para).toBeDefined();
    const listed = [...(para as string).split('목록에 없는 값')[0]!.matchAll(/`([A-Z_]+)`/g)].map((m) => m[1]!).filter((c) => c !== 'OTHER');
    expect([...listed].sort()).toEqual([...BUS_CODES].sort());
  });
});
