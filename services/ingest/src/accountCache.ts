import type { AccountInfo } from './ports.js';

/**
 * Account → { customerId, disabled, purged } cache, 5 min TTL; on lookup failure keep the previous value (known-bugs 1-8, Q2),
 * but only for MAX_STALE_MS past expiry (#376). Why: a disabled/purged account is now rejected here (#338), so an unbounded stale
 * "enabled" value would let it through for as long as the DB is down. Past the limit get() throws the lookup error; the caller
 * (EventBridge entry) fails. EventBridge invokes this Lambda asynchronously, so a function error gets only Lambda's async retries
 * (2) and then lands in the failure queue alarmops-ingest-eventbridge-failures with the original event (#405); the rule's retry
 * policy and DLQ cover delivery failures only. 30 min = long enough
 * to ride out a short DB blip without dropping to retries, short enough to bound the leak.
 * #338: the account state lives in the same entry, so disabling or re-enabling an account takes effect up to one TTL late.
 * Clock is injected for tests.
 */
const MAX_STALE_MS = 30 * 60_000;

export class AccountCustomerCache {
  private entries = new Map<string, { info: AccountInfo | null; at: number }>();
  constructor(
    private readonly lookup: (awsAccountId: string) => Promise<AccountInfo | null>,
    private readonly ttlMs = 5 * 60_000,
    private readonly now: () => number = Date.now,
    private readonly maxStaleMs = MAX_STALE_MS,
  ) {}

  async get(awsAccountId: string): Promise<AccountInfo | null> {
    const e = this.entries.get(awsAccountId);
    // age < 0 = the clock stepped back: neither TTL nor max stale can be trusted, so look up again (and throw if that fails).
    const age = e ? this.now() - e.at : -1;
    if (e && age >= 0 && age < this.ttlMs) return e.info;
    try {
      const info = await this.lookup(awsAccountId);
      this.entries.set(awsAccountId, { info, at: this.now() });
      return info;
    } catch (err) {
      if (e && age >= 0 && age < this.ttlMs + this.maxStaleMs) return e.info;
      throw err;
    }
  }
}
