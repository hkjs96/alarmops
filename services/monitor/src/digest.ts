/**
 * The D-46 digest (API-CONTRACT 5.2): every business day at 10:00 KST, one summary to the MSP channel and one e-mail copy
 * per all-customer MSP staff member. It runs in the watcher Lambda AFTER the watch step.
 *
 * - Due when the KST date is a business day and the database clock is at or past 10:00 KST. Later the same day still
 *   sends (a missed minute is not a missed digest); the next day never sends yesterday's.
 * - At most once: each target (Slack channel row / staff contact) is claimed with `INSERT ... ON CONFLICT DO NOTHING`
 *   on (businessDay, kind, targetId); only the winner sends. A claim is never given back: a failed send leaves the row
 *   FAILED (a person re-sends), and the run throws DigestFailedError at the end so the Lambda Errors alarm fires.
 * - Content: `buildDigest` over all customers (the same calculation as GET /digests/latest), rendered as counts per
 *   customer. Never an incident title, an AWS account id or a customer id. Empty: one line, "해당 없음".
 * - Slack: the MSP-wide NotificationChannel row (customerId NULL, SLACK_BOT, enabled), re-read right before sending.
 *   None -> the Slack digest is skipped (logged); the e-mail copies still go. E-mail: INTERNAL staff only, never a customer contact.
 */
import { SEND_TIMEOUT_MS, buildDigest, digestInstant, digestWindowFor, isBusinessDay, kstDay, verifiedAt } from '@alarmops/core';
import type { Digest, DigestData, NotificationSender, OutboundMessage } from '@alarmops/core';
import type { StaffContact } from './types.js';
import { sendWithTimeout, type Logger } from './watcher.js';

export type DigestKind = 'SLACK' | 'EMAIL';
export type DigestStatus = 'CLAIMED' | 'SENT' | 'FAILED';

export interface DigestChannel { id: string; slackChannelId: string }
export interface DigestUser { id: string; role: string; seeAll: boolean; status: string; customerId: string | null }
/** What the e-mail recipient decision needs: MSP contacts (no phone, no name) and MSP users (role, scope flag). */
export interface DigestStaff { contacts: StaffContact[]; users: DigestUser[] }
export interface DigestRecipient { contactId: string; email: string }

/** The digest's only door to the database. PgMonitorStore implements it with alarmops_monitor's grants. */
export interface DigestStore {
  /** The database clock (`now()`), as for the watcher. */
  dbNow(): Promise<Date>;
  /** buildDigest's input for [from, to), all customers. Counts and customer names only. */
  digestData(from: Date, to: Date): Promise<DigestData>;
  /** Enabled MSP-wide Slack bot channels (customerId NULL). */
  digestChannels(): Promise<DigestChannel[]>;
  digestStaff(): Promise<DigestStaff>;
  /** INSERT ... ON CONFLICT DO NOTHING: true = this call won the claim. */
  claimDigest(businessDay: string, kind: DigestKind, targetId: string): Promise<boolean>;
  /** CLAIMED -> SENT / FAILED (a final row is not rewritten). */
  finishDigest(businessDay: string, kind: DigestKind, targetId: string, r: { status: 'SENT' | 'FAILED'; slackTs: string | null; providerMessageId: string | null }): Promise<void>;
}

export const isDigestStore = (s: unknown): s is DigestStore => typeof (s as Partial<DigestStore> | null)?.claimDigest === 'function';

/** Upper bound of e-mail copies per day (a runaway user table must not become a mail storm). */
export const DIGEST_EMAIL_LIMIT = 50;
/** Customers named per section; the rest are counted in one line. */
export const DIGEST_LINES_LIMIT = 20;

/** A digest that could not be delivered or recorded. Fixed label only (no address, channel, customer). */
export type DigestFailure = 'send_failed' | 'record_failed' | 'error';
export class DigestFailedError extends Error {
  constructor(public readonly label: DigestFailure) {
    super(`digest failed: ${label}`);
    this.name = 'DigestFailedError';
  }
}

export interface DigestDeps {
  store: DigestStore;
  senders: { SLACK: NotificationSender; EMAIL: NotificationSender };
  log?: Logger;
  sendTimeoutMs?: number;
}

export interface DigestSummary {
  businessDay: string | null;
  skipped?: 'not_business_day' | 'before_digest_time';
  sent: number;
  failed: number;
}

/**
 * Who gets an e-mail copy: INTERNAL contacts without a customer (MSP staff), active, with an e-mail that was verified
 * (a real, not-future time), whose console user is an ACTIVE MSP user (no customerId) that sees every customer
 * (ADMIN, or OPERATOR with seeAll). A customer's contact is never chosen, whatever its user row says. Sorted by id, capped.
 */
export function pickEmailRecipients(staff: DigestStaff, now: Date): DigestRecipient[] {
  const users = new Map(staff.users.map((u) => [u.id, u]));
  const out: DigestRecipient[] = [];
  for (const c of [...staff.contacts].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (c.kind !== 'INTERNAL' || c.customerId !== null || !c.active || !c.email || !verifiedAt(c.emailVerifiedAt, now)) continue;
    const u = c.userId ? users.get(c.userId) : undefined;
    if (!u || u.customerId !== null || u.status !== 'ACTIVE') continue;
    if (!(u.role === 'ADMIN' || (u.role === 'OPERATOR' && u.seeAll))) continue;
    out.push({ contactId: c.id, email: c.email });
    if (out.length >= DIGEST_EMAIL_LIMIT) break;
  }
  return out;
}

/** Counts per customer. No titles, no account or customer ids. Empty: the single line "해당 없음". */
export function digestText(businessDay: string, data: DigestData): string {
  const d: Digest = buildDigest({ businessDay, digestAt: new Date(0), from: new Date(0), to: new Date(0) }, data);
  const head = `[AlarmOps] ${businessDay} 업무일 요약`;
  if (d.empty) return `${head}: 해당 없음`;
  const lines = [head];
  const section = (title: string, items: string[]): void => {
    if (!items.length) return;
    lines.push(title, ...items.slice(0, DIGEST_LINES_LIMIT).map((l) => `- ${l}`));
    if (items.length > DIGEST_LINES_LIMIT) lines.push(`- 외 ${items.length - DIGEST_LINES_LIMIT}곳`);
  };
  section(`정지 고객의 인시던트 (${d.totals.suspendedCustomers}곳, ${d.totals.suspendedIncidents}건)`, d.suspended.map((s) => `${s.customerName}: ${s.incidents}건`));
  section(`해지 고객의 잔여 이벤트 (${d.totals.residualCustomers}곳)`, d.terminatedResiduals.map((r) => `${r.customerName}: 연결 ${r.sources}개, 누적 ${r.totalEvents}건`));
  return lines.join('\n');
}

const message = (kind: DigestKind, businessDay: string, targetId: string, to: string, text: string): OutboundMessage => ({
  idempotencyKey: `digest:${businessDay}:${kind}:${targetId}`,
  kind,
  channel: kind === 'SLACK' ? 'SLACK_BOT' : 'EMAIL',
  to,
  incidentId: `digest:${businessDay}`,
  customerId: null,
  purpose: 'INITIAL',
  title: `${businessDay} 업무일 요약`,
  severity: 'SEV_3',
  text,
  stepLabel: 'digest',
  contactId: kind === 'EMAIL' ? targetId : null,
});

interface Target { kind: DigestKind; targetId: string; to: string }

export async function runDigest(deps: DigestDeps): Promise<DigestSummary> {
  const { store } = deps;
  const log: Logger = deps.log ?? (() => undefined);
  const timeoutMs = deps.sendTimeoutMs ?? SEND_TIMEOUT_MS;

  const now = await store.dbNow();
  const day = kstDay(now);
  if (!isBusinessDay(day)) return { businessDay: null, skipped: 'not_business_day', sent: 0, failed: 0 };
  if (now.getTime() < digestInstant(day).getTime()) return { businessDay: null, skipped: 'before_digest_time', sent: 0, failed: 0 };
  const window = digestWindowFor(day)!;

  const [channels, staff] = await Promise.all([store.digestChannels(), store.digestStaff()]);
  const targets: Target[] = [
    ...channels.map((c): Target => ({ kind: 'SLACK', targetId: c.id, to: c.slackChannelId })),
    ...pickEmailRecipients(staff, now).map((r): Target => ({ kind: 'EMAIL', targetId: r.contactId, to: r.email })),
  ];
  if (!channels.length) log('warn', 'digest.no_slack_channel', { businessDay: day });
  if (!targets.length) { log('warn', 'digest.no_targets', { businessDay: day }); return { businessDay: day, sent: 0, failed: 0 }; }

  // Claim first, one statement per target: the winner (and only the winner) sends it.
  const claimed = (await Promise.all(targets.map(async (t) => ((await store.claimDigest(day, t.kind, t.targetId)) ? t : null)))).filter((t): t is Target => t !== null);
  if (!claimed.length) return { businessDay: day, sent: 0, failed: 0 };
  log('info', 'digest.claimed', { businessDay: day, slack: claimed.filter((t) => t.kind === 'SLACK').length, email: claimed.filter((t) => t.kind === 'EMAIL').length });

  const sendFailures = new Set<DigestFailure>();
  let sent = 0;
  let failed = 0;
  const record = async (t: Target, r: { status: 'SENT' | 'FAILED'; slackTs: string | null; providerMessageId: string | null }): Promise<void> => {
    try { await store.finishDigest(day, t.kind, t.targetId, r); } catch { sendFailures.add('record_failed'); log('error', 'digest.record_failed', { kind: t.kind, status: r.status }); }
  };
  const failAll = async (list: Target[]): Promise<void> => { failed += list.length; await Promise.all(list.map((t) => record(t, { status: 'FAILED', slackTs: null, providerMessageId: null }))); };

  let text: string;
  try {
    text = digestText(day, await store.digestData(window.from, window.to));
  } catch {
    // The claims are not given back (at most once): they become FAILED and the run throws.
    await failAll(claimed);
    log('error', 'digest.data_failed', { businessDay: day });
    throw new DigestFailedError('error');
  }

  // Right before sending, the Slack channel is read again: a channel that was disabled or moved since is not posted to.
  let live: Map<string, DigestChannel> | null = null;
  if (claimed.some((t) => t.kind === 'SLACK')) {
    try { live = new Map((await store.digestChannels()).map((c) => [c.id, c])); } catch { live = new Map(); sendFailures.add('error'); }
  }

  await Promise.all(claimed.map(async (t) => {
    let to = t.to;
    if (t.kind === 'SLACK') {
      const now2 = live?.get(t.targetId);
      if (!now2) { log('warn', 'digest.slack_channel_gone', { businessDay: day }); await failAll([t]); return; }
      to = now2.slackChannelId;
    }
    const r = await sendWithTimeout(t.kind === 'SLACK' ? deps.senders.SLACK : deps.senders.EMAIL, message(t.kind, day, t.targetId, to, text), timeoutMs);
    if (r.ok) {
      sent++;
      await record(t, { status: 'SENT', slackTs: t.kind === 'SLACK' ? r.providerMessageId : null, providerMessageId: t.kind === 'EMAIL' ? r.providerMessageId : null });
    } else {
      failed++;
      sendFailures.add('send_failed');
      log('warn', 'digest.send_failed', { kind: t.kind, code: r.code ?? 'UNKNOWN', retryable: r.retryable });
      await record(t, { status: 'FAILED', slackTs: null, providerMessageId: null });
    }
  }));

  log('info', 'digest.done', { businessDay: day, sent, failed });
  const worst = (['send_failed', 'record_failed', 'error'] as const).find((f) => sendFailures.has(f));
  if (worst) throw new DigestFailedError(worst);
  return { businessDay: day, sent, failed };
}
