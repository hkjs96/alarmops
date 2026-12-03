/**
 * The D-44 watcher (API-CONTRACT 5.2). One run = one look at TickHeartbeat (+ the holiday list) and at most one notice
 * per watched name:
 *   problem, state OK        -> claimOpen    -> send now (repeat 0)
 *   problem, state PROBLEM   -> claimRepeat  -> send when lastSentAt is 30 minutes old (repeat n)
 *   no problem, PROBLEM      -> claimRecover -> send the recovery (the claim closes the state)
 * The claim is one SQL statement, so overlapping invocations send once. A claim whose send reached NOBODY is rolled
 * back (compare-and-set), so the next minute tries again; once at least one recipient was reached the claim stays
 * (a rollback would tell that person twice).
 * Adapters are called directly (no NotificationJob: the tick may be the thing that is dead). Lanes: Slack DM and e-mail only.
 */
import { SEND_TIMEOUT_MS, type NotificationSender, type OutboundMessage, type SendResult } from '@alarmops/core';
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

/** Runtime guard (D-44): only Slack DM and e-mail targets exist; anything else is a bug and must not be sent. */
export function buildMessage(claim: Claim, target: Target, problem: Problem | undefined): OutboundMessage {
  if ((target.channel as string) !== 'SLACK_DM' && (target.channel as string) !== 'EMAIL') throw new Error(`watcher: lane ${String(target.channel)} is not allowed`);
  const tag = claim.kind === 'recover' ? 'recovered' : String(claim.repeat);
  const holiday = DAILY_NAMES.has(claim.name);
  const label = claim.name === HOLIDAY_STATE_NAME ? '공휴일 데이터' : holiday ? '10시 요약 발송' : `틱 작업 ${claim.name}`;
  const title = claim.kind === 'recover' ? `[AlarmOps] 복구: ${label}` : claim.kind === 'repeat' ? `[AlarmOps] 계속: ${label}` : `[AlarmOps] 이상: ${label}`;
  const text = claim.kind === 'recover'
    ? `${label}이(가) 정상으로 돌아왔습니다.`
    : `${label}에 문제가 있습니다.\n사유: ${problem?.reason ?? '확인 필요'}\n${holiday ? '' : '문자·전화 알림이 늦거나 나가지 않을 수 있습니다. 콘솔의 운영 상태를 확인해 주세요.'}`.trim();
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

  async function deliver(claim: Claim, problem: Problem | undefined): Promise<void> {
    log('info', 'monitor.claimed', { name: logName(claim.name), kind: claim.kind, repeat: claim.repeat });
    try {
      const list = await getTargets();
      if (!list.length) { log('warn', 'monitor.no_recipients', { name: logName(claim.name), kind: claim.kind }); failures.push('no_recipient'); await rollbackQuietly(claim); return; }
      const results = await Promise.all(list.map(async (t) => {
        const sender = t.channel === 'EMAIL' ? senders.EMAIL : senders.SLACK;
        const r = await sendWithTimeout(sender, buildMessage(claim, t, problem), timeoutMs);
        if (!r.ok) log('warn', 'monitor.send_failed', { name: logName(claim.name), channel: t.channel, code: r.code ?? 'UNKNOWN', retryable: r.retryable });
        return r;
      }));
      const ok = results.filter((r) => r.ok).length;
      summary.sent += ok;
      summary.failed += results.length - ok;
      if (ok === 0) {
        failures.push('all_failed');
        // Roll back only when every failure proves nothing was delivered; a timeout may have been (no duplicate storm).
        if (results.every((r) => !r.ok && r.code !== undefined && SURE_NOT_SENT.has(r.code))) await rollbackQuietly(claim);
      }
    } catch (e) {
      await rollbackQuietly(claim);
      throw e;
    }
  }

  for (const p of problems) {
    try {
      await store.ensureState(p.name);
      const interval = DAILY_NAMES.has(p.name) ? HOLIDAY_REPEAT_MINUTES : REPEAT_MINUTES;
      const opened = await store.claimOpen(p.name);
      if (opened) { summary.opened++; await deliver(opened, p); continue; }
      const repeated = await store.claimRepeat(p.name, interval);
      if (repeated) { summary.repeated++; await deliver(repeated, p); }
    } catch (e) { errors.push(e); }
  }
  const current = new Set(problems.map((p) => p.name));
  for (const name of open) {
    if (current.has(name)) continue;
    try {
      const rec = await store.claimRecover(name);
      if (rec) { summary.recovered++; await deliver(rec, undefined); }
    } catch (e) { errors.push(e); }
  }
  // One name failing must not starve the others, but the run still fails so the Lambda error alarm fires.
  if (errors.length) throw errors[0];
  log('info', 'monitor.done', { ...summary });
  const worst = PRIORITY.find((f) => failures.includes(f));
  if (worst) throw new DeliveryFailedError(worst);
  return summary;
}
