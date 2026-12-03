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

export interface WatcherDeps {
  store: MonitorStore;
  senders: { SLACK: NotificationSender; EMAIL: NotificationSender };
  log?: Logger;
  /** Default: SEND_TIMEOUT_MS (core). */
  sendTimeoutMs?: number;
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

function build(claim: Claim, target: Target, problem: Problem | undefined): OutboundMessage {
  const tag = claim.kind === 'recover' ? 'recovered' : String(claim.repeat);
  const holiday = claim.name === HOLIDAY_STATE_NAME;
  const label = holiday ? '공휴일 데이터' : `틱 작업 ${claim.name}`;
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
    purpose: claim.kind === 'repeat' ? 'RENOTIFY' : 'INITIAL',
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
  summary.problems = problems.length;
  const open = new Set(await store.problemNames());

  let targets: Promise<Target[]> | undefined;
  const getTargets = (): Promise<Target[]> => (targets ??= store.staffWorld().then((w) => resolveTargets(w, now)));

  async function rollbackQuietly(claim: Claim): Promise<void> {
    try {
      if (await store.rollback(claim)) { summary.rolledBack++; log('warn', 'monitor.claim_rolled_back', { name: logName(claim.name), kind: claim.kind }); }
    } catch { log('error', 'monitor.rollback_failed', { name: logName(claim.name), kind: claim.kind }); }
  }

  async function deliver(claim: Claim, problem: Problem | undefined): Promise<void> {
    log('info', 'monitor.claimed', { name: logName(claim.name), kind: claim.kind, repeat: claim.repeat });
    try {
      const list = await getTargets();
      if (!list.length) { log('warn', 'monitor.no_recipients', { name: logName(claim.name), kind: claim.kind }); await rollbackQuietly(claim); return; }
      const results = await Promise.all(list.map(async (t) => {
        const sender = t.channel === 'EMAIL' ? senders.EMAIL : senders.SLACK;
        const r = await sendWithTimeout(sender, build(claim, t, problem), timeoutMs);
        if (!r.ok) log('warn', 'monitor.send_failed', { name: logName(claim.name), channel: t.channel, code: r.code ?? 'UNKNOWN', retryable: r.retryable });
        return r.ok;
      }));
      const ok = results.filter(Boolean).length;
      summary.sent += ok;
      summary.failed += results.length - ok;
      if (ok === 0) await rollbackQuietly(claim);
    } catch (e) {
      await rollbackQuietly(claim);
      throw e;
    }
  }

  const errors: unknown[] = [];
  for (const p of problems) {
    try {
      await store.ensureState(p.name);
      const interval = p.name === HOLIDAY_STATE_NAME ? HOLIDAY_REPEAT_MINUTES : REPEAT_MINUTES;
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
  return summary;
}
