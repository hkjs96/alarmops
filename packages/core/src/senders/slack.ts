/**
 * Slack bot adapter (D-66, API-CONTRACT §5.1): `chat.postMessage` through an injected fetch.
 * - no in-adapter retries (the job's own backoff table does that); the only second call is the one after a token refresh
 * - idempotency through the SentMessageLookup port (Slack has no server-side key)
 * - one call at a time per channel (Slack allows about 1 message a second per channel)
 */
import type { NotificationSender, OutboundMessage, SendResult } from '../notify.js';
import { ADAPTER_TIMEOUT_MS, KeyedSerializer, assertLane, failure, warn, withTimeout, type AdapterFailure, type SentMessageLookup } from './common.js';
import type { TokenSource } from './secret.js';

export const SLACK_POST_URL = 'https://slack.com/api/chat.postMessage';

/** The ONE place the Authorization header is built. */
function authHeader(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

/** Slack control characters (mrkdwn rule): `&`, `<`, `>` become entities, so `<!channel>` / `<@U…>` print as text and never notify. */
export function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const NOT_CONFIGURED_CODES = new Set(['invalid_auth', 'token_revoked']);
const INVALID_DESTINATION_CODES = new Set(['channel_not_found', 'not_in_channel', 'is_archived']);
const TRANSIENT_CODES = new Set(['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout']);
const ACCOUNT_CODES = new Set(['account_inactive', 'not_authed', 'missing_scope']);

export interface SlackSenderConfig {
  tokens: TokenSource;
  fetch: typeof fetch;
  lookup: SentMessageLookup;
  /** Default: below SEND_TIMEOUT_MS. */
  timeoutMs?: number;
}

type Attempt = { kind: 'ok'; ts: string } | { kind: 'fail'; result: AdapterFailure } | { kind: 'auth' };

export function createSlackSender(cfg: SlackSenderConfig): NotificationSender {
  const queues = new KeyedSerializer();
  const timeoutMs = cfg.timeoutMs ?? ADAPTER_TIMEOUT_MS;

  async function post(token: string, payload: Record<string, unknown>): Promise<Attempt> {
    let res: Awaited<ReturnType<typeof withTimeout<Response>>>;
    try {
      res = await withTimeout(timeoutMs, (signal) => cfg.fetch(SLACK_POST_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...authHeader(token) },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal,
      }));
    } catch {
      return { kind: 'fail', result: failure('PROVIDER_ERROR', true, 'slack network error') };
    }
    if (res === 'timeout') return { kind: 'fail', result: failure('TIMEOUT', true, 'slack timeout') };
    const r = res.value;
    if (r.status === 429) {
      const ra = Number.parseInt(r.headers.get('retry-after') ?? '', 10);
      const sec = Number.isFinite(ra) && ra >= 0 ? Math.min(ra, 3600) : undefined;
      return { kind: 'fail', result: failure('RATE_LIMITED', true, `slack rate limited${sec !== undefined ? ` retry-after ${sec}s` : ''}`, sec) };
    }
    if (r.status >= 500) return { kind: 'fail', result: failure('PROVIDER_ERROR', true, `slack http ${r.status}`) };
    let json: unknown;
    try { json = await r.json(); } catch { return { kind: 'fail', result: failure('PROVIDER_ERROR', true, 'slack bad response') }; }
    if (r.status >= 400 && (r.status === 401 || r.status === 403)) return { kind: 'auth' };
    if (r.status >= 400) return { kind: 'fail', result: failure('PROVIDER_REJECTED', false, `slack http ${r.status}`) };
    const j = (json && typeof json === 'object' ? json : {}) as { ok?: unknown; error?: unknown; ts?: unknown };
    if (j.ok === true && typeof j.ts === 'string' && j.ts) return { kind: 'ok', ts: j.ts };
    if (j.ok !== false || typeof j.error !== 'string') return { kind: 'fail', result: failure('PROVIDER_ERROR', true, 'slack unexpected response') };
    // Only Slack's short machine code is kept; anything else in the body is dropped.
    const code = /^[a-z0-9_]{1,60}$/.test(j.error) ? j.error : 'unknown_error';
    if (NOT_CONFIGURED_CODES.has(code)) return { kind: 'auth' };
    if (INVALID_DESTINATION_CODES.has(code)) return { kind: 'fail', result: failure('INVALID_DESTINATION', false, `slack ${code}`) };
    if (code === 'ratelimited' || code === 'rate_limited') return { kind: 'fail', result: failure('RATE_LIMITED', true, 'slack rate limited') };
    if (TRANSIENT_CODES.has(code)) return { kind: 'fail', result: failure('PROVIDER_ERROR', true, `slack ${code}`) };
    if (ACCOUNT_CODES.has(code)) return { kind: 'fail', result: failure('NOT_CONFIGURED', false, `slack ${code}`) };
    return { kind: 'fail', result: failure('PROVIDER_REJECTED', false, `slack ${code}`) };
  }

  async function sendOne(msg: OutboundMessage): Promise<SendResult> {
    const customerId = msg.customerId ?? null;
    let existing: string | null;
    let threadTs: string | null = null;
    try {
      existing = await cfg.lookup.findByKey(msg.idempotencyKey, customerId);
      const threaded = msg.purpose === 'RENOTIFY' || (msg.purpose as string) === 'RESOLVED';
      if (!existing && threaded && cfg.lookup.findThreadTs) threadTs = await cfg.lookup.findThreadTs(msg.incidentId, msg.to, customerId);
    } catch {
      // Cannot tell whether it was sent: do not risk a duplicate, let the job retry.
      warn('slack.lookup_failed');
      return failure('PROVIDER_ERROR', true, 'slack idempotency lookup failed');
    }
    if (existing) return { ok: true, providerMessageId: existing };

    const tok = await cfg.tokens.get();
    if (!tok.ok) return tok.reason === 'NOT_CONFIGURED' ? failure('NOT_CONFIGURED', false, 'slack token not configured') : failure('PROVIDER_ERROR', true, 'slack token unavailable');
    const payload: Record<string, unknown> = { channel: msg.to, text: escapeMrkdwn(msg.text), unfurl_links: false, unfurl_media: false };
    if (threadTs) payload.thread_ts = threadTs;

    let attempt = await post(tok.token, payload);
    if (attempt.kind === 'auth') {
      // One refresh: the secret may have been rotated. A second call only if the token really changed.
      const fresh = await cfg.tokens.get({ forceRefresh: true });
      // Order matters: a newer token (even from a throttled read: another job already refreshed) is used at once.
      if (fresh.ok && fresh.token !== tok.token) attempt = await post(fresh.token, payload);
      // Same token and the loader held the re-read back (30 s window): a just-replaced token may not be visible yet. Not permanent.
      else if (fresh.ok && fresh.throttled) return failure('PROVIDER_ERROR', true, 'slack auth rejected, token refresh throttled');
      // The re-read itself failed transiently: retry the job. NOT_CONFIGURED stays permanent.
      else if (!fresh.ok && fresh.reason === 'PROVIDER_ERROR') return failure('PROVIDER_ERROR', true, 'slack token refresh failed');
      if (attempt.kind === 'auth') return failure('NOT_CONFIGURED', false, 'slack auth rejected');
    }
    if (attempt.kind === 'fail') return attempt.result;
    if (attempt.kind !== 'ok') return failure('PROVIDER_ERROR', true, 'slack unexpected state');

    try {
      await cfg.lookup.recordSent(msg.idempotencyKey, msg.to, attempt.ts, { threadTs: threadTs ?? undefined, incidentId: msg.incidentId, customerId });
    } catch {
      // Delivered; losing the record only reopens the known gap (sent, then crashed before recording).
      warn('slack.record_failed');
    }
    return { ok: true, providerMessageId: attempt.ts };
  }

  return {
    async send(msg: OutboundMessage): Promise<SendResult> {
      if ((msg.channel as string) === 'SLACK_WEBHOOK') return failure('NOT_CONFIGURED', false, 'slack webhook channel is retired');
      assertLane(msg, ['SLACK_BOT', 'SLACK_DM'], 'slack');
      return queues.run(msg.to, () => sendOne(msg));
    },
  };
}
