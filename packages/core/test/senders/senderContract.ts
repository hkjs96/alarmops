/**
 * One scenario suite every NotificationSender must pass (port requirements, API-CONTRACT §5 "발송 포트").
 * FakeSender and both real adapters run it; adapters are driven through a scripted provider.
 */
import { describe, expect, it } from 'vitest';
import { sanitizeProviderError, type NotificationSender, type OutboundMessage } from '../../src/index.js';

export interface SenderRig {
  sender: NotificationSender;
  msg: (o?: Partial<OutboundMessage>) => OutboundMessage;
  /** The next provider call succeeds. */
  willSucceed(): void;
  /** The next provider call fails; retryable or not. */
  willFail(retryable: boolean): void;
  /** Provider calls actually made. */
  providerCalls(): number;
  /** The adapter dedups by key itself (FakeSender does not; adapters do through the lookup port). */
  dedupsByKey: boolean;
}

export function senderContractSuite(name: string, make: () => SenderRig): void {
  describe(`sender contract: ${name}`, () => {
    it('success returns ok with a providerMessageId', async () => {
      const r = make(); r.willSucceed();
      const res = await r.sender.send(r.msg());
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.providerMessageId).toBeTruthy();
    });
    it('a retryable failure is a result, not an exception', async () => {
      const r = make(); r.willFail(true);
      expect(await r.sender.send(r.msg())).toMatchObject({ ok: false, retryable: true });
    });
    it('a permanent failure is a result, not an exception', async () => {
      const r = make(); r.willFail(false);
      expect(await r.sender.send(r.msg())).toMatchObject({ ok: false, retryable: false });
    });
    it('failure text carries no secret, address or token (already masked, <= 300 chars)', async () => {
      for (const retryable of [true, false]) {
        const r = make(); r.willFail(retryable);
        const res = await r.sender.send(r.msg());
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.error).not.toMatch(/xox[a-z]-/i);
          expect(res.error).not.toContain('@');
          expect(sanitizeProviderError(res.error)).toBe(res.error);
          expect(res.error.length).toBeLessThanOrEqual(300);
        }
      }
    });
    it('tolerates LANE_CONCURRENCY (5) calls in flight, each settles', async () => {
      const r = make(); for (let i = 0; i < 5; i++) r.willSucceed();
      const out = await Promise.all([1, 2, 3, 4, 5].map((i) => r.sender.send(r.msg({ idempotencyKey: `k-${i}` }))));
      expect(out.every((x) => x.ok)).toBe(true);
      expect(new Set(out.map((x) => (x.ok ? x.providerMessageId : ''))).size).toBe(5);
    });
    it('same idempotencyKey twice: the provider is not asked twice (adapters)', async () => {
      const r = make();
      if (!r.dedupsByKey) return;
      r.willSucceed(); r.willSucceed();
      const a = await r.sender.send(r.msg());
      const b = await r.sender.send(r.msg());
      expect(a).toEqual(b);
      expect(r.providerCalls()).toBe(1);
    });
  });
}
