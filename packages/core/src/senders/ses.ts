/**
 * SES e-mail adapter (D-52, D-66): `@aws-sdk/client-sesv2` SendEmail, Seoul, IAM only. From and identity ARN come
 * from config and are fixed; one job = one recipient. The recipient address never appears in a log or error text.
 */
import { SESv2Client, SendEmailCommand, type SESv2ClientConfig } from '@aws-sdk/client-sesv2';
import type { NotificationSender, OutboundMessage, SendResult } from '../notify.js';
import { ADAPTER_TIMEOUT_MS, KeyedSerializer, assertLane, errorLabel, failure, warn, withTimeout, type SentMessageLookup } from './common.js';

export const SES_REGION = 'ap-northeast-2';

export interface SesClientLike {
  send(cmd: { input: unknown }, opts?: { abortSignal?: AbortSignal }): Promise<{ MessageId?: string }>;
}

/** `credentials`: the caller's provider (the console passes the Vercel OIDC one); without it the SDK's default chain. */
export function createSesClient(region = SES_REGION, credentials?: SESv2ClientConfig['credentials']): SesClientLike {
  return new SESv2Client({ region, ...(credentials ? { credentials } : {}) }) as unknown as SesClientLike;
}

export interface SesSenderConfig {
  client?: SesClientLike;
  /** Used when `client` is not given. */
  credentials?: SESv2ClientConfig['credentials'];
  /** SES_FROM_ADDRESS */
  fromAddress: string | undefined;
  /** SES_IDENTITY_ARN */
  identityArn: string | undefined;
  lookup: SentMessageLookup;
  timeoutMs?: number;
}

const THROTTLE = new Set(['TooManyRequestsException', 'ThrottlingException', 'Throttling', 'LimitExceededException']);
/** SES account state (paused / suspended) is not our configuration and can clear: retry. */
const ACCOUNT_STATE = new Set(['SendingPausedException', 'AccountSuspendedException']);
const NOT_CONFIGURED = new Set(['AccessDeniedException', 'MailFromDomainNotVerifiedException', 'NotFoundException', 'UnrecognizedClientException']);
/** Exactly one plain address: no whitespace, list separators, angle brackets, quotes, CR/LF; at most 254 characters. */
const SINGLE_ADDRESS = /^[^\s,;<>@"()[\]\\]{1,64}@[^\s,;<>@"()[\]\\]{1,255}$/;
export const isSingleAddress = (a: unknown): a is string => typeof a === 'string' && a.length <= 254 && SINGLE_ADDRESS.test(a);
const subjectOf = (msg: OutboundMessage): string => `[${msg.severity}] ${msg.title}`.replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, 200);

export function createSesSender(cfg: SesSenderConfig): NotificationSender {
  const queues = new KeyedSerializer();
  let client = cfg.client;
  const timeoutMs = cfg.timeoutMs ?? ADAPTER_TIMEOUT_MS;

  return {
    async send(msg: OutboundMessage): Promise<SendResult> {
      assertLane(msg, ['EMAIL'], 'ses');
      if (!cfg.fromAddress || !cfg.identityArn) return failure('NOT_CONFIGURED', false, 'ses not configured');
      if (!isSingleAddress(msg.to)) return failure('INVALID_DESTINATION', false, 'ses invalid recipient');
      // Same key in flight twice (a second runner after the lease): one after the other, so the second finds the record.
      return queues.run(msg.idempotencyKey, () => sendOne(msg));
    },
  };

  async function sendOne(msg: OutboundMessage): Promise<SendResult> {
      const customerId = msg.customerId ?? null;
      try {
        const existing = await cfg.lookup.findByKey(msg.idempotencyKey, customerId);
        if (existing) return { ok: true, providerMessageId: existing };
      } catch {
        warn('ses.lookup_failed');
        return failure('PROVIDER_ERROR', true, 'ses idempotency lookup failed');
      }
      client ??= createSesClient(SES_REGION, cfg.credentials);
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
        // Only a listed error NAME (as a label) and the HTTP status are read; the message can carry the recipient address.
        const name = (e as { name?: unknown })?.name;
        const status = Number((e as { $metadata?: { httpStatusCode?: unknown } })?.$metadata?.httpStatusCode) || 0;
        const n = typeof name === 'string' ? name : '';
        const text = `ses ${errorLabel(name, status)}`;
        if (ACCOUNT_STATE.has(n)) return failure('PROVIDER_ERROR', true, text);
        if (THROTTLE.has(n) || status === 429) return failure('RATE_LIMITED', true, text);
        if (NOT_CONFIGURED.has(n) || status === 403) return failure('NOT_CONFIGURED', false, text);
        if (n === 'MessageRejected') return failure('PROVIDER_REJECTED', false, text);
        if (status >= 500 || status === 0) return failure('PROVIDER_ERROR', true, text);
        return failure('PROVIDER_REJECTED', false, text);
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
  }
}
