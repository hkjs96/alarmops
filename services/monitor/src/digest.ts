/**
 * The D-46 digest (API-CONTRACT 5.2): every business day at 10:00 KST, one summary to the MSP channel and one e-mail copy
 * per all-customer MSP staff member. It runs in the watcher Lambda BEFORE the watch step (so digest-stale sees this invocation's result); e-mail copies only go to login-allowed domains (domains.ts).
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
import type { Problem } from './types.js';
import { sendWithTimeout, type Logger } from './watcher.js';

export type DigestKind = 'SLACK' | 'EMAIL';
export type DigestStatus = 'CLAIMED' | 'SENT' | 'FAILED';

export interface DigestChannel { id: string; slackChannelId: string }
export interface DigestUser { id: string; role: string; status: string; customerId: string | null }
/** What the e-mail recipient decision needs: MSP contacts (no phone, no name) and MSP users (role, scope flag). */
export interface DigestStaff { contacts: StaffContact[]; users: DigestUser[] }
export type DigestRowCounts = Record<DigestStatus, number>;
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
  /** DigestDelivery rows of one business day by status (for the watcher's digest-stale judgment). */
  digestRows(businessDay: string): Promise<DigestRowCounts>;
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
  /** `cause` is the underlying error (kept so the runtime can tell a connection failure; never logged or put in the message). */
  constructor(public readonly label: DigestFailure, cause?: unknown) {
    super(`digest failed: ${label}`);
    this.name = 'DigestFailedError';
    if (cause !== undefined) Object.defineProperty(this, 'cause', { value: cause, enumerable: false, writable: false, configurable: true }); // not enumerable: a serialiser must never see it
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
 * (any role: an MSP user always sees every customer, API-CONTRACT 구현 메모 #69). If a staff scope restriction is ever introduced, pickEmailRecipients AND digestText (the body is the all-customer digest) must be changed together. A customer's contact is never chosen, whatever its user row says. Sorted by id, capped.
 */
export function pickEmailRecipients(staff: DigestStaff, now: Date): DigestRecipient[] {
  const users = new Map(staff.users.map((u) => [u.id, u]));
  const out: DigestRecipient[] = [];
  for (const c of [...staff.contacts].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (c.kind !== 'INTERNAL' || c.customerId !== null || !c.active || !c.email || !verifiedAt(c.emailVerifiedAt, now)) continue;
    const u = c.userId ? users.get(c.userId) : undefined;
    if (!u || u.customerId !== null || u.status !== 'ACTIVE') continue;
    out.push({ contactId: c.id, email: c.email });
    if (out.length >= DIGEST_EMAIL_LIMIT) break;
  }
  return out;
}

/** Counts per customer. No titles, no account or customer ids. Nothing at all (empty and no step 4 overdue): the single line "해당 없음". */
export function digestText(businessDay: string, data: DigestData): string {
  const d: Digest = buildDigest({ businessDay, digestAt: new Date(0), from: new Date(0), to: (digestWindowFor(businessDay) ?? { to: digestInstant(businessDay) }).to }, data);
  const head = `[AlarmOps] ${businessDay} 업무일 요약`;
  if (d.empty && d.offboardingOverdue.length === 0) return `${head}: 해당 없음`;
  const lines = [head];
  const section = (title: string, items: string[]): void => {
    if (!items.length) return;
    lines.push(title, ...items.slice(0, DIGEST_LINES_LIMIT).map((l) => `- ${l}`));
    if (items.length > DIGEST_LINES_LIMIT) lines.push(`- 외 ${items.length - DIGEST_LINES_LIMIT}곳`);
  };
  section(`정지 고객의 인시던트 (${d.totals.suspendedCustomers}곳, ${d.totals.suspendedIncidents}건)`, d.suspended.map((s) => `${s.customerName}: ${s.incidents}건`));
  section(`해지 고객의 잔여 이벤트 (${d.totals.residualCustomers}곳)`, d.terminatedResiduals.map((r) => `${r.customerName}: 연결 ${r.sources}개, 누적 ${r.totalEvents}건`));
  section(`해지 체크리스트 ④ 지연 (${d.offboardingOverdue.length}곳)`, d.offboardingOverdue.map((o) => `${o.customerName}: 해지 ${o.days}일째`));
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
  let firstCause: unknown;
  let sent = 0;
  let failed = 0;
  const record = async (t: Target, r: { status: 'SENT' | 'FAILED'; slackTs: string | null; providerMessageId: string | null }): Promise<void> => {
    try { await store.finishDigest(day, t.kind, t.targetId, r); } catch (e) { firstCause ??= e; sendFailures.add('record_failed'); log('error', 'digest.record_failed', { kind: t.kind, status: r.status }); }
  };
  const failAll = async (list: Target[]): Promise<void> => { failed += list.length; await Promise.all(list.map((t) => record(t, { status: 'FAILED', slackTs: null, providerMessageId: null }))); };

  let text: string;
  try {
    text = digestText(day, await store.digestData(window.from, window.to));
  } catch (e) {
    // The claims are not given back (at most once): they become FAILED and the run throws.
    await failAll(claimed);
    log('error', 'digest.data_failed', { businessDay: day });
    throw new DigestFailedError('error', e);
  }

  // Right before sending, the Slack channel is read again: a channel that was disabled or moved since is not posted to.
  let live: Map<string, DigestChannel> | null = null;
  if (claimed.some((t) => t.kind === 'SLACK')) {
    try { live = new Map((await store.digestChannels()).map((c) => [c.id, c])); } catch (e) { firstCause ??= e; live = new Map(); sendFailures.add('error'); }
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
  if (worst) throw new DigestFailedError(worst, firstCause);
  return { businessDay: day, sent, failed };
}

/** MonitorAlertState name of the "the digest did not go out" watch (D-46, security recommendation 1). */
export const DIGEST_STATE_NAME = 'digest-stale';
/** The digest should have been delivered this long after 10:00 KST; after that, no row / FAILED is a problem. */
export const DIGEST_DEADLINE_MIN = 30;
/** A CLAIMED row still there this long after the deadline counts as stuck (DigestDelivery has no claim time, so the age is measured from the deadline). */
export const DIGEST_CLAIM_STUCK_MIN = 15;

/**
 * digest-stale (watcher step): on a business day, after 10:30 KST, the digest is a problem when there is somewhere to send it
 * and (a) no DigestDelivery row exists for the day, or (b) a row is FAILED, or (c) a row is still CLAIMED 15 minutes after
 * the deadline. A day without targets (no channel, no recipient: `digest.no_targets`) is not a problem. Reasons are fixed text.
 * Known limit: a FAILED row stays a problem for the rest of the day (a person re-sends; recovery comes with the next business day).
 */
export async function judgeDigest(store: DigestStore, at?: Date): Promise<Problem | null> {
  const now = at ?? (await store.dbNow());
  const day = kstDay(now);
  if (!isBusinessDay(day)) return null;
  const deadline = digestInstant(day).getTime() + DIGEST_DEADLINE_MIN * 60_000;
  if (now.getTime() < deadline) return null;
  const rows = await store.digestRows(day);
  if (rows.FAILED > 0) return { name: DIGEST_STATE_NAME, reason: '10시 요약 발송에 실패한 항목이 있습니다. 콘솔에서 확인하고 필요하면 다시 보내 주세요' };
  if (rows.CLAIMED > 0 && now.getTime() >= deadline + DIGEST_CLAIM_STUCK_MIN * 60_000) return { name: DIGEST_STATE_NAME, reason: '10시 요약이 발송 선점 후 끝나지 않았습니다(중간에 멈췄을 수 있음)' };
  if (rows.CLAIMED + rows.SENT + rows.FAILED === 0) {
    const [channels, staff] = await Promise.all([store.digestChannels(), store.digestStaff()]);
    if (channels.length > 0 || pickEmailRecipients(staff, now).length > 0) return { name: DIGEST_STATE_NAME, reason: '10시 요약이 오늘 한 건도 발송되지 않았습니다' };
  }
  return null;
}
