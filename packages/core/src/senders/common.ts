/**
 * Shared pieces of the Slack and SES adapters (D-66, API-CONTRACT §5.1).
 * Nothing here logs a secret, an address or a raw provider/SDK error.
 */
import { SEND_TIMEOUT_MS } from '../limits.js';
import { sanitizeProviderError, type OutboundMessage, type SendResult } from '../notify.js';

/** The adapters' own network timeout. Stays below SEND_TIMEOUT_MS (the tick abandons the call at that point). */
export const ADAPTER_TIMEOUT_MS = Math.min(8_000, SEND_TIMEOUT_MS - 1_000);

/**
 * Port: the adapter's own (key -> provider message id) record, because neither Slack nor SES has a server-side
 * idempotency key. Slack: `SlackMessage.idempotencyKey` -> ts. SES: the job's `providerMessageId`.
 * Every call carries the job's customerId so the store can add its tenant condition. A null customerId is NOT
 * "no condition": the store must filter `customerId IS NULL` (MSP-wide rows), never widen to every customer.
 */
export interface SentMessageLookup {
  /** The provider message id (Slack ts / SES MessageId) already sent for this key, or null. */
  findByKey(key: string, customerId: string | null): Promise<string | null>;
  /** Slack only: the ts of the first message of this incident in this channel (the thread parent), or null. */
  findThreadTs?(incidentId: string, channel: string, customerId: string | null): Promise<string | null>;
  /** Called after a successful send. A failure here must not turn a delivered message into a failure. */
  recordSent(key: string, channel: string, id: string, extra: { threadTs?: string | null; incidentId: string; customerId: string | null }): Promise<void>;
}

/** A failed SendResult plus what the port has no field for. */
export type AdapterFailure = Extract<SendResult, { ok: false }> & { retryAfterSec?: number };

export function failure(code: NonNullable<AdapterFailure['code']>, retryable: boolean, text: string, retryAfterSec?: number): AdapterFailure {
  const f: AdapterFailure = { ok: false, error: sanitizeProviderError(text), retryable, code };
  if (retryAfterSec !== undefined) f.retryAfterSec = retryAfterSec;
  return f;
}

/** SMS and voice are not sent by these adapters (D-66, D-44): calling them is a programming error. */
export function assertLane(msg: Pick<OutboundMessage, 'channel'>, allowed: readonly OutboundMessage['channel'][], adapter: string): void {
  if (msg.channel === 'SMS' || msg.channel === 'VOICE') throw new Error(`${adapter}: ${msg.channel} lane is not supported`);
  if (!allowed.includes(msg.channel)) throw new Error(`${adapter}: channel ${msg.channel} is not handled by this adapter`);
}

/** The only console output of the adapters: a fixed event name and sanitised text, never an object from the SDK. */
export function warn(event: string, detail?: string): void {
  console.warn(`[senders] ${event}${detail ? ` ${sanitizeProviderError(detail).slice(0, 120)}` : ''}`);
}

/** Runs `fn` with an AbortSignal and gives up after `ms` even when `fn` ignores the signal. Resolves 'timeout' then. */
export async function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<{ value: T } | 'timeout'> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((res) => { timer = setTimeout(() => { ctl.abort(); res('timeout'); }, ms); });
  try {
    const p = fn(ctl.signal).then((value) => ({ value }), (e: unknown) => { if (ctl.signal.aborted) return 'timeout' as const; throw e; });
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Per-key promise chain: calls with the same key run one after another; a failure does not break the chain. */
export class KeyedSerializer {
  private tails = new Map<string, Promise<unknown>>();
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => { if (this.tails.get(key) === tail) this.tails.delete(key); });
    return next;
  }
}

/**
 * Provider error names we may write down. `sanitizeProviderError` masks any 24+ character name, so a listed name is
 * turned into a fixed snake label instead; a name outside the list is never copied (only "error" + HTTP status).
 */
const KNOWN_ERROR_NAMES = new Set([
  // Secrets Manager
  'ResourceNotFoundException', 'AccessDeniedException', 'InvalidRequestException', 'InvalidParameterException', 'DecryptionFailure',
  'UnrecognizedClientException', 'InternalServiceError', 'InternalServiceErrorException',
  // SES v2
  'TooManyRequestsException', 'ThrottlingException', 'Throttling', 'LimitExceededException', 'SendingPausedException',
  'AccountSuspendedException', 'MailFromDomainNotVerifiedException', 'NotFoundException', 'MessageRejected', 'BadRequestException',
  'InternalFailure', 'TimeoutError',
]);
/** Labels must stay under 24 characters, or `sanitizeProviderError` would mask them too. */
const LABEL_OVERRIDES: Record<string, string> = { MailFromDomainNotVerifiedException: 'mail_from_unverified' };
const toSnake = (n: string): string => n.replace(/Exception$/, '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/** `resource_not_found`-style label for a listed name; otherwise `error` (+ ` http <status>` when there is one). */
export function errorLabel(name: unknown, status?: number): string {
  if (typeof name === 'string' && KNOWN_ERROR_NAMES.has(name)) return LABEL_OVERRIDES[name] ?? toSnake(name);
  return status && status > 0 ? `error http ${status}` : 'error';
}
