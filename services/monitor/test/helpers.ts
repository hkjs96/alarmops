import { FakeSender, type Contact, type Leave, type Override, type Rotation } from '@alarmops/core';
import type { Claim, HeartbeatRow, MonitorStore, StaffContact, StaffWorld } from '../src/types.js';

export const T0 = new Date('2026-12-03T01:00:00.000Z'); // 10:00 KST, a Thursday
export const MIN = 60_000;

export const ADDRESS = { oncall: 'oncall.person@msp.example', admin1: 'admin.one@msp.example', admin2: 'admin.two@msp.example', other: 'other.staff@msp.example', customer: 'cust.person@customer.example' } as const;
export const SLACK_ID = { oncall: 'U0ONCALL01', admin1: 'U0ADMIN001', admin2: 'U0ADMIN002', other: 'U0OTHER001', customer: 'U0CUSTOM01' } as const;

export function staff(id: string, over: Partial<StaffContact> = {}): StaffContact {
  const key = id as keyof typeof ADDRESS;
  return {
    id, kind: 'INTERNAL', customerId: null, name: '', active: true, userId: `user-${id}`,
    email: ADDRESS[key] ?? `${id}@msp.example`, slackUserId: SLACK_ID[key] ?? `U0${id}`.toUpperCase(),
    emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), slackVerifiedAt: new Date('2026-01-01T00:00:00Z'), ...over,
  };
}

/** A DAILY MSP rotation held by `members[0]` at T0 (anchored at the start of T0's day). */
export function mspRotation(members: string[], over: Partial<Rotation> = {}): Rotation {
  return {
    id: 'rot-msp', scope: 'MSP', customerId: null, name: 'msp', cadence: 'DAILY', anchorAt: new Date('2026-12-03T00:00:00Z'),
    members: members.map((contactId, order) => ({ contactId, order })), pins: [], ...over,
  };
}

export function world(over: Partial<StaffWorld> = {}): StaffWorld {
  const contacts = [staff('oncall'), staff('admin1'), staff('admin2'), staff('other')];
  return {
    rotations: [mspRotation(['oncall'])], overrides: [] as Override[], leaves: [] as Leave[], contacts,
    adminUserIds: new Set(['user-admin1', 'user-admin2']), ...over,
  };
}

export const hb = (name: string, over: Partial<HeartbeatRow> = {}): HeartbeatRow =>
  ({ name, lastStatus: 'OK', consecutiveFailures: 0, finishedAgeMs: 20_000, startedAgeMs: 25_000, ...over });
export const healthy = (): HeartbeatRow[] => ['group', 'reconcile', 'escalation', 'notify', 'retention'].map((n) => hb(n));

interface StateRow { state: 'OK' | 'PROBLEM'; openedAt: Date | null; lastSentAt: Date | null }

/**
 * In-memory MonitorStore with an injected clock. The claim methods are the same compare-and-set rules as the SQL
 * (test/pg runs the real statements); every method yields once first so two overlapping runs really interleave.
 */
export class FakeStore implements MonitorStore {
  now = new Date(T0);
  rows: HeartbeatRow[] = healthy();
  states = new Map<string, StateRow>();
  staffData: StaffWorld = world();
  failDb: Error | null = null;
  calls: string[] = [];

  advance(ms: number): void { this.now = new Date(this.now.getTime() + ms); }
  state(name: string): StateRow | undefined { return this.states.get(name); }
  private async tick(call: string): Promise<void> {
    this.calls.push(call);
    await Promise.resolve();
    if (this.failDb) throw this.failDb;
  }
  async dbNow(): Promise<Date> { await this.tick('dbNow'); return new Date(this.now); }
  async heartbeats(): Promise<HeartbeatRow[]> { await this.tick('heartbeats'); return this.rows.map((r) => ({ ...r })); }
  async problemNames(): Promise<string[]> { await this.tick('problemNames'); return [...this.states].filter(([, s]) => s.state === 'PROBLEM').map(([n]) => n); }
  async ensureState(name: string): Promise<void> { await this.tick('ensureState'); if (!this.states.has(name)) this.states.set(name, { state: 'OK', openedAt: null, lastSentAt: null }); }
  async claimOpen(name: string): Promise<Claim | null> {
    await this.tick('claimOpen');
    const s = this.states.get(name);
    if (!s || s.state !== 'OK') return null;
    const prev = { state: s.state, openedAt: s.openedAt, lastSentAt: s.lastSentAt };
    s.state = 'PROBLEM'; s.openedAt = new Date(this.now); s.lastSentAt = new Date(this.now);
    return { kind: 'open', name, openedAt: s.openedAt, repeat: 0, sentAt: s.lastSentAt, prev };
  }
  async claimRepeat(name: string, repeatMinutes: number): Promise<Claim | null> {
    await this.tick('claimRepeat');
    const s = this.states.get(name);
    if (!s || s.state !== 'PROBLEM' || !s.lastSentAt || s.lastSentAt.getTime() > this.now.getTime() - repeatMinutes * MIN) return null;
    const prev = { state: s.state, openedAt: s.openedAt, lastSentAt: s.lastSentAt };
    s.lastSentAt = new Date(this.now);
    return { kind: 'repeat', name, openedAt: s.openedAt!, repeat: Math.floor((s.lastSentAt.getTime() - s.openedAt!.getTime()) / (repeatMinutes * MIN)), sentAt: s.lastSentAt, prev };
  }
  async claimRecover(name: string): Promise<Claim | null> {
    await this.tick('claimRecover');
    const s = this.states.get(name);
    if (!s || s.state !== 'PROBLEM') return null;
    const prev = { state: s.state, openedAt: s.openedAt, lastSentAt: s.lastSentAt };
    s.state = 'OK';
    return { kind: 'recover', name, openedAt: s.openedAt!, repeat: 0, sentAt: s.lastSentAt!, prev };
  }
  async rollback(c: Claim): Promise<boolean> {
    await this.tick('rollback');
    const s = this.states.get(c.name);
    if (!s) return false;
    const same = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
    if (c.kind === 'recover') {
      if (s.state !== 'OK' || !same(s.openedAt, c.openedAt) || !same(s.lastSentAt, c.sentAt)) return false;
      s.state = 'PROBLEM';
      return true;
    }
    if (s.state !== 'PROBLEM' || !same(s.openedAt, c.openedAt) || !same(s.lastSentAt, c.sentAt)) return false;
    s.state = c.prev.state; s.openedAt = c.prev.openedAt; s.lastSentAt = c.prev.lastSentAt;
    return true;
  }
  async staffWorld(): Promise<StaffWorld> { await this.tick('staffWorld'); return this.staffData; }
}

export function senders() {
  const slack = new FakeSender('slack');
  const email = new FakeSender('ses');
  return { slack, email, bundle: { SLACK: slack, EMAIL: email } };
}

export const asContact = (c: StaffContact): Contact => c;

/** Every console line (log/warn/error/info) produced while `fn` runs. */
export async function captureConsole<T>(fn: () => Promise<T>): Promise<{ result: T | undefined; error: unknown; lines: string[] }> {
  const lines: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  const grab = (...a: unknown[]) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  console.log = grab; console.warn = grab; console.error = grab; console.info = grab;
  try {
    return { result: await fn(), error: undefined, lines };
  } catch (error) {
    return { result: undefined, error, lines };
  } finally {
    Object.assign(console, orig);
  }
}
