import { normalizeCloudWatch, type CloudWatchEventBridgeEvent } from '@alarmops/core';
import type { AccountCustomerCache } from './accountCache.js';
import type { AccountInfo, QueueSender, SourceRepository } from './ports.js';
import { safeError } from './safeError.js';
import { messageAttributes } from './sqs.js';

const HANDLED = new Set(['CloudWatch Alarm State Change', 'CloudWatch Alarm Configuration Change']);

const REJECT_WINDOW_MS = 60 * 60_000;
const REJECT_WINDOW_MAX = 1000;
// #376: after a failed recordRejection, skip the INSERT for this long. Without it a slow or failing DB gets one more INSERT
// per rejected event (write amplification on the DB that is already struggling). 1 min: short enough to record soon after recovery.
const REJECT_RECORD_BACKOFF_MS = 60_000;

/**
 * B1 ingest-normalizer λ: central bus rule target. The account comes from the envelope `account` (bus policy only admits
 * allow-listed customer accounts, D-07); the central side checks it again against CloudAccount (#338, D-71).
 * Decision order: (1) no CloudAccount row -> reject `account_unmapped`, status not read; (2) customer TERMINATED -> only the
 * D-43 residual count; (3) connectionPurgedAt -> `account_purged`, disabled -> `account_disabled`; (4) otherwise queue.
 * A rejected event leaves no incident, no Slack, no RawEvent: only the metric, a warning log and an IngestRejection row
 * (first per account per hour per function instance; the window is instance memory like webhook LIMITED_FIRST).
 * SUSPENDED customers' events are queued like any other (the tick records the incident without paging).
 * If the status lookup fails: a disabled/purged account is rejected (fail closed), a normal one is queued.
 */
export function makeEventBridgeHandler(deps: { accounts: AccountCustomerCache; queue: QueueSender; sources: Pick<SourceRepository, 'customerStatus' | 'recordResidual'> & Partial<Pick<SourceRepository, 'recordRejection'>>; now?: () => Date;
  log?: (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>) => void; metric?: (name: string, dims: Record<string, string>) => void }) {
  // Only TERMINATED is cached (a termination is final, so a stale "yes" cannot be wrong); ACTIVE/SUSPENDED are read each time.
  const terminatedUntil = new Map<string, number>();
  const TERMINATED_TTL_MS = 45_000;
  // awsAccountId -> start of the current rejection-record window (Map keeps insertion order: oldest first).
  const rejectWindow = new Map<string, number>();
  // awsAccountId -> time of the last failed recordRejection (backoff, #376).
  const rejectFailedAt = new Map<string, number>();

  async function reject(event: CloudWatchEventBridgeEvent, info: AccountInfo | null, reason: 'account_unmapped' | 'account_disabled' | 'account_purged', receivedAt: Date): Promise<{ queued: number }> {
    deps.metric?.('IngestAccountRejected', { source: 'CLOUDWATCH', reason });
    deps.log?.('warn', 'ingest.account_rejected', { reason, awsAccountId: event.account, customerId: info?.customerId ?? null });
    const t = receivedAt.getTime();
    const start = rejectWindow.get(event.account);
    const failedAt = rejectFailedAt.get(event.account);
    const backingOff = failedAt !== undefined && t >= failedAt && t - failedAt < REJECT_RECORD_BACKOFF_MS;
    if (!backingOff && (start === undefined || t - start >= REJECT_WINDOW_MS || t < start)) {
      try {
        await deps.sources.recordRejection?.({
          customerId: info?.customerId ?? null, kind: 'CLOUDWATCH', reason, awsAccountId: event.account,
          title: (event.detail?.alarmName ?? '').slice(0, 200) || null,
        });
        rejectFailedAt.delete(event.account);
        rejectWindow.delete(event.account);
        rejectWindow.set(event.account, t);
        while (rejectWindow.size > REJECT_WINDOW_MAX) rejectWindow.delete(rejectWindow.keys().next().value as string);
      } catch (err) {
        rejectFailedAt.delete(event.account);
        rejectFailedAt.set(event.account, t);
        while (rejectFailedAt.size > REJECT_WINDOW_MAX) rejectFailedAt.delete(rejectFailedAt.keys().next().value as string);
        // no throw: a failed audit row must not turn into a retry of an event that is rejected anyway
        deps.log?.('warn', 'ingest.rejection_record_failed', { reason, awsAccountId: event.account, error: safeError(err) });
        deps.metric?.('IngestRejectionRecordFailed', { source: 'CLOUDWATCH' });
      }
    }
    return { queued: 0 };
  }

  return async (event: CloudWatchEventBridgeEvent): Promise<{ queued: number }> => {
    if (!HANDLED.has(event['detail-type']) || event.source !== 'aws.cloudwatch') return { queued: 0 };
    const info = await deps.accounts.get(event.account);
    const receivedAt = deps.now?.() ?? new Date();
    if (!info) return reject(event, null, 'account_unmapped', receivedAt);
    const customerId = info.customerId;
    // D-43: a TERMINATED customer's events are not queued: no alert, no incident, only the residual count ("cleanup needed").
    let terminated = false;
    const t = Date.now();
    if ((terminatedUntil.get(customerId) ?? 0) > t) terminated = true;
    else {
      try {
        terminated = (await deps.sources.customerStatus(customerId)) === 'TERMINATED';
        if (terminated) terminatedUntil.set(customerId, t + TERMINATED_TTL_MS);
      } catch (err) {
        deps.log?.('warn', 'customer_status_lookup_failed', { customerId, error: safeError(err) });
        deps.metric?.('IngestStatusLookupFailed', { source: 'CLOUDWATCH' });
      }
    }
    if (terminated) {
      await deps.sources.recordResidual({ customerId, sourceKey: `aws:${event.account}`, at: receivedAt, count: 1 });
      return { queued: 0 };
    }
    if (info.purged) return reject(event, info, 'account_purged', receivedAt);
    if (info.disabled) return reject(event, info, 'account_disabled', receivedAt);
    const ev = normalizeCloudWatch(event, { customerForAccount: () => customerId, receivedAt });
    await deps.queue.send([{ id: '0', body: ev, attributes: messageAttributes(ev.customerId, ev.source) }]);
    return { queued: 1 };
  };
}
