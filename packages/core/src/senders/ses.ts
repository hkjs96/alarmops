/**
 * SES e-mail adapter (D-52, D-66): `@aws-sdk/client-sesv2` SendEmail, Seoul, IAM only. From and identity ARN come
 * from config and are fixed; one job = one recipient. The recipient address never appears in a log or error text.
 */
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { NotificationSender, OutboundMessage, SendResult } from '../notify.js';
import { ADAPTER_TIMEOUT_MS, assertLane, failure, warn, withTimeout, type SentMessageLookup } from './common.js';

export const SES_REGION = 'ap-northeast-2';

export interface SesClientLike {
  send(cmd: { input: unknown }, opts?: { abortSignal?: AbortSignal }): Promise<{ MessageId?: string }>;
}

export function createSesClient(region = SES_REGION): SesClientLike {
  return new SESv2Client({ region }) as unknown as SesClientLike;
}

export interface SesSenderConfig {
  client?: SesClientLike;
  /** SES_FROM_ADDRESS */
  fromAddress: string | undefined;
  /** SES_IDENTITY_ARN */
  identityArn: string | undefined;
  lookup: SentMessageLookup;
  timeoutMs?: number;
}

const THROTTLE = new Set(['TooManyRequestsException', 'ThrottlingException', 'Throttling', 'LimitExceededException']);
const NOT_CONFIGURED = new Set(['AccessDeniedException', 'AccountSuspendedException', 'SendingPausedException', 'MailFromDomainNotVerifiedException', 'NotFoundException', 'UnrecognizedClientException']);
const subjectOf = (msg: OutboundMessage): string => `[${msg.severity}] ${msg.title}`.replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, 200);

export function createSesSender(cfg: SesSenderConfig): NotificationSender {
  let client = cfg.client;
  const timeoutMs = cfg.timeoutMs ?? ADAPTER_TIMEOUT_MS;

  return {
    async send(msg: OutboundMessage): Promise<SendResult> {
      assertLane(msg, ['EMAIL'], 'ses');
      if (!cfg.fromAddress || !cfg.identityArn) return failure('NOT_CONFIGURED', false, 'ses not configured');
      const customerId = msg.customerId ?? null;
      try {
        const existing = await cfg.lookup.findByKey(msg.idempotencyKey, customerId);
        if (existing) return { ok: true, providerMessageId: existing };
      } catch {
        warn('ses.lookup_failed');
        return failure('PROVIDER_ERROR', true, 'ses idempotency lookup failed');
      }
      client ??= createSesClient();
      const c = client;
      const input = {
        FromEmailAddress: cfg.fromAddress,
        FromEmailAddressIdentityArn: cfg.identityArn,
        Destination: { ToAddresses: [msg.to] },
        Content: { Simple: { Subject: { Data: subjectOf(msg), Charset: 'UTF-8' }, Body: { Text: { Data: msg.text, Charset: 'UTF-8' } } } },
      };
      let out: Awaited<ReturnType<typeof withTimeout<{ MessageId?: string }>>>;
      try {
        out = await withTimeout(timeoutMs, (abortSignal) => c.send(new SendEmailCommand(input), { abortSignal }));
      } catch (e) {
        // Only the error NAME and HTTP status are read; the message can carry the recipient address.
        const name = typeof (e as { name?: unknown })?.name === 'string' && /^[A-Za-z]{1,60}$/.test((e as { name: string }).name) ? (e as { name: string }).name : 'Error';
        const status = Number((e as { $metadata?: { httpStatusCode?: unknown } })?.$metadata?.httpStatusCode) || 0;
        if (THROTTLE.has(name) || status === 429) return failure('RATE_LIMITED', true, `ses ${name}`);
        if (NOT_CONFIGURED.has(name) || status === 403) return failure('NOT_CONFIGURED', false, `ses ${name}`);
        if (name === 'MessageRejected') return failure('PROVIDER_REJECTED', false, 'ses MessageRejected');
        if (status >= 500 || status === 0) return failure('PROVIDER_ERROR', true, `ses ${name}`);
        return failure('PROVIDER_REJECTED', false, `ses ${name}`);
      }
      if (out === 'timeout') return failure('TIMEOUT', true, 'ses timeout');
      const id = out.value.MessageId;
      if (!id) return failure('PROVIDER_ERROR', true, 'ses response without MessageId');
      try {
        await cfg.lookup.recordSent(msg.idempotencyKey, 'EMAIL', id, { incidentId: msg.incidentId, customerId });
      } catch {
        warn('ses.record_failed');
      }
      return { ok: true, providerMessageId: id };
    },
  };
}
