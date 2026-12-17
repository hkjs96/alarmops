/**
 * API-CONTRACT "직원 Slack 자동 연결" (hkjs96/alarmops#332, D-66 12/17 supplement):
 *   POST /staff/{id}/slack-lookup   "Find in Slack" (MSP-wide ADMIN)
 *   trySlackAutoLink(deps, contactId)   the automatic attempt (never throws)
 * Lookup by the verified company e-mail, ONE DM, and only when the DM went out the Contact gets slackUserId / slackVerifiedAt /
 * slackVerifiedVia = EMAIL_LOOKUP. Nothing about the Slack user (e-mail, profile) is stored; only the id. No e-mail, token or Slack
 * text reaches an answer, an audit row or a log: failures are short codes.
 */
import { verifiedAt } from '@alarmops/core';
import { narrowed, requireAuth, requireRole } from './auth.js';
import { ApiError, invalid, isRecord, notFound, ok, rateLimited, type ApiRequest, type ApiResponse } from './http.js';
import { SLACK_ID_RE } from './contactsApi.js';
import { busy } from './templatesApi.js';
import type { ApiRepository, AuditTemplate } from './repo.js';

export type SlackLookupOutcome = { ok: true; user: { id: string; deleted?: boolean; is_bot?: boolean; is_app_user?: boolean; is_restricted?: boolean; is_ultra_restricted?: boolean; is_stranger?: boolean } } | { ok: false; reason: string };
/** The port behind ApiDeps.slackLookup. Core's `createSlackDirectory` implements it. */
export interface SlackLookupPort {
  lookupByEmail(email: string): Promise<SlackLookupOutcome>;
  sendDm(slackUserId: string): Promise<{ ok: true } | { ok: false; reason: string }>;
}
export interface SlackLinkDeps {
  repo: ApiRepository;
  now: () => Date;
  slackLookup?: SlackLookupPort;
  /** Company e-mail domains that may be looked up (lower-case). Empty or absent: `not_configured` (fail-closed). */
  staffEmailDomains?: readonly string[];
  /** The Slack calls of an automatic attempt (lookup and DM together) end within this (at most AUTO_LINK_SLACK_MS), each Slack call of a manual one within this alone. Default 8000. */
  slackLinkTimeoutMs?: number;
  log?: (level: 'warn' | 'error', msg: string, data?: Record<string, unknown>) => void;
}
export type SlackLinkTrigger = 'manual' | 'staff_add' | 'sso_verify';
export const SLACK_LINK_COOLDOWN_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 8_000;
/** The automatic attempt runs on the request path (POST /users/{id}/staff-contact waits for it): its Slack legs end within this, whatever the injected limit. */
export const AUTO_LINK_SLACK_MS = 2_500;
/** The outer safety net of the automatic attempt (a hanging store): the caller is back within this. At most 3 seconds. */
export const AUTO_LINK_REQUEST_MS = 3_000;

type Stage = 'eligibility' | 'lookup' | 'dm' | 'write';
export type SlackLinkResult =
  | { kind: 'LINKED' }
  | { kind: 'NOT_LINKED'; reason: string; stage: Stage }
  | { kind: 'NOT_FOUND' } | { kind: 'COOLDOWN'; retryAfterSec: number } | { kind: 'BUSY' } | { kind: 'SKIPPED' };

const LOOKUP_REASONS = ['users_not_found', 'missing_scope', 'timeout', 'rate_limited', 'not_configured', 'slack_error'];
const DM_REASONS = ['dm_failed', 'timeout', 'rate_limited', 'not_configured', 'missing_scope'];
const BAD_FLAGS = ['deleted', 'is_bot', 'is_app_user', 'is_restricted', 'is_ultra_restricted', 'is_stranger'] as const;
/** One @, an ASCII host (checked on the trimmed original, BEFORE lower-casing, so a Kelvin sign or other look-alike never folds into an ASCII letter). */
const EMAIL_RE = /^[^@\s]+@[A-Za-z0-9.-]+$/;
const normDomain = (d: unknown): string => (typeof d === 'string' ? d.trim().toLowerCase().replace(/^@/, '') : '');

const timeoutOf = (deps: SlackLinkDeps): number => (typeof deps.slackLinkTimeoutMs === 'number' && deps.slackLinkTimeoutMs > 0 ? deps.slackLinkTimeoutMs : DEFAULT_TIMEOUT_MS);

/** Runs `fn` and gives up after `ms` (the call itself may go on; its late answer is dropped). */
async function within<T>(ms: number, fn: () => Promise<T>): Promise<{ value: T } | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([fn().then((value) => ({ value })), new Promise<'timeout'>((res) => { timer = setTimeout(() => res('timeout'), ms); })]);
  } finally { clearTimeout(timer); }
}

/**
 * One attempt. `manual` answers every outcome; the automatic triggers skip a Contact that is not a target and a cooling one (no audit row, no noise).
 * Slack failures are codes. A failure of the store itself is not caught here (manual: 500; the automatic attempt catches it above).
 */
export async function linkStaffSlack(deps: SlackLinkDeps, contactId: string, trigger: SlackLinkTrigger, by: { userId: string | null; requestId?: string | null } = { userId: null }, deadline?: number): Promise<SlackLinkResult> {
  const port = deps.slackLookup;
  if (!port) return { kind: 'SKIPPED' };
  const manual = trigger === 'manual';
  const c = await deps.repo.getContact(contactId);
  if (!c) return { kind: 'NOT_FOUND' };
  const now = deps.now();
  const base = { actorType: (manual ? 'USER' : 'SYSTEM') as 'USER' | 'SYSTEM', actorId: manual ? by.userId : null, targetType: 'Contact', requestId: by.requestId ?? null };
  const failed = (stage: Stage, reason: string): AuditTemplate => ({ ...base, at: now, action: 'contact.slack_link_failed', before: null, after: { reason, stage, trigger } });
  const notLinked = async (stage: Stage, reason: string): Promise<SlackLinkResult> => {
    // A Contact keeps its own customerId on the audit row (a customer Contact asked for by mistake is audited in that customer's scope, not MSP-wide).
    await deps.repo.recordSlackLinkFailure(contactId, failed(stage, reason), c.customerId ?? null);
    return { kind: 'NOT_LINKED', reason, stage };
  };

  // 1. eligibility: no Slack call before every condition holds
  const rawEmail = typeof c.email === 'string' ? c.email.trim() : '';
  const email = EMAIL_RE.test(rawEmail) ? rawEmail.toLowerCase() : '';
  const eligible = c.kind === 'INTERNAL' && c.customerId === null && c.active && !c.slackUserId && !!email && verifiedAt(c.emailVerifiedAt, now);
  const domains = (deps.staffEmailDomains ?? []).map(normDomain).filter((d) => d !== '');
  const domainOk = eligible && domains.includes(email.slice(email.lastIndexOf('@') + 1));
  if (eligible && domains.length === 0 && !manual) return { kind: 'SKIPPED' };
  // 2. cooldown (judged by the newest attempt row; not locked: two simultaneous requests can both pass, the second then ends at the write step)
  const last = await deps.repo.lastSlackLinkAttempt(contactId);
  if (last && now.getTime() - last.getTime() < SLACK_LINK_COOLDOWN_MS) {
    if (!manual) return { kind: 'SKIPPED' };
    return { kind: 'COOLDOWN', retryAfterSec: Math.ceil((SLACK_LINK_COOLDOWN_MS - (now.getTime() - last.getTime())) / 1000) };
  }
  if (!eligible || !domainOk) {
    if (!manual) return { kind: 'SKIPPED' };
    return notLinked('eligibility', eligible && domains.length === 0 ? 'not_configured' : 'not_eligible');
  }

  // The Slack legs are what the time limit bounds: an automatic attempt shares one deadline across lookup and DM (each leg gets what is left),
  // a manual one gives each leg the full limit. Once the DM went out the write ALWAYS follows (nothing may cancel it), and every attempt ends
  // in exactly one audit row.
  const ms = timeoutOf(deps);
  const left = (): number => (deadline === undefined ? ms : deadline - Date.now());
  // 3. lookup
  let lookup: SlackLookupOutcome;
  if (left() <= 0) return notLinked('lookup', 'timeout');
  const l = await within(left(), async () => { try { return await port.lookupByEmail(email); } catch { return { ok: false, reason: 'slack_error' } as SlackLookupOutcome; } });
  lookup = l === 'timeout' ? { ok: false, reason: 'timeout' } : l.value;
  if (!lookup.ok) return notLinked('lookup', LOOKUP_REASONS.includes(lookup.reason) ? lookup.reason : 'slack_error');
  const user = lookup.user;
  if (!user || typeof user.id !== 'string' || !SLACK_ID_RE.test(user.id)) return notLinked('lookup', 'slack_error');
  if (BAD_FLAGS.some((f) => user[f] === true)) return notLinked('lookup', 'not_eligible');
  if (await deps.repo.slackUserIdInUse(user.id, contactId)) return notLinked('lookup', 'already_linked');

  // 4. one DM; a failure of any kind writes nothing to the Contact
  if (left() <= 0) return notLinked('dm', 'timeout');
  const d = await within(left(), async () => { try { return await port.sendDm(user.id); } catch { return { ok: false, reason: 'dm_failed' } as const; } });
  const dm = d === 'timeout' ? ({ ok: false, reason: 'timeout' } as const) : d.value;
  if (!dm || dm.ok !== true) return notLinked('dm', dm && !dm.ok && DM_REASONS.includes(dm.reason) ? dm.reason : 'dm_failed');

  // 5. the write (re-checks inside one transaction)
  const out = await deps.repo.linkContactSlack(
    contactId, email, user.id, now,
    { ...base, at: now, action: 'contact.slack_linked', before: null, after: { via: 'EMAIL_LOOKUP', trigger } },
    (reason) => failed('write', reason),
  );
  if (out === 'LINKED') return { kind: 'LINKED' };
  if (out === 'BUSY') return { kind: 'BUSY' };
  return { kind: 'NOT_LINKED', reason: out === 'ALREADY_LINKED' ? 'already_linked' : 'not_eligible', stage: 'write' };
}

/**
 * The automatic attempt (after a staff Contact was created with a verified e-mail, after the first Google login). Never throws, never
 * takes longer than `slackLinkTimeoutMs`; a failure is one log line with a code. Call it AFTER the request that caused it was committed.
 */
export async function trySlackAutoLink(deps: SlackLinkDeps, contactId: string, trigger: Exclude<SlackLinkTrigger, 'manual'> = 'sso_verify'): Promise<void> {
  const log = (reason: string) => { try { deps.log?.('warn', 'contact.slack_autolink_failed', { reason }); } catch { /* a logger must not break the attempt */ } };
  try {
    if (!deps.slackLookup) return;
    const ms = Math.min(timeoutOf(deps), AUTO_LINK_SLACK_MS);
    // The Slack legs share the deadline `ms` (never above AUTO_LINK_SLACK_MS); the write and the audit row that follow are not cancelled. The outer limit is only a safety net
    // for a store that hangs: it returns to the caller, it does not stop the attempt.
    const r = await within(Math.min(ms * 2, AUTO_LINK_REQUEST_MS), () => linkStaffSlack(deps, contactId, trigger, { userId: null }, Date.now() + ms));
    if (r === 'timeout') { log('timeout'); return; }
    if (r.value.kind === 'NOT_LINKED') log(r.value.reason);
    else if (r.value.kind === 'BUSY') log('busy');
  } catch {
    log('error');
  }
}

// ───────────────────────────── POST /staff/{id}/slack-lookup ─────────────────────────────

/** Same gate as the user routes: portal 404, VIEWER / OPERATOR 403 ROLE_REQUIRED, a narrowed ADMIN 403 FORBIDDEN (all before the id and the body are looked at). */
export async function slackLookupRoute(req: ApiRequest, deps: SlackLinkDeps, contactId: string): Promise<ApiResponse> {
  const auth = requireAuth(req);
  if (auth.kind !== 'INTERNAL') throw notFound();
  requireRole(auth, 'ADMIN');
  if (narrowed(auth)) throw new ApiError(403, 'FORBIDDEN', 'Finding people in Slack needs access to all customers.');
  if (req.body !== undefined && req.body !== null) {
    if (!isRecord(req.body)) throw invalid('body', 'No body is accepted here.');
    const k = Object.keys(req.body)[0];
    if (k !== undefined) throw invalid(k, 'Not accepted here.');
  }
  if (!(await deps.repo.getContact(contactId))) throw notFound();
  if (!deps.slackLookup) throw new ApiError(503, 'NOT_CONFIGURED', 'Slack lookup is not configured.');
  const r = await linkStaffSlack(deps, contactId, 'manual', { userId: auth.userId, requestId: req.requestId });
  switch (r.kind) {
    case 'NOT_FOUND': throw notFound();
    case 'COOLDOWN': throw rateLimited('This person was tried less than a minute ago.', r.retryAfterSec);
    case 'BUSY': throw busy();
    case 'LINKED': return ok({ result: 'LINKED', reason: null }, { 'cache-control': 'private, no-store' });
    case 'NOT_LINKED': return ok({ result: 'NOT_LINKED', reason: r.reason }, { 'cache-control': 'private, no-store' });
    default: return ok({ result: 'NOT_LINKED', reason: 'slack_error' }, { 'cache-control': 'private, no-store' });
  }
}
