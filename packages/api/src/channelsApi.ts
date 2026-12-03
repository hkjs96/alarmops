/**
 * API-CONTRACT "구현 메모 #39 MSP 공용 채널" (D-46, D-66). The MSP-wide Slack channel: NotificationChannel with customerId NULL.
 *   GET   /notification-channels?scope=MSP
 *   POST  /notification-channels                 { scope: "MSP", kind: "SLACK_BOT", slackChannelId, enabled? }
 *   PATCH /notification-channels/{id}            { slackChannelId?, enabled? }
 *   POST  /notification-channels/{id}/test       one fixed test message through the Slack adapter; sets verifiedAt only on ok
 * ADMIN with the all-customer range only (portal 404, other staff 403). Customer rows are never read or written here.
 * Failures of a test send show the reason code only; the provider's words never leave (and never reach an audit row).
 */
import type { DeliveryReason, NotificationSender } from '@alarmops/core';
import { requireAuth, requireRole, type AuthContext } from './auth.js';
import { ApiError, invalid, isRecord, notFound, ok, q, rateLimited, validation, withoutUndefined, type ApiRequest, type ApiResponse } from './http.js';
import { MSP_CHANNEL_MAX, type ApiRepository, type MspChannelRecord } from './repo.js';

interface Deps { repo: ApiRepository; now: () => Date; slackSender?: NotificationSender; slackTestTimeoutMs?: number }
export const CHANNEL_TEST_TIMEOUT_MS = 10_000;

/** Slack public (`C…`) or private (`G…`) channel id. Names (`#alerts`) and user ids (`U…`) are refused. */
export const SLACK_CHANNEL_ID_RE = /^[CG][A-Z0-9]{8,14}$/;
export const CHANNEL_TEST_MIN_INTERVAL_SEC = 60;
const TEST_TEXT = '[AlarmOps] Test message: this MSP channel is wired up. Nothing to do.';
const REASONS: readonly DeliveryReason[] = ['INVALID_DESTINATION', 'NOT_CONFIGURED', 'RATE_LIMITED', 'PROVIDER_REJECTED', 'PROVIDER_ERROR', 'TIMEOUT'];

function adminAll(req: ApiRequest): AuthContext {
  const auth = requireAuth(req);
  if (auth.kind !== 'INTERNAL') throw notFound();
  requireRole(auth, 'ADMIN');
  if (auth.customerIds !== '*') throw new ApiError(403, 'FORBIDDEN', 'Managing the MSP channel needs access to all customers.');
  return auth;
}

export const channelView = (c: MspChannelRecord) => ({ id: c.id, scope: 'MSP', kind: 'SLACK_BOT', slackChannelId: c.slackChannelId, enabled: c.enabled, verifiedAt: c.verifiedAt ? c.verifiedAt.toISOString() : null });
const exists = () => new ApiError(409, 'ALREADY_EXISTS', 'This Slack channel is already registered.');

function checkChannelId(v: unknown): string {
  if (typeof v !== 'string' || !SLACK_CHANNEL_ID_RE.test(v)) throw invalid('slackChannelId', 'slackChannelId is a Slack channel id (C… or G…, upper case letters and digits).');
  return v;
}

export async function listChannels(req: ApiRequest, deps: Deps): Promise<ApiResponse> {
  adminAll(req);
  if (q(req, 'scope') !== 'MSP') throw invalid('scope', 'scope=MSP is required.');
  return ok({ items: (await deps.repo.listMspChannels()).map(channelView) });
}

export async function createChannel(req: ApiRequest, deps: Deps): Promise<ApiResponse> {
  const auth = adminAll(req);
  if (!isRecord(req.body)) throw invalid('body', 'Body must be a JSON object.');
  const b = withoutUndefined(req.body);
  const unknown = Object.keys(b).filter((k) => !['scope', 'kind', 'slackChannelId', 'enabled'].includes(k));
  if (unknown.length) throw validation(unknown.map((field) => ({ field, message: 'Not accepted here.' })));
  if (b.scope !== 'MSP') throw invalid('scope', 'scope is MSP (customer channels are not available yet).');
  if (b.kind !== 'SLACK_BOT') throw invalid('kind', 'kind is SLACK_BOT.');
  const slackChannelId = checkChannelId(b.slackChannelId);
  if (b.enabled !== undefined && typeof b.enabled !== 'boolean') throw invalid('enabled', 'enabled is true or false.');
  if (b.enabled === true) throw invalid('enabled', 'A new channel is disabled until its test send succeeds; enable it with PATCH afterwards.');
  const enabled = false;
  const r = await deps.repo.createMspChannel({ slackChannelId }, {
    at: deps.now(), actorType: 'USER', actorId: auth.userId, action: 'notification_channel.create', targetType: 'NotificationChannel',
    before: null, after: { scope: 'MSP', kind: 'SLACK_BOT', slackChannelId, enabled }, requestId: req.requestId,
  });
  if (r === 'ALREADY_EXISTS') throw exists();
  if (r === 'LIMIT_EXCEEDED') throw new ApiError(409, 'LIMIT_EXCEEDED', `At most ${MSP_CHANNEL_MAX} MSP channels.`);
  if (typeof r === 'string') throw notFound();
  return ok(channelView(r), { location: `/api/v1/notification-channels/${r.id}` }, 201);
}

export async function patchChannel(req: ApiRequest, deps: Deps, id: string): Promise<ApiResponse> {
  const auth = adminAll(req);
  if (!isRecord(req.body)) throw invalid('body', 'Body must be a JSON object.');
  const b = withoutUndefined(req.body);
  const unknown = Object.keys(b).filter((k) => !['slackChannelId', 'enabled'].includes(k));
  if (unknown.length) throw validation(unknown.map((field) => ({ field, message: 'Not accepted here.' })));
  if (Object.keys(b).length === 0) throw invalid('body', 'Nothing to change.');
  const patch: { slackChannelId?: string; enabled?: boolean } = {};
  if (b.slackChannelId !== undefined) patch.slackChannelId = checkChannelId(b.slackChannelId);
  if (b.enabled !== undefined) { if (typeof b.enabled !== 'boolean') throw invalid('enabled', 'enabled is true or false.'); patch.enabled = b.enabled; }
  const r = await deps.repo.updateMspChannel(id, patch, {
    at: deps.now(), actorType: 'USER', actorId: auth.userId, action: 'notification_channel.update', targetType: 'NotificationChannel', requestId: req.requestId,
  });
  if (r === 'NOT_FOUND') throw notFound();
  if (r === 'ALREADY_EXISTS') throw exists();
  if (r === 'NOT_VERIFIED') throw new ApiError(409, 'NOT_VERIFIED', 'Enable a channel only after its test send succeeded (and not together with a new Slack channel id).');
  if (typeof r === 'string') throw notFound();
  return ok(channelView(r));
}

export async function testChannel(req: ApiRequest, deps: Deps, id: string): Promise<ApiResponse> {
  const auth = adminAll(req);
  const base = { actorType: 'USER' as const, actorId: auth.userId, targetType: 'NotificationChannel', requestId: req.requestId };
  if (!deps.slackSender) {
    // Unknown ids stay 404 whether or not the adapter is configured.
    if (!(await deps.repo.listMspChannels()).some((c) => c.id === id)) throw notFound();
    throw new ApiError(503, 'NOT_CONFIGURED', 'Slack sending is not configured.');
  }
  const at = deps.now();
  const claim = await deps.repo.claimMspChannelTest(id, at, { ...base, at, action: 'notification_channel.test', before: null, after: null });
  if (claim.kind === 'NOT_FOUND') throw notFound();
  if (claim.kind === 'LIMITED') throw rateLimited('This channel was tested less than a minute ago.', claim.retryAfterSec);
  const ch = claim.channel;
  let reason: DeliveryReason | 'CHANGED' | null = null;
  const sender = deps.slackSender;
  const timeoutMs = deps.slackTestTimeoutMs ?? CHANNEL_TEST_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
    const res = await Promise.race([sender.send({
      idempotencyKey: `chtest:${ch.id}:${at.getTime()}`, kind: 'SLACK', channel: 'SLACK_BOT', to: ch.slackChannelId, incidentId: `chtest:${ch.id}`, customerId: null,
      purpose: 'INITIAL', title: 'Test message', severity: 'SEV_3', text: TEST_TEXT, stepLabel: 'channel test', contactId: null,
    }), timeout]);
    if (res === 'timeout') reason = 'TIMEOUT';
    else if (!res.ok) reason = res.code && REASONS.includes(res.code) ? res.code : (res.retryable ? 'PROVIDER_ERROR' : 'PROVIDER_REJECTED');
  } catch {
    reason = 'PROVIDER_ERROR';
  } finally {
    clearTimeout(timer);
  }
  if (reason) return ok({ ok: false, reason });
  const verified = await deps.repo.markMspChannelVerified(ch.id, at, ch.slackChannelId, { ...base, at, action: 'notification_channel.verify', before: null, after: { slackChannelId: ch.slackChannelId } });
  if (verified === 'CHANGED') return ok({ ok: false, reason: 'CHANGED' }); // the id was edited during the send: the new id is NOT verified
  if (typeof verified === 'string') throw notFound(); // the row vanished meanwhile (rows are never deleted)
  return ok({ ok: true, verifiedAt: verified.verifiedAt!.toISOString() });
}
