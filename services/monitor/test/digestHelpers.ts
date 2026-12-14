import type { DigestData } from '@alarmops/core';
import type { DigestChannel, DigestRowCounts, DigestKind, DigestStaff, DigestStatus, DigestStore } from '../src/digest.js';
import { FakeStore } from './helpers.js';
import type { StaffContact } from '../src/types.js';

export const DAY = '2026-12-03'; // Thursday, a business day
export const KST = (day: string, hhmm: string): Date => new Date(`${day}T${hhmm}:00+09:00`);

export const CHANNEL: DigestChannel = { id: 'chan-1', slackChannelId: 'C0MSPDIGEST' };

export function emptyData(): DigestData { return { suspended: [], terminatedResiduals: [], offboardingOverdue: [] }; } // 바뀜(완화 아님): input field offboardingOverdue added (#328b)
export function someData(): DigestData {
  return {
    suspended: [
      { customerId: 'cust-a', customerName: 'Acme Corp', incidents: 3, firstAt: new Date('2026-12-02T02:00:00Z'), lastAt: new Date('2026-12-02T09:00:00Z') },
      { customerId: 'cust-b', customerName: 'Beta Ltd', incidents: 1, firstAt: new Date('2026-12-02T05:00:00Z'), lastAt: new Date('2026-12-02T05:00:00Z') },
    ],
    terminatedResiduals: [{ customerId: 'cust-c', customerName: 'Gamma Inc', sources: 2, lastEventAt: new Date('2026-12-02T07:00:00Z'), totalEvents: 17 }],
    offboardingOverdue: [], // 바뀜(완화 아님): input field added (#328b)
  };
}

const contact = (id: string, over: Partial<StaffContact> = {}): StaffContact => ({
  id, kind: 'INTERNAL', customerId: null, name: '', active: true, userId: `user-${id}`, email: `${id}@msp.example`, slackUserId: `U0${id}`.toUpperCase(),
  emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), slackVerifiedAt: new Date('2026-01-01T00:00:00Z'), ...over,
});

type U = DigestStaff['users'][number];
const user = (id: string, role: U['role'], status = 'ACTIVE', customerId: string | null = null): U => ({ id: `user-${id}`, role, status, customerId });

/** Two all-customer staff with a verified e-mail, plus people who must never get a copy. */
export function staffFixture(): DigestStaff {
  return {
    contacts: [
      contact('s-admin'),
      contact('s-oper'),
      contact('s-unverified', { emailVerifiedAt: null }),
      contact('s-future', { emailVerifiedAt: new Date('2030-01-01T00:00:00Z') }),
      contact('s-noemail', { email: null }),
      contact('s-inactive', { active: false }),
      contact('s-nouser', { userId: null }),
      contact('s-disabled'),
      contact('c-customer', { kind: 'CUSTOMER', customerId: 'cust-a' }),
      contact('c-customer-admin', { kind: 'CUSTOMER', customerId: 'cust-a' }),
      contact('c-internal-tenant', { kind: 'INTERNAL', customerId: 'cust-a' }),
    ],
    users: [
      user('s-admin', 'ADMIN'), user('s-oper', 'OPERATOR'),
      user('s-unverified', 'ADMIN'), user('s-future', 'ADMIN'), user('s-noemail', 'ADMIN'), user('s-inactive', 'ADMIN'),
      user('s-disabled', 'ADMIN', 'DISABLED'),
      user('c-customer', 'OPERATOR', 'ACTIVE', 'cust-a'), user('c-customer-admin', 'ADMIN', 'ACTIVE', 'cust-a'), user('c-internal-tenant', 'ADMIN'),
    ],
  };
}
export const RECIPIENTS = ['s-admin', 's-oper'];

interface DeliveryRow { status: DigestStatus; slackTs: string | null; providerMessageId: string | null }

/** In-memory DigestStore with an injected clock (the FakeStore's `now`); the claim is first-writer-wins like the SQL. */
export class FakeDigestStore extends FakeStore implements DigestStore {
  channels: DigestChannel[] = [CHANNEL];
  /** What the second read (the re-check right before sending) sees; default: the same list. */
  recheckChannels: DigestChannel[] | null = null;
  staff: DigestStaff = staffFixture();
  data: DigestData = someData();
  deliveries = new Map<string, DeliveryRow>();
  digestCalls: string[] = [];
  /** DigestDelivery counts of the day, as the watcher's digest-stale judgment reads them. */
  async digestRows(day: string): Promise<DigestRowCounts> {
    await Promise.resolve();
    const out: DigestRowCounts = { CLAIMED: 0, SENT: 0, FAILED: 0 };
    for (const [k, v] of this.deliveries) if (k.startsWith(`${day}|`)) out[v.status]++;
    return out;
  }
  failFinish = false;
  failData: Error | null = null;
  private channelReads = 0;

  key = (day: string, kind: DigestKind, target: string): string => `${day}|${kind}|${target}`;
  async digestData(from: Date, to: Date): Promise<DigestData> {
    this.digestCalls.push(`data ${from.toISOString()} ${to.toISOString()}`);
    await Promise.resolve();
    if (this.failData) throw this.failData;
    return this.data;
  }
  async digestChannels(): Promise<DigestChannel[]> {
    this.digestCalls.push('channels');
    await Promise.resolve();
    this.channelReads++;
    return this.channelReads > 1 && this.recheckChannels ? this.recheckChannels : this.channels;
  }
  async digestStaff(): Promise<DigestStaff> { this.digestCalls.push('staff'); await Promise.resolve(); return this.staff; }
  async claimDigest(day: string, kind: DigestKind, target: string): Promise<boolean> {
    this.digestCalls.push(`claim ${day} ${kind} ${target}`);
    await Promise.resolve();
    const k = this.key(day, kind, target);
    if (this.deliveries.has(k)) return false;
    this.deliveries.set(k, { status: 'CLAIMED', slackTs: null, providerMessageId: null });
    return true;
  }
  async finishDigest(day: string, kind: DigestKind, target: string, r: { status: 'SENT' | 'FAILED'; slackTs: string | null; providerMessageId: string | null }): Promise<void> {
    await Promise.resolve();
    if (this.failFinish) throw new Error('finish failed');
    const row = this.deliveries.get(this.key(day, kind, target));
    if (!row || row.status !== 'CLAIMED') return;
    Object.assign(row, r);
  }
  statuses(): Record<string, DigestStatus> { return Object.fromEntries([...this.deliveries].map(([k, v]) => [k, v.status])); }
}
