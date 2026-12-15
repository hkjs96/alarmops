/**
 * Summary of the bus allow-list columns the engine leaves on a CloudAccount (D-68, #347; API-CONTRACT "busAllowlistStatus").
 * It reads what the engine recorded, not the real bus policy (manual bus-allowlist changes are not reflected). No time comparison:
 * the engine's write rules (add clears failure and busRemovedAt; remove only after busAllowedAt) already order the facts.
 */
export const BUS_CODES: readonly string[] = [
  // #327 function codes
  'INVALID_REQUEST', 'INVALID_ACCOUNT', 'INVALID_REASON', 'INVALID_EXTERNAL_ID', 'DENIED_ACCOUNT', 'ASSUME_ROLE_FAILED', 'ACCOUNT_MISMATCH',
  'CONFIG', 'DESCRIBE_FAILED', 'PUT_FAILED', 'VERIFY_FAILED', 'REMOVE_FAILED', 'STILL_ALLOWED', 'INTERNAL',
  // engine-normalized codes
  'FUNCTION_ERROR', 'BAD_RESPONSE', 'INVOKE_TIMEOUT', 'INVOKE_FAILED', 'ACCOUNT_GONE',
];

export type BusState = 'NONE' | 'ALLOWED' | 'ADD_FAILED' | 'REMOVE_PENDING' | 'REMOVED';
export interface BusAllowlistStatus { state: BusState; code: string | null; at: string | null }
export interface BusInput {
  busAllowedAt: Date | null; busRemovedAt: Date | null; busLastFailedAt: Date | null; busLastCode: string | null;
  disabled: boolean; connectionPurgedAt?: Date | null; connectionPurged?: boolean;
}

const safeCode = (c: string | null): string => (c !== null && BUS_CODES.includes(c) ? c : 'OTHER');

export function busAllowlistStatus(a: BusInput): BusAllowlistStatus {
  const off = a.disabled || !!a.connectionPurgedAt || !!a.connectionPurged;
  const failed = a.busLastFailedAt ? { code: safeCode(a.busLastCode), at: a.busLastFailedAt.toISOString() } : null;
  const removed: BusAllowlistStatus | null = a.busRemovedAt ? { state: 'REMOVED', code: null, at: a.busRemovedAt.toISOString() } : null;
  if (off) return removed ?? { state: 'REMOVE_PENDING', code: failed?.code ?? null, at: failed?.at ?? null };
  if (a.busAllowedAt && !a.busRemovedAt) return { state: 'ALLOWED', code: null, at: a.busAllowedAt.toISOString() };
  if (failed) return { state: 'ADD_FAILED', ...failed };
  return removed ?? { state: 'NONE', code: null, at: null };
}
