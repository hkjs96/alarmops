/**
 * The D-44 watcher (API-CONTRACT 5.2). One run = one look at TickHeartbeat (+ the holiday list) and at most one notice
 * per watched name (claims of one kind in one run go out as ONE message per recipient, #318):
 *   problem, state OK        -> claimOpen    -> send now (repeat 0)
 *   problem, state PROBLEM   -> claimRepeat  -> send when lastSentAt is 30 minutes old (repeat n)
 *   no problem, PROBLEM      -> claimRecover -> send the recovery (the claim closes the state)
 * The claim is one SQL statement, so overlapping invocations send once. A claim whose send reached NOBODY is rolled
 * back (compare-and-set), so the next minute tries again; once at least one recipient was reached the claim stays
 * (a rollback would tell that person twice).
 * Adapters are called directly (no NotificationJob: the tick may be the thing that is dead). Lanes: Slack DM and e-mail only.
 */
import { createHash } from 'node:crypto';
import { SEND_TIMEOUT_MS, TICK_JOBS, type NotificationSender, type OutboundMessage, type SendResult } from '@alarmops/core';
import { HOLIDAY_STATE_NAME, judgeHeartbeats, judgeHolidayData } from './judge.js';
import { resolveTargets } from './recipients.js';
import type { Claim, MonitorStore, Problem, Target } from './types.js';

export type Logger = (level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>) => void;

/** Repeat every 30 minutes (D-44). */
export const REPEAT_MINUTES = 30;
/** The holiday warning lasts a month: once a day, not every 30 minutes (decision pending, see the PR). */
export const HOLIDAY_REPEAT_MINUTES = 24 * 60;
/** Names that repeat once a day instead of every 30 minutes (long-lasting, not an outage of the paging path). */
const DAILY_NAMES = new Set([HOLIDAY_STATE_NAME, 'digest-stale']);

/**
 * A delivery that did not happen (or could not be undone). The run THROWS it after every name was handled, so the Lambda
 * Errors alarm fires: a watcher that only logs would stay silent exactly when nobody can be told. Fixed label only: no job
 * name, address or customer.
 */
export type DeliveryFailure = 'no_recipient' | 'all_failed' | 'rollback_failed';
export class DeliveryFailedError extends Error {
  constructor(public readonly label: DeliveryFailure) {
    super(`delivery failed: ${label}`);
    this.name = 'DeliveryFailedError';
  }
}
const PRIORITY: DeliveryFailure[] = ['rollback_failed', 'no_recipient', 'all_failed'];

/** Failures after which it is certain nothing was delivered: only these allow a rollback. A timeout or an unclassified error may have been delivered. */
const SURE_NOT_SENT = new Set(['NOT_CONFIGURED', 'INVALID_DESTINATION', 'PROVIDER_REJECTED', 'RATE_LIMITED']);

export interface WatcherDeps {
  store: MonitorStore;
  senders: { SLACK: NotificationSender; EMAIL: NotificationSender };
  log?: Logger;
  /** Default: SEND_TIMEOUT_MS (core). */
  sendTimeoutMs?: number;
  /** More problems to watch, judged at the DB clock (the digest-stale check). A failure here fails the run after the other names were handled. */
  extraProblems?: (now: Date) => Promise<Problem[]>;
}

export interface WatchSummary {
  problems: number;
  opened: number;
  repeated: number;
  recovered: number;
  rolledBack: number;
  sent: number;
  failed: number;
}

/** Only fixed names go into a log line: a heartbeat job name or `holiday-data`; anything else is "other". */
const logName = (name: string): string => (/^[a-z][a-z-]{0,31}$/.test(name) ? name : 'other');

/** Core's `sendWithTimeout` is not exported; same behaviour: a throw, a rejection or silence past `ms` is a (retryable) failure. */
export function sendWithTimeout(sender: NotificationSender, msg: OutboundMessage, ms: number): Promise<SendResult> {
  return new Promise<SendResult>((done) => {
    const timer = setTimeout(() => done({ ok: false, error: 'no answer within the timeout', retryable: true, code: 'TIMEOUT' }), ms);
    const finish = (r: SendResult) => { clearTimeout(timer); done(r); };
    let p: Promise<SendResult>;
    try { p = sender.send(msg); } catch { finish({ ok: false, error: 'sender threw', retryable: true }); return; }
    p.then(finish, () => finish({ ok: false, error: 'sender rejected', retryable: true }));
  });
}

const labelOf = (name: string): string => (name === HOLIDAY_STATE_NAME ? '공휴일 데이터' : DAILY_NAMES.has(name) ? '10시 요약 발송' : `틱 작업 ${name}`);
const NOTE = '문자·전화 알림이 늦거나 나가지 않을 수 있습니다. 콘솔의 운영 상태를 확인해 주세요.';

function assertLane(target: Target): void {
  if ((target.channel as string) !== 'SLACK_DM' && (target.channel as string) !== 'EMAIL') throw new Error(`watcher: lane ${String(target.channel)} is not allowed`);
}

/** Runtime guard (D-44): only Slack DM and e-mail targets exist; anything else is a bug and must not be sent. One claim = the single-problem message. */
export function buildMessage(claim: Claim, target: Target, problem: Problem | undefined): OutboundMessage {
  assertLane(target);
  const tag = claim.kind === 'recover' ? 'recovered' : String(claim.repeat);
  const holiday = DAILY_NAMES.has(claim.name);
  const label = labelOf(claim.name);
  const title = claim.kind === 'recover' ? `[AlarmOps] 복구: ${label}` : claim.kind === 'repeat' ? `[AlarmOps] 계속: ${label}` : `[AlarmOps] 이상: ${label}`;
  const text = claim.kind === 'recover'
    ? `${label}이(가) 정상으로 돌아왔습니다.`
    : `${label}에 문제가 있습니다.\n사유: ${problem?.reason ?? '확인 필요'}\n${holiday ? '' : NOTE}`.trim();
  return {
    idempotencyKey: `monitor:${claim.name}:${claim.openedAt.toISOString()}:${tag}:${target.channel}:${target.targetId}`,
    kind: target.channel === 'EMAIL' ? 'EMAIL' : 'SLACK',
    channel: target.channel,
    to: target.to,
    incidentId: `monitor:${claim.name}`,
    customerId: null,
    // the Slack adapter threads RENOTIFY and RESOLVED (core NotifyPurpose has no RESOLVED yet)
    purpose: (claim.kind === 'repeat' ? 'RENOTIFY' : claim.kind === 'recover' ? 'RESOLVED' : 'INITIAL') as OutboundMessage['purpose'],
    title,
    severity: claim.kind === 'recover' || holiday ? 'SEV_3' : 'SEV_1',
    text,
    stepLabel: 'monitor',
    contactId: target.targetId,
  };
}

export interface BundleItem { claim: Claim; problem: Problem | undefined }

/** Tick jobs in TICK_JOBS order, then holiday-data, digest-stale, then everything else by name (code point order). */
function rank(name: string): [number, string] {
  const i = (TICK_JOBS as readonly string[]).indexOf(name);
  if (i >= 0) return [i, ''];
  if (name === HOLIDAY_STATE_NAME) return [100, ''];
  if (name === 'digest-stale') return [101, ''];
  return [102, name];
}
function byRank(a: BundleItem, b: BundleItem): number {
  const [ra, sa] = rank(a.claim.name), [rb, sb] = rank(b.claim.name);
  return ra - rb || (sa < sb ? -1 : sa > sb ? 1 : 0);
}

/** One message per recipient for all claims of one kind won in one run (#318). One item = the single-problem message. */
export function buildBundleMessage(items: BundleItem[], target: Target): OutboundMessage {
  assertLane(target);
  const sorted = [...items].sort(byRank);
  if (sorted.length === 1) return buildMessage(sorted[0]!.claim, target, sorted[0]!.problem);
  if (!sorted.length) throw new Error('watcher: empty bundle');
  const kind = sorted[0]!.claim.kind;
  const n = sorted.length;
  const first = labelOf(sorted[0]!.claim.name);
  const head = kind === 'recover' ? '복구' : kind === 'repeat' ? '계속' : '문제';
  const loud = kind !== 'recover' && sorted.some((i) => !DAILY_NAMES.has(i.claim.name));
  // The Slack adapter sends the text only (no title), so the first line carries the kind and count.
  const body = [`${head} ${n}건`, ...sorted.map((i) => `- ${labelOf(i.claim.name)}: ${kind === 'recover' ? '정상으로 돌아왔습니다' : (i.problem?.reason ?? '확인 필요')}`)];
  if (loud) body.push(NOTE);
  const tagOf = (c: Claim) => `${c.name}:${c.openedAt.toISOString()}:${c.kind === 'recover' ? 'recovered' : c.repeat}`;
  const h = createHash('sha256').update(sorted.map((i) => tagOf(i.claim)).join('\n')).digest('hex').slice(0, 16);
  return {
    idempotencyKey: `monitor:${kind}:${h}:${target.channel}:${target.targetId}`,
    kind: target.channel === 'EMAIL' ? 'EMAIL' : 'SLACK',
    channel: target.channel,
    to: target.to,
    incidentId: `monitor:${kind}`,
    customerId: null,
    purpose: (kind === 'repeat' ? 'RENOTIFY' : kind === 'recover' ? 'RESOLVED' : 'INITIAL') as OutboundMessage['purpose'],
    title: `[AlarmOps] ${head} ${n}건: ${first} 외 ${n - 1}`,
    severity: loud ? 'SEV_1' : 'SEV_3',
    text: body.join('\n'),
    stepLabel: 'monitor',
    contactId: target.targetId,
  };
}

export async function runWatcher(deps: WatcherDeps): Promise<WatchSummary> {
  const { store, senders } = deps;
  const log: Logger = deps.log ?? (() => undefined);
  const timeoutMs = deps.sendTimeoutMs ?? SEND_TIMEOUT_MS;
  const summary: WatchSummary = { problems: 0, opened: 0, repeated: 0, recovered: 0, rolledBack: 0, sent: 0, failed: 0 };

  const now = await store.dbNow();
  const problems = judgeHeartbeats(await store.heartbeats());
  const holiday = judgeHolidayData(now);
  if (holiday) problems.push(holiday);
  const errors: unknown[] = [];
  if (deps.extraProblems) { try { problems.push(...(await deps.extraProblems(now))); } catch (e) { errors.push(e); } }
  summary.problems = problems.length;
  const open = new Set(await store.problemNames());

  let targets: Promise<Target[]> | undefined;
  const getTargets = (): Promise<Target[]> => (targets ??= store.staffWorld().then((w) => resolveTargets(w, now)));

  const failures: DeliveryFailure[] = [];
  async function rollbackQuietly(claim: Claim): Promise<void> {
    try {
      if (await store.rollback(claim)) { summary.rolledBack++; log('warn', 'monitor.claim_rolled_back', { name: logName(claim.name), kind: claim.kind }); }
    } catch { failures.push('rollback_failed'); log('error', 'monitor.rollback_failed', { name: logName(claim.name), kind: claim.kind }); }
  }

  async function deliverBundle(kind: Claim['kind'], items: BundleItem[]): Promise<void> {
    const rollbackAll = async () => { for (const i of items) await rollbackQuietly(i.claim); };
    try {
      const list = await getTargets();
      if (!list.length) { log('warn', 'monitor.no_recipients', { kind, count: items.length }); failures.push('no_recipient'); await rollbackAll(); return; }
      // every message is built before the first send: a build error must not come after somebody was already told
      const msgs = list.map((t) => ({ t, msg: buildBundleMessage(items, t) }));
      const results = await Promise.all(msgs.map(async ({ t, msg }) => {
        const sender = t.channel === 'EMAIL' ? senders.EMAIL : senders.SLACK;
        const r = await sendWithTimeout(sender, msg, timeoutMs);
        if (!r.ok) log('warn', 'monitor.send_failed', { kind, count: items.length, channel: t.channel, code: r.code ?? 'UNKNOWN', retryable: r.retryable });
        return r;
      }));
      const ok = results.filter((r) => r.ok).length;
      summary.sent += ok;
      summary.failed += results.length - ok;
      log('info', 'monitor.bundle_sent', { kind, count: items.length, sent: ok, failed: results.length - ok });
      if (ok === 0) {
        failures.push('all_failed');
        // Roll back only when every failure proves nothing was delivered; a timeout may have been (no duplicate storm).
        if (results.every((r) => !r.ok && r.code !== undefined && SURE_NOT_SENT.has(r.code))) await rollbackAll();
      }
    } catch (e) {
      await rollbackAll();
      throw e;
    }
  }

  const bundles: Record<Claim['kind'], BundleItem[]> = { open: [], repeat: [], recover: [] };
  const won = (claim: Claim, problem: Problem | undefined) => {
    log('info', 'monitor.claimed', { name: logName(claim.name), kind: claim.kind, repeat: claim.repeat });
    bundles[claim.kind].push({ claim, problem });
  };
  for (const p of problems) {
    try {
      await store.ensureState(p.name);
      const interval = DAILY_NAMES.has(p.name) ? HOLIDAY_REPEAT_MINUTES : REPEAT_MINUTES;
      const opened = await store.claimOpen(p.name);
      if (opened) { summary.opened++; won(opened, p); continue; }
      const repeated = await store.claimRepeat(p.name, interval);
      if (repeated) { summary.repeated++; won(repeated, p); }
    } catch (e) { errors.push(e); }
  }
  const current = new Set(problems.map((p) => p.name));
  for (const name of open) {
    if (current.has(name)) continue;
    try {
      const rec = await store.claimRecover(name);
      if (rec) { summary.recovered++; won(rec, undefined); }
    } catch (e) { errors.push(e); }
  }
  for (const kind of ['open', 'repeat', 'recover'] as const) {
    if (!bundles[kind].length) continue;
    try { await deliverBundle(kind, bundles[kind]); } catch (e) { errors.push(e); }
  }
  // One name failing must not starve the others, but the run still fails so the Lambda error alarm fires.
  if (errors.length) throw errors[0];
  log('info', 'monitor.done', { ...summary });
  const worst = PRIORITY.find((f) => failures.includes(f));
  if (worst) throw new DeliveryFailedError(worst);
  return summary;
}
