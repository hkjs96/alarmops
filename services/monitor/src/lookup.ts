import type { SentMessageLookup } from '@alarmops/core/senders';

/**
 * The adapters' SentMessageLookup port, kept in memory for ONE invocation.
 *
 * The watcher has no table to remember sent keys in (alarmops_monitor has no SlackMessage grant: it needs an incident,
 * and the watcher has none). What stops a duplicate across invocations is the DB claim (MonitorAlertState, one
 * statement, compare-and-set), not this lookup. This one only covers the same key twice inside one run. It never
 * widens across tenants: a key recorded for customerId null (MSP-wide) is not found for a customer id.
 */
export function createInvocationLookup(): SentMessageLookup {
  const sent = new Map<string, string>();
  const slot = (key: string, customerId: string | null): string => `${customerId ?? ''}\u0000${customerId === null ? 'msp' : 'cust'}\u0000${key}`;
  return {
    async findByKey(key, customerId) { return sent.get(slot(key, customerId)) ?? null; },
    async recordSent(key, _channel, id, extra) { sent.set(slot(key, extra.customerId), id); },
  };
}
