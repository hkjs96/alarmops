/**
 * #338: events of accounts the central side does not accept are rejected, not queued.
 * Expected values come from the criteria of the issue, not from the implementation:
 *   unmapped -> account_unmapped (customerId null); disabled -> account_disabled; purged -> account_purged (wins over disabled);
 *   TERMINATED customer's disabled/purged account -> D-43 residual only, no rejection row;
 *   same account + same reason again within 1 hour -> no new row, metric and warning log still count;
 *   metric dimensions: source and reason only (no account id); the warning log carries the account id.
 *
 * Interface these tests assume (the implementation must provide it):
 *   AccountCustomerCache(lookup: (awsAccountId) => Promise<AccountInfo | null>).get() -> AccountInfo | null
 *   AccountInfo = { customerId: string; disabled: boolean; purged: boolean }
 *   SourceRepository.accountInfo(awsAccountId) -> AccountInfo | null   (same shape; contract tests below)
 */
import { describe, expect, it } from 'vitest';
import type { CloudWatchEventBridgeEvent } from '@alarmops/core';
import { AccountCustomerCache } from '../src/accountCache.js';
import { makeEventBridgeHandler } from '../src/eventbridge.js';
import { coreFixture, FakeQueue } from './helpers.js';

type Info = { customerId: string; disabled: boolean; purged: boolean };
const OK = '123456789012';
const DIS = '210000000001';
const PUR = '210000000002';
const BOTH = '210000000003';
const UNM = '999999999999';
const infos: Record<string, Info> = {
  [OK]: { customerId: 'cus_1', disabled: false, purged: false },
  [DIS]: { customerId: 'cus_1', disabled: true, purged: false },
  [PUR]: { customerId: 'cus_1', disabled: false, purged: true },
  [BOTH]: { customerId: 'cus_1', disabled: true, purged: true },
};
const ev = (account: string, id = 'e1'): CloudWatchEventBridgeEvent => ({ ...coreFixture<CloudWatchEventBridgeEvent>('cloudwatch-managed.json'), account, id });

function setup(opts: { status?: 'ACTIVE' | 'SUSPENDED' | 'TERMINATED'; statusFails?: boolean; recordFails?: boolean; start?: Date } = {}) {
  const queue = new FakeQueue();
  const rejections: any[] = [];
  const residuals: any[] = [];
  const logs: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = [];
  const metrics: Array<{ name: string; dims: Record<string, string> }> = [];
  let statusCalls = 0;
  let nowMs = (opts.start ?? new Date('2026-11-09T03:00:00Z')).getTime();
  const sources = {
    customerStatus: async () => { statusCalls++; if (opts.statusFails) throw new Error('db slow'); return opts.status ?? 'ACTIVE'; },
    recordResidual: async (r: any) => { residuals.push(r); },
    recordRejection: async (r: any) => { if (opts.recordFails) throw new Error('insert failed'); rejections.push(r); },
  } as any;
  const handler = makeEventBridgeHandler({
    accounts: new AccountCustomerCache(async (a: string) => infos[a] ?? null) as any, queue, sources,
    now: () => new Date(nowMs),
    log: (level, msg, data) => logs.push({ level, msg, data }),
    metric: (name, dims) => metrics.push({ name, dims }),
  });
  return { handler, queue, rejections, residuals, logs, metrics, calls: () => statusCalls, advance: (ms: number) => { nowMs += ms; } };
}

describe('ingest rejects events of accounts it does not accept (#338)', () => {
  it('an account without a CloudAccount row: not queued, one IngestRejection (CLOUDWATCH, account_unmapped, customerId null), customerStatus not called', async () => {
    const t = setup();
    expect(await t.handler(ev(UNM))).toEqual({ queued: 0 });
    expect(t.queue.sent).toEqual([]);
    expect(t.rejections).toHaveLength(1);
    expect(t.rejections[0]).toMatchObject({ kind: 'CLOUDWATCH', reason: 'account_unmapped', awsAccountId: UNM });
    expect(t.rejections[0].customerId ?? null).toBeNull();
    expect(t.calls()).toBe(0);
    expect(t.residuals).toEqual([]);
  });

  for (const status of ['ACTIVE', 'SUSPENDED'] as const) {
    it(`${status} customer: disabled -> account_disabled, purged -> account_purged, both -> account_purged; nothing queued, no residual`, async () => {
      const t = setup({ status });
      for (const [acct, reason] of [[DIS, 'account_disabled'], [PUR, 'account_purged'], [BOTH, 'account_purged']] as const) {
        t.rejections.length = 0;
        expect(await t.handler(ev(acct))).toEqual({ queued: 0 });
        expect(t.rejections).toHaveLength(1);
        expect(t.rejections[0]).toMatchObject({ kind: 'CLOUDWATCH', reason, awsAccountId: acct });
      }
      expect(t.queue.sent).toEqual([]);
      expect(t.residuals).toEqual([]);
    });
  }

  it('TERMINATED customer: disabled or purged account events are counted as aws:{account} residual (D-43), no rejection row, not queued', async () => {
    const t = setup({ status: 'TERMINATED' });
    expect(await t.handler(ev(DIS))).toEqual({ queued: 0 });
    expect(await t.handler(ev(PUR, 'e2'))).toEqual({ queued: 0 });
    expect(t.rejections).toEqual([]);
    expect(t.queue.sent).toEqual([]);
    expect(t.residuals).toHaveLength(2);
    expect(t.residuals[0]).toMatchObject({ customerId: 'cus_1', sourceKey: `aws:${DIS}`, count: 1 });
    expect(t.residuals[1]).toMatchObject({ customerId: 'cus_1', sourceKey: `aws:${PUR}`, count: 1 });
  });

  it('status lookup failure: disabled/purged events are rejected (customer_status_lookup_failed warned), a normal account event is queued', async () => {
    const t = setup({ statusFails: true });
    expect(await t.handler(ev(DIS))).toEqual({ queued: 0 });
    expect(await t.handler(ev(PUR, 'e2'))).toEqual({ queued: 0 });
    expect(t.rejections.map((r) => r.reason)).toEqual(['account_disabled', 'account_purged']);
    expect(t.logs.some((l) => l.level === 'warn' && l.msg === 'customer_status_lookup_failed')).toBe(true);
    t.logs.length = 0;
    expect(await t.handler(ev(OK, 'e3'))).toEqual({ queued: 1 });
    expect(t.queue.sent).toHaveLength(1);
    expect(t.logs.some((l) => l.msg === 'customer_status_lookup_failed')).toBe(true);
  });

  it('the same account rejected again within 1 hour: IngestRejection count stays, metric and warning log still grow; after 1 hour a new row is written', async () => {
    const t = setup();
    await t.handler(ev(DIS, 'a'));
    t.advance(30 * 60_000);
    await t.handler(ev(DIS, 'b'));
    t.advance(29 * 60_000);
    await t.handler(ev(DIS, 'c'));
    expect(t.rejections).toHaveLength(1);
    expect(t.metrics.filter((m) => m.name === 'IngestAccountRejected')).toHaveLength(3);
    expect(t.logs.filter((l) => l.level === 'warn' && l.msg === 'ingest.account_rejected')).toHaveLength(3);
    t.advance(2 * 60_000); // 61 min after the first record
    await t.handler(ev(DIS, 'd'));
    expect(t.rejections).toHaveLength(2);
    expect(t.metrics.filter((m) => m.name === 'IngestAccountRejected')).toHaveLength(4);
  });

  it('metric dimensions are exactly source and reason (no account id); the warning log carries the account id', async () => {
    const t = setup();
    await t.handler(ev(DIS));
    const m = t.metrics.filter((x) => x.name === 'IngestAccountRejected');
    expect(m).toHaveLength(1);
    expect(Object.keys(m[0]!.dims).sort()).toEqual(['reason', 'source']);
    expect(m[0]!.dims).toEqual({ source: 'CLOUDWATCH', reason: 'account_disabled' });
    expect(JSON.stringify(m[0])).not.toContain(DIS);
    const l = t.logs.find((x) => x.msg === 'ingest.account_rejected')!;
    expect(l.level).toBe('warn');
    expect(JSON.stringify(l.data)).toContain(DIS);
  });

  it('recordRejection failing does not throw: queued 0 and ingest.rejection_record_failed warned', async () => {
    const t = setup({ recordFails: true });
    await expect(t.handler(ev(UNM))).resolves.toEqual({ queued: 0 });
    expect(t.queue.sent).toEqual([]);
    expect(t.logs.some((l) => l.level === 'warn' && l.msg === 'ingest.rejection_record_failed')).toBe(true);
  });

  it('#376: after a recordRejection failure, no INSERT retry for 1 minute; one retry after; success starts the 1 hour window', async () => {
    let calls = 0;
    let failing = true;
    let nowMs = new Date('2026-11-09T03:00:00Z').getTime();
    const sources = { customerStatus: async () => 'ACTIVE', recordResidual: async () => {}, recordRejection: async () => { calls++; if (failing) throw new Error('slow'); } } as any;
    const handler = makeEventBridgeHandler({ accounts: new AccountCustomerCache(async () => null) as any, queue: new FakeQueue(), sources, now: () => new Date(nowMs) });
    for (let i = 0; i < 5; i++) { await handler(ev(UNM, `e${i}`)); nowMs += 5_000; } // 25 s, all rejected
    expect(calls).toBe(1);
    nowMs += 40_000; // 65 s after the failure
    await handler(ev(UNM, 'late'));
    expect(calls).toBe(2);
    failing = false;
    nowMs += 61_000;
    await handler(ev(UNM, 'ok'));
    expect(calls).toBe(3);
    await handler(ev(UNM, 'again'));
    expect(calls).toBe(3); // 1 hour window after success
  });

  it('a normal account of an ACTIVE or SUSPENDED customer is queued once as before', async () => {
    for (const status of ['ACTIVE', 'SUSPENDED'] as const) {
      const t = setup({ status });
      expect(await t.handler(ev(OK))).toEqual({ queued: 1 });
      expect(t.queue.sent).toHaveLength(1);
      expect(t.queue.sent[0]!.attributes).toEqual({ customerId: 'cus_1', source: 'CLOUDWATCH' });
      expect(t.rejections).toEqual([]);
    }
  });
});

describe('account cache keeps customerId and disabled/purged together (#338)', () => {
  it('TTL 5 min for the whole state; on lookup failure the previous state is returned; an empty entry rethrows', async () => {
    let now = 0;
    let state: Info | null = { customerId: 'cus_1', disabled: false, purged: false };
    let fail = false;
    let calls = 0;
    const c = new AccountCustomerCache(async () => { calls++; if (fail) throw new Error('db down'); return state; }, 300_000, () => now) as any;
    expect(await c.get('1')).toEqual({ customerId: 'cus_1', disabled: false, purged: false });
    state = { customerId: 'cus_1', disabled: true, purged: false };
    now = 299_000;
    expect(await c.get('1')).toEqual({ customerId: 'cus_1', disabled: false, purged: false }); // still cached
    expect(calls).toBe(1);
    now = 300_000;
    expect(await c.get('1')).toEqual({ customerId: 'cus_1', disabled: true, purged: false });
    state = { customerId: 'cus_1', disabled: true, purged: true };
    fail = true;
    now = 700_000;
    expect(await c.get('1')).toEqual({ customerId: 'cus_1', disabled: true, purged: false }); // previous state kept
    await expect(c.get('2')).rejects.toThrow('db down');
  });
});

describe('account cache max stale (#376)', () => {
  it('a previous value older than 30 min past expiry is not used: the lookup error is thrown; the limit is a constructor argument', async () => {
    let now = 0;
    let fail = false;
    const mk = (maxStale?: number) => new AccountCustomerCache(async () => { if (fail) throw new Error('db down'); return { customerId: 'cus_1', disabled: false, purged: false }; }, 300_000, () => now, maxStale);
    const c = mk();
    await c.get('1');
    fail = true;
    now = 300_000 + 30 * 60_000 - 1;
    expect(await c.get('1')).toEqual({ customerId: 'cus_1', disabled: false, purged: false });
    now = 300_000 + 30 * 60_000;
    await expect(c.get('1')).rejects.toThrow('db down');
    fail = false; now = 0;
    const c2 = mk(60_000);
    await c2.get('1');
    fail = true;
    now = 300_000 + 59_000;
    await expect(c2.get('1')).resolves.toBeTruthy();
    now = 300_000 + 60_000;
    await expect(c2.get('1')).rejects.toThrow('db down');
  });

  it('clock moved backwards (age < 0): TTL and max stale are void; re-lookup, and on failure throw', async () => {
    let now = 1_000_000;
    let fail = false;
    let calls = 0;
    const c = new AccountCustomerCache(async () => { calls++; if (fail) throw new Error('db down'); return { customerId: 'cus_1', disabled: false, purged: false }; }, 300_000, () => now);
    await c.get('1');
    now = 500_000; // clock stepped back
    await c.get('1');
    expect(calls).toBe(2);
    now = 100_000; // back again
    fail = true;
    await expect(c.get('1')).rejects.toThrow('db down');
  });
});
