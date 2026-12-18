import { makeEventBridgeHandler } from '../eventbridge.js';
import { safeError } from '../safeError.js';
import { emfMetric, jsonLog, type IngestRuntime, type Logger } from './runtime.js';

/**
 * EventBridge entry. Errors propagate to Lambda's async retries (2); a failure after the retries lands in the failure queue
 * alarmops-ingest-eventbridge-failures together with the original event (requestPayload). The rule's RetryPolicy and DLQ cover
 * delivery failures only, not function errors (#405). The error is sanitised before it is thrown (only `name` or `name:code` as
 * message; original message, stack and cause are dropped), so the record's errorMessage and stackTrace carry no connection
 * details. Only the safe error name is logged.
 */
export function makeEventBridgeEntry(load: () => Promise<IngestRuntime>, log: Logger = jsonLog, metric = emfMetric) {
  let inner: ReturnType<typeof makeEventBridgeHandler> | undefined;
  return async (event: Parameters<ReturnType<typeof makeEventBridgeHandler>>[0]): Promise<{ queued: number }> => {
    try {
      if (!inner) {
        const rt = await load();
        inner = makeEventBridgeHandler({ accounts: rt.accounts, queue: rt.queue, sources: rt.store, log, metric });
      }
      return await inner(event);
    } catch (e) {
      const safe = safeError(e);
      log('error', 'eventbridge_failed', { name: e instanceof Error ? e.name : 'unknown' });
      const clean = new Error(safe.code ? `${safe.name}:${safe.code}` : safe.name);
      clean.name = safe.name;
      throw clean;
    }
  };
}
