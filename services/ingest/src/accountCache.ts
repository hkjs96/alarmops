import type { AccountInfo } from './ports.js';

/**
 * Account → { customerId, disabled, purged } cache, 5 min TTL; on lookup failure keep the previous value (known-bugs 1-8, Q2).
 * #338: the account state lives in the same entry, so disabling or re-enabling an account takes effect up to one TTL late.
 * Clock is injected for tests.
 */
export class AccountCustomerCache {
  private entries = new Map<string, { info: AccountInfo | null; at: number }>();
  constructor(
    private readonly lookup: (awsAccountId: string) => Promise<AccountInfo | null>,
    private readonly ttlMs = 5 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async get(awsAccountId: string): Promise<AccountInfo | null> {
    const e = this.entries.get(awsAccountId);
    if (e && this.now() - e.at < this.ttlMs) return e.info;
    try {
      const info = await this.lookup(awsAccountId);
      this.entries.set(awsAccountId, { info, at: this.now() });
      return info;
    } catch (err) {
      if (e) return e.info;
      throw err;
    }
  }
}
