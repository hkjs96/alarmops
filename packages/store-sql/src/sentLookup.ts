/**
 * SentMessageLookup (core/senders/common.ts) on Postgres (#39 PR D, API-CONTRACT §5.1): the adapters' own (key -> provider
 * message id) record, because neither Slack nor SES has a server-side idempotency key.
 *
 * - Slack: `SlackMessage.idempotencyKey` (unique) -> `ts`; the thread parent is the first message of the incident in the channel.
 * - SES: the job's `providerMessageId` (written before the job result, so a crash between send and result does not send twice).
 *
 * Tenant rule, every statement: `customerId IS NOT DISTINCT FROM $n`. A null customerId means `customerId IS NULL` (MSP-wide rows),
 * never "no filter". The type import is erased: this file does not load the AWS SDK of `@alarmops/core/senders`.
 */
import type { SentMessageLookup } from '@alarmops/core/senders';
import type { SqlExecutor } from './client.js';
import { newId } from './rows.js';

type Extra = { threadTs?: string | null; incidentId: string; customerId: string | null };

export class SqlSlackSentLookup implements SentMessageLookup {
  constructor(private readonly sql: SqlExecutor) {}

  async findByKey(key: string, customerId: string | null): Promise<string | null> {
    const [r] = await this.sql.query(
      `SELECT "ts" FROM "SlackMessage" WHERE "idempotencyKey" = $1 AND "customerId" IS NOT DISTINCT FROM $2::text LIMIT 1`, [key, customerId]);
    return (r?.ts as string | undefined) ?? null;
  }

  async findThreadTs(incidentId: string, channel: string, customerId: string | null): Promise<string | null> {
    const [r] = await this.sql.query(
      `SELECT "ts" FROM "SlackMessage"
        WHERE "incidentId" = $1 AND "channelId" = $2 AND "customerId" IS NOT DISTINCT FROM $3::text AND "kind" = 'INCIDENT'
        ORDER BY "createdAt", "id" LIMIT 1`, [incidentId, channel, customerId]);
    return (r?.ts as string | undefined) ?? null;
  }

  /** The incident must belong to the same customer (or to none, for MSP-wide). A second record of the same key is a no-op: the first ts stays. */
  async recordSent(key: string, channel: string, ts: string, extra: Extra): Promise<void> {
    const rows = await this.sql.query(
      `INSERT INTO "SlackMessage"("id", "customerId", "incidentId", "channelId", "ts", "threadTs", "idempotencyKey", "kind", "text")
       SELECT $1, i."customerId", i."id", $2, $3, $4::text, $5, 'INCIDENT', ''
         FROM "Incident" i WHERE i."id" = $6 AND i."customerId" IS NOT DISTINCT FROM $7::text
       ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING "id"`,
      [newId('slm'), channel, ts, extra.threadTs ?? null, key, extra.incidentId, extra.customerId]);
    if (rows.length) return;
    if (await this.findByKey(key, extra.customerId)) return; // already recorded (a retry, or a second runner)
    throw new Error('slack record refused: no such incident for this customer');
  }
}

export class SqlEmailSentLookup implements SentMessageLookup {
  constructor(private readonly sql: SqlExecutor) {}

  async findByKey(key: string, customerId: string | null): Promise<string | null> {
    const [r] = await this.sql.query(
      `SELECT "providerMessageId" FROM "NotificationJob"
        WHERE "idempotencyKey" = $1 AND "customerId" IS NOT DISTINCT FROM $2::text AND "providerMessageId" IS NOT NULL LIMIT 1`, [key, customerId]);
    return (r?.providerMessageId as string | undefined) ?? null;
  }

  /**
   * Writes the MessageId on the job (first id wins). A key without a job (monitor / digest sends have no outbox row) matches nothing:
   * no error, and nothing to find later (the watcher keeps its own record).
   */
  async recordSent(key: string, _channel: string, id: string, extra: Extra): Promise<void> {
    await this.sql.query(
      `UPDATE "NotificationJob" SET "providerMessageId" = $3
        WHERE "idempotencyKey" = $1 AND "customerId" IS NOT DISTINCT FROM $2::text AND "incidentId" = $4 AND "providerMessageId" IS NULL`,
      [key, extra.customerId, id, extra.incidentId]);
  }
}
