/** Fakes for the sender adapter tests. No real network, no real AWS (D-66). */
import type { OutboundMessage } from '../../src/index.js';
import type { SentMessageLookup } from '../../src/senders/index.js';

// Built at runtime so no token-shaped literal sits in the repo (secret scanning).
export const TOKEN = ['xo', 'xb-1111111111-2222222222-', 'AbCdEfGhIjKlMnOpQrStUvWx'].join('');
export const NEW_TOKEN = ['xo', 'xb-3333333333-4444444444-', 'ZyXwVuTsRqPoNmLkJiHgFeDc'].join('');
export const EMAIL_ADDR = 'alice.kim@example.com';
export const ARN = 'arn:aws:secretsmanager:ap-northeast-2:111122223333:secret:alarmops/central/slack-bot-token-AbCdEf';

export const slackMsg = (o: Partial<OutboundMessage> = {}): OutboundMessage => ({
  idempotencyKey: 'job-1', kind: 'SLACK', channel: 'SLACK_BOT', to: 'C0123ABCD', incidentId: 'inc-1', customerId: 'cus-1',
  purpose: 'INITIAL', title: 'CPU high', severity: 'SEV-2' as OutboundMessage['severity'], text: 'CPU high on web-1', stepLabel: 'step 1', contactId: null, ...o,
});
export const emailMsg = (o: Partial<OutboundMessage> = {}): OutboundMessage => ({
  ...slackMsg(), kind: 'EMAIL', channel: 'EMAIL', to: EMAIL_ADDR, contactId: 'con-1', ...o,
});

export class MemoryLookup implements SentMessageLookup {
  byKey = new Map<string, string>();
  threads = new Map<string, string>();
  recorded: Array<{ key: string; channel: string; id: string; threadTs?: string | null }> = [];
  failRecord = false;
  failFind = false;
  seenCustomers: Array<string | null> = [];
  async findByKey(key: string, customerId: string | null): Promise<string | null> {
    this.seenCustomers.push(customerId);
    if (this.failFind) throw new Error(`db down ${TOKEN} ${EMAIL_ADDR}`);
    return this.byKey.get(key) ?? null;
  }
  async findThreadTs(incidentId: string, channel: string, customerId: string | null): Promise<string | null> {
    this.seenCustomers.push(customerId);
    return this.threads.get(`${incidentId}|${channel}`) ?? null;
  }
  async recordSent(key: string, channel: string, id: string, extra?: { threadTs?: string | null; incidentId?: string; customerId?: string | null }): Promise<void> {
    if (this.failRecord) throw new Error(`db down ${TOKEN} ${EMAIL_ADDR}`);
    this.byKey.set(key, id);
    this.recorded.push({ key, channel, id, threadTs: extra?.threadTs });
    if (extra?.incidentId && !extra.threadTs && !this.threads.has(`${extra.incidentId}|${channel}`)) this.threads.set(`${extra.incidentId}|${channel}`, id);
  }
}

export interface FetchCall { url: string; init: { method?: string; headers: Record<string, string>; body: string; signal?: AbortSignal } }
export type Reply = { status?: number; headers?: Record<string, string>; json?: unknown } | { throws: unknown } | { hang: true };

/** A scripted fetch. Replies are consumed in order; the last one repeats. */
export function fakeFetch(...replies: Reply[]) {
  const calls: FetchCall[] = [];
  const fn = (async (url: string, init: FetchCall['init']) => {
    calls.push({ url, init });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    if ('throws' in r) throw r.throws;
    if ('hang' in r) {
      return new Promise((_res, rej) => init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    }
    const status = r.status ?? 200;
    const body = JSON.stringify(r.json ?? {});
    return {
      status, ok: status >= 200 && status < 300,
      headers: { get: (k: string) => r.headers?.[k.toLowerCase()] ?? r.headers?.[k] ?? null },
      json: async () => JSON.parse(body), text: async () => body,
    };
  }) as unknown as typeof fetch;
  return { fn, calls };
}
export const slackOk = (ts: string): Reply => ({ json: { ok: true, ts, channel: 'C0123ABCD' } });
export const slackErr = (error: string): Reply => ({ json: { ok: false, error } });

/** Token source that hands out tokens in order and counts forced refreshes. */
export function fakeTokens(...tokens: Array<string | null>) {
  let i = 0; let refreshes = 0;
  const self = {
    get refreshes() { return refreshes; },
    /** When true a forced refresh is held back by the loader's 30 s window: same token, `throttled`. */
    throttle: false,
    /** Throttled refresh that nevertheless hands back a newer token (another job already refreshed). */
    throttledToken: null as string | null,
    /** Forced refresh fails with this reason. */
    refreshFails: null as 'PROVIDER_ERROR' | 'NOT_CONFIGURED' | null,
    source: {
      async get(opts?: { forceRefresh?: boolean }) {
        if (opts?.forceRefresh && self.refreshFails) return { ok: false, reason: self.refreshFails } as const;
        if (opts?.forceRefresh && self.throttle) { const v = self.throttledToken ?? tokens[i]; return v ? ({ ok: true, token: v, throttled: true } as const) : ({ ok: false, reason: 'NOT_CONFIGURED' } as const); }
        if (opts?.forceRefresh) { refreshes++; i = Math.min(i + 1, tokens.length - 1); }
        const v = tokens[i] ?? null;
        return v ? ({ ok: true, token: v } as const) : ({ ok: false, reason: 'NOT_CONFIGURED' } as const);
      },
    },
  };
  return self;
}

export type SesReply = { MessageId: string } | { error: { name: string; message?: string; status?: number } } | { hang: true };
/** Scripted SESv2 client. Last reply repeats. */
export function fakeSes(...replies: SesReply[]) {
  const inputs: any[] = [];
  const client = {
    async send(cmd: { input: any }, opts?: { abortSignal?: AbortSignal }): Promise<{ MessageId?: string }> {
      inputs.push(cmd.input);
      const r = replies[Math.min(inputs.length - 1, replies.length - 1)]!;
      if ('hang' in r) return new Promise<never>((_a, rej) => opts?.abortSignal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
      if ('error' in r) throw Object.assign(new Error(r.error.message ?? r.error.name), { name: r.error.name, $metadata: { httpStatusCode: r.error.status ?? 400 } });
      return { MessageId: r.MessageId };
    },
  };
  return { client, inputs };
}

export const FROM = 'alerts@example.org';
export const IDENTITY = 'arn:aws:ses:ap-northeast-2:111122223333:identity/example.org';

import { inspect } from 'node:util';
/** Everything written to the spied console methods, with Error objects expanded (JSON.stringify shows them as {}). */
export const inspectCalls = (spies: Array<{ mock: { calls: unknown[][] } }>): string =>
  spies.flatMap((s) => s.mock.calls).map((c) => c.map((a) => inspect(a, { depth: 6, showHidden: true })).join(' ')).join('\n');
