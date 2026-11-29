/**
 * Cover and swap requests (API-CONTRACT §8.3, D-28 shift handover, D-41 roles with the 11/27 exception).
 * POST /rotations/{id}/overrides, POST /rotations/{id}/overrides/{oid}/accept|decline.
 *
 * What the checks inside the write transaction decide is computed by two PURE functions (`planOverrideCreate`, `planOverrideAnswer`) that both
 * stores call with the state they read after taking the locks, the way `evaluateRotationChange` is shared by the rotation writes.
 *
 * LOCK ORDER (both stores; #196 item 6). Create, accept and decline take the same locks in the same order:
 *   1. Rotation row FOR SHARE. PATCH and DELETE take it FOR UPDATE, so they serialize with these writes: a request made during a PATCH is written after the
 *      PATCH commits, or commits before it and is part of the PATCH's protected stretches (and of its preview hash). It cannot be missed.
 *   2. Customer row FOR SHARE (CUSTOMER rotation only), the order PATCH uses. A status change takes Customer FOR UPDATE and no Rotation lock: no cycle.
 *   3. pg_advisory_xact_lock(hashtext('override:' || rotationId)). FOR SHARE locks do not block each other, so two accepts (or an accept and a create) of one
 *      rotation are serialized here: the second one sees the first one's ACCEPTED row.
 *   4. The Override row(s) FOR UPDATE, main row then pair row.
 * A contact delete takes Contact FOR UPDATE only; it meets these writes at the foreign key of the INSERT (KEY SHARE), which ends as BUSY, never as a cycle.
 */
import { holdersBetween, overrideStatusAt, type Override, type Rotation } from '@alarmops/core';
import { customerWide, requireAuth, requireRole, scopeOf, type AuthContext } from './auth.js';
import { ApiError, invalid, isRecord, notFound, ok, validation, type ApiRequest, type ApiResponse } from './http.js';
import type { ApiRepository, NewOverride, OverrideAnswerOutcome, OverrideCreateOutcome, OverrideRecord, RotationState } from './repo.js';
import { busy } from './templatesApi.js';
import { forbidden, narrowed, rejectUnknown, staffOnly, terminated } from './rotationsApi.js';

interface Deps { repo: ApiRepository; now: () => Date }

export const OVERRIDE_REASON_MAX = 500;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** A request nobody answered stops counting this long after it was made (at the latest). */
export const OVERRIDE_TTL_MS = 48 * HOUR_MS;
const RANGE_MAX_DAYS = 62;

// ───────────────────────────── the plan of a write (pure) ─────────────────────────────

/** The part of the state the plans need: the rotation (members, pins) with the Override rows and Leaves as the store read them under the locks. */
export type OverrideWorld = Pick<RotationState, 'rotation' | 'overrides' | 'leaves'>;

const eff = (start: Date, end: Date, now: Date): { start: Date; end: Date } => ({ start: start.getTime() > now.getTime() ? start : now, end });
const overlaps = (a: { start: Date; end: Date }, o: { startAt: Date; endAt: Date }): boolean => o.startAt.getTime() < a.end.getTime() && a.start.getTime() < o.endAt.getTime();
/** The only ACCEPTED-vs-range predicate: create and accept both use it (a SWAP row names its main row). */
const acceptedOverlap = (w: OverrideWorld, ranges: Array<{ start: Date; end: Date }>, except: ReadonlySet<string>): string | null => {
  for (const o of w.overrides) {
    if (o.rotationId !== w.rotation.id || o.status !== 'ACCEPTED' || (o.id !== undefined && except.has(o.id))) continue;
    if (ranges.some((r) => overlaps(r, o))) return o.pairId ?? o.id ?? '';
  }
  return null;
};
const same = (holders: Array<string | null>, who: string): boolean => holders.length === 1 && holders[0] === who;

export type OverrideCreatePlan =
  | { kind: 'OK'; from: string; expiresAt: Date; audit: Record<string, unknown> }
  | { kind: 'OVERLAP'; overrideId: string }
  | { kind: 'NOT_PARTY' }
  | { kind: 'INVALID'; field: string; message: string };

/**
 * The checks of POST /rotations/{id}/overrides that need the stored state (API-CONTRACT §8.3 "검사 순서" step 8), in that order:
 * ACCEPTED overlap, then who is a party, then from ≠ to, then (SWAP) who holds the second range.
 */
export function planOverrideCreate(w: OverrideWorld, n: NewOverride, now: Date): OverrideCreatePlan {
  const r = w.rotation;
  const main = eff(n.startAt, n.endAt, now);
  const swap = n.swap ? eff(n.swap.startAt, n.swap.endAt, now) : null;
  const hit = acceptedOverlap(w, swap ? [main, swap] : [main], new Set());
  if (hit !== null) return { kind: 'OVERLAP', overrideId: hit };
  const holders = holdersBetween(r, w, main.start, main.end);
  let from: string;
  if (n.admin) {
    if (holders.length !== 1 || !holders[0]) return { kind: 'INVALID', field: 'startAt', message: 'Exactly one person must be on shift for the whole range.' };
    from = holders[0];
  } else {
    if (n.callerContactId === null || !same(holders, n.callerContactId)) return { kind: 'NOT_PARTY' };
    from = n.callerContactId;
  }
  if (from === n.toContactId) return { kind: 'INVALID', field: 'toContactId', message: 'toContactId must be somebody else than the person on shift.' };
  if (swap && !same(holdersBetween(r, w, swap.start, swap.end), n.toContactId)) return { kind: 'INVALID', field: 'swapStartAt', message: 'The person asked must be on shift for the whole second range.' };
  // per range: a range that has started by now ends the request at its end, one that has not at its start; and never later than 48 hours after the request
  const limit = (s: Date, e: Date): number => (s.getTime() <= now.getTime() ? e.getTime() : s.getTime());
  const expiresAt = new Date(Math.min(limit(n.startAt, n.endAt), n.swap ? limit(n.swap.startAt, n.swap.endAt) : Infinity, now.getTime() + OVERRIDE_TTL_MS));
  return {
    kind: 'OK', from, expiresAt,
    audit: { rotationId: r.id, kind: n.kind, from, to: n.toContactId, startAt: n.startAt.toISOString(), endAt: n.endAt.toISOString(), swap: n.swap ? { startAt: n.swap.startAt.toISOString(), endAt: n.swap.endAt.toISOString() } : null, expiresAt: expiresAt.toISOString(), reason: n.reason },
  };
}

export type OverrideAnswerPlan =
  | { kind: 'NOT_PENDING'; status: 'ACCEPTED' | 'DECLINED' | 'CANCELLED' | 'EXPIRED' }
  | { kind: 'OVERLAP'; overrideId: string }
  | { kind: 'SHIFT_CHANGED'; range: 'PRIMARY' | 'SWAP' }
  | { kind: 'DECLINE' }
  | { kind: 'ACCEPT'; mainStartAt: Date; pairStartAt: Date | null };

/** The checks of accept and decline inside the transaction (step 8): is it still PENDING; for accept: overlap first, then who holds the range now. */
export function planOverrideAnswer(w: OverrideWorld, main: Override, pair: Override | null, verb: 'accept' | 'decline', now: Date): OverrideAnswerPlan {
  const status = overrideStatusAt(main, now);
  if (status !== 'PENDING') return { kind: 'NOT_PENDING', status: status as 'ACCEPTED' | 'DECLINED' | 'CANCELLED' | 'EXPIRED' };
  if (verb === 'decline') return { kind: 'DECLINE' };
  if (main.fromContactId == null) return { kind: 'SHIFT_CHANGED', range: 'PRIMARY' }; // an old row: who held the shift is not known, so it cannot be checked
  if (main.kind === 'SWAP' && !pair) return { kind: 'SHIFT_CHANGED', range: 'SWAP' }; // the pair row is gone: never a one-way COVER
  const a = eff(main.startAt, main.endAt, now);
  const b = pair ? eff(pair.startAt, pair.endAt, now) : null;
  if (a.start.getTime() >= a.end.getTime() || (b && b.start.getTime() >= b.end.getTime())) return { kind: 'NOT_PENDING', status: 'EXPIRED' };
  const ids = new Set([main.id, pair?.id].filter((x): x is string => typeof x === 'string'));
  const hit = acceptedOverlap(w, b ? [a, b] : [a], ids);
  if (hit !== null) return { kind: 'OVERLAP', overrideId: hit };
  if (!same(holdersBetween(w.rotation, w, a.start, a.end), main.fromContactId)) return { kind: 'SHIFT_CHANGED', range: 'PRIMARY' };
  if (b && !same(holdersBetween(w.rotation, w, b.start, b.end), main.contactId)) return { kind: 'SHIFT_CHANGED', range: 'SWAP' };
  return { kind: 'ACCEPT', mainStartAt: a.start, pairStartAt: b ? b.start : null };
}

// ───────────────────────────── gates ─────────────────────────────

const notParty = (): ApiError => new ApiError(403, 'NOT_PARTY', 'Only the person on shift (or an admin) can ask for this, and only the person asked (or an admin) can answer.');

interface Gate { auth: AuthContext; rotation: Rotation; customerStatus: string | null; admin: boolean }

/** Steps 1-3 of both orders: portal 404, unknown rotation 404, CUSTOMER rotation outside the whole customer 404 (same bytes), MSP rotation + narrowed staff is left to the caller. */
async function rotationGate(req: ApiRequest, deps: Deps, rotationId: string): Promise<Gate & { state: RotationState }> {
  const auth = requireAuth(req);
  staffOnly(auth);
  const state = await deps.repo.rotationState(rotationId);
  if (!state) throw notFound();
  const rotation = state.rotation;
  let customerStatus: string | null = null;
  if (rotation.scope === 'CUSTOMER') {
    const scope = scopeOf(auth);
    if (!rotation.customerId || !customerWide(scope, rotation.customerId)) throw notFound();
    customerStatus = (await deps.repo.orgTree(scope)).customers.find((c) => c.id === rotation.customerId)?.status ?? null;
    if (customerStatus === null) throw notFound();
  }
  // ADMIN here means: not narrowed on an MSP rotation; on a CUSTOMER rotation the whole customer is in range (checked above)
  const admin = auth.role === 'ADMIN' && (rotation.scope === 'CUSTOMER' || !narrowed(auth));
  return { auth, rotation, customerStatus, admin, state };
}

// ───────────────────────────── readers ─────────────────────────────

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

function readTime(b: Record<string, unknown>, field: string, errors: Array<{ field: string; message: string }>): Date | null {
  const v = b[field];
  if (typeof v !== 'string' || !ISO_TIME.test(v) || Number.isNaN(Date.parse(v)) || v.startsWith('0000-')) {
    errors.push({ field, message: `${field} must be an ISO 8601 time with an offset.` });
    return null;
  }
  return new Date(v);
}
function readText(v: unknown, field: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v.length > OVERRIDE_REASON_MAX || CONTROL.test(v)) throw invalid(field, `${field} must be text of at most ${OVERRIDE_REASON_MAX} characters without control characters.`);
  return v;
}

/** The body of the response (and of every state read): the main row of a request, SWAP with its second range. */
export function overrideBody(o: OverrideRecord, now: Date): Record<string, unknown> {
  return {
    id: o.id, rotationId: o.rotationId, kind: o.kind, status: overrideStatusAt({ status: o.status, expiresAt: o.expiresAt }, now),
    startAt: o.startAt.toISOString(), endAt: o.endAt.toISOString(),
    swap: o.swap ? { startAt: o.swap.startAt.toISOString(), endAt: o.swap.endAt.toISOString() } : null,
    from: o.fromContactId ? { contactId: o.fromContactId, name: o.fromName ?? o.fromContactId } : null,
    to: { contactId: o.contactId, name: o.contactName ?? o.contactId },
    reason: o.reason, requestedAt: o.requestedAt?.toISOString() ?? null, expiresAt: o.expiresAt?.toISOString() ?? null, respondedAt: o.respondedAt?.toISOString() ?? null,
  };
}

// ───────────────────────────── POST /rotations/{id}/overrides ─────────────────────────────

export async function createOverride(req: ApiRequest, deps: Deps, rotationId: string): Promise<ApiResponse> {
  const g = await rotationGate(req, deps, rotationId);
  const { auth, rotation } = g;
  if (rotation.scope === 'MSP' && narrowed(auth)) throw forbidden();
  requireRole(auth, 'OPERATOR');
  const contactId = await deps.repo.contactIdForUser(auth.userId);
  if (!g.admin && !contactId) throw notParty(); // before the body: who is not a party learns nothing from the body checks
  if (!isRecord(req.body)) throw invalid('body', 'Body must be a JSON object.');
  const b = req.body;
  const swapAllowed = b.kind === 'SWAP' ? ['swapStartAt', 'swapEndAt'] : [];
  rejectUnknown(b, ['kind', 'startAt', 'endAt', 'toContactId', 'reason', ...swapAllowed]);
  const errors: Array<{ field: string; message: string }> = [];
  if (b.kind !== 'COVER' && b.kind !== 'SWAP') errors.push({ field: 'kind', message: 'kind must be COVER or SWAP.' });
  const now = deps.now();
  const limit = now.getTime() + RANGE_MAX_DAYS * DAY_MS;
  const range = (a: string, z: string): { startAt: Date; endAt: Date } | null => {
    const s = readTime(b, a, errors); const e = readTime(b, z, errors);
    if (!s || !e) return null;
    if (s.getTime() >= e.getTime()) { errors.push({ field: a, message: `${a} must be before ${z}.` }, { field: z, message: `${z} must be after ${a}.` }); return null; }
    if (e.getTime() <= now.getTime()) errors.push({ field: z, message: `${z} must be in the future.` });
    else if (e.getTime() > limit) errors.push({ field: z, message: `${z} must be at most ${RANGE_MAX_DAYS} days ahead.` });
    return { startAt: s, endAt: e };
  };
  const main = range('startAt', 'endAt');
  const swap = b.kind === 'SWAP' ? range('swapStartAt', 'swapEndAt') : null;
  if (main && swap && swap.startAt.getTime() < main.endAt.getTime() && main.startAt.getTime() < swap.endAt.getTime()) {
    errors.push({ field: 'swapStartAt', message: 'The second range must not overlap the first.' }, { field: 'swapEndAt', message: 'The second range must not overlap the first.' });
  }
  const to = b.toContactId;
  if (typeof to !== 'string' || !to || to.length > 200 || CONTROL.test(to) || !(await deps.repo.rotationMembersOk(rotation.customerId, [to]))) {
    errors.push({ field: 'toContactId', message: 'toContactId must be an active person who can be paged for this rotation.' });
  }
  let reason: string | null = null;
  try { reason = readText(b.reason, 'reason'); } catch (e) { if (e instanceof ApiError) errors.push({ field: 'reason', message: `reason must be text of at most ${OVERRIDE_REASON_MAX} characters without control characters.` }); else throw e; }
  if (errors.length || !main || typeof to !== 'string') throw validation(errors.length ? errors : [{ field: 'body', message: 'Invalid body.' }]);
  if (g.customerStatus === 'TERMINATED') throw terminated();
  const n: NewOverride = {
    rotationId, kind: b.kind as 'COVER' | 'SWAP', startAt: main.startAt, endAt: main.endAt, toContactId: to, swap: swap ?? null, reason,
    callerContactId: contactId, admin: g.admin, actorId: auth.userId, at: now,
  };
  const out: OverrideCreateOutcome = await deps.repo.createOverride(n, {
    at: now, actorType: 'USER', actorId: auth.userId, action: 'override.request', targetType: 'Override', before: null, after: null, requestId: req.requestId,
  });
  if (out === 'BUSY') throw busy();
  if (out === 'NOT_FOUND') throw notFound();
  if (out === 'CUSTOMER_TERMINATED') throw terminated();
  if (out === 'NOT_PARTY') throw notParty();
  if (out === 'BAD_TARGET') throw invalid('toContactId', 'toContactId must be an active person who can be paged for this rotation.');
  if ('overlap' in out) throw new ApiError(409, 'OVERRIDE_OVERLAP', 'Another accepted request already covers part of this time.', { overrideId: out.overlap });
  if ('invalid' in out) throw invalid(out.invalid.field, out.invalid.message);
  const rec = await deps.repo.overrideRecord(rotationId, out.id);
  if (!rec) throw notFound();
  return ok(overrideBody(rec, now), {}, 201);
}

// ───────────────────────────── accept, decline ─────────────────────────────

async function answer(req: ApiRequest, deps: Deps, rotationId: string, overrideId: string, verb: 'accept' | 'decline'): Promise<ApiResponse> {
  const auth = requireAuth(req);
  staffOnly(auth);
  // the rotation gate first (portal 404, unknown/out-of-scope rotation 404): nothing about the override id is read before it, so an id that exists costs the same as one that does not
  const g = await rotationGate(req, deps, rotationId);
  const { rotation } = g;
  // the second row of a SWAP is not addressable: it is the same 404 as an id that does not exist
  const rec = await deps.repo.overrideRecord(rotationId, overrideId);
  if (!rec || rec.pairId !== null) throw notFound();
  const contactId = await deps.repo.contactIdForUser(auth.userId);
  const receiver = contactId !== null && contactId === rec.contactId;
  if (rotation.scope === 'MSP' && narrowed(auth) && !receiver) throw forbidden();
  requireRole(auth, 'OPERATOR');
  if (!g.admin && !receiver) throw notParty();
  let note: string | null = null;
  if (verb === 'accept') {
    if (req.body !== undefined && req.body !== null) {
      if (!isRecord(req.body)) throw invalid('body', 'Body must be empty or {}.');
      rejectUnknown(req.body, []);
    }
  } else {
    if (req.body !== undefined && req.body !== null && !isRecord(req.body)) throw invalid('body', 'Body must be a JSON object.');
    const b = (req.body ?? {}) as Record<string, unknown>;
    rejectUnknown(b, ['note']);
    note = readText(b.note, 'note');
  }
  if (g.customerStatus === 'TERMINATED') throw terminated();
  const now = deps.now();
  const out: OverrideAnswerOutcome = await deps.repo.answerOverride({ rotationId, overrideId, verb, note, actorId: auth.userId, at: now }, {
    at: now, actorType: 'USER', actorId: auth.userId, action: `override.${verb}`, targetType: 'Override', before: null, after: null, requestId: req.requestId,
  });
  if (out === 'BUSY') throw busy();
  if (out === 'NOT_FOUND') throw notFound();
  if (out === 'CUSTOMER_TERMINATED') throw terminated();
  if (out === 'BAD_TARGET') throw invalid('toContactId', 'The person asked (or, for a swap, the person who asked) is no longer an active person who can be paged for this rotation.');
  if (typeof out === 'object') {
    if ('notPending' in out) throw new ApiError(409, 'OVERRIDE_NOT_PENDING', 'This request is not waiting for an answer any more.', { status: out.notPending });
    if ('overlap' in out) throw new ApiError(409, 'OVERRIDE_OVERLAP', 'Another accepted request already covers part of this time.', { overrideId: out.overlap });
    throw new ApiError(409, 'SHIFT_CHANGED', 'The person on shift changed since the request was made.', { range: out.shiftChanged });
  }
  const done = await deps.repo.overrideRecord(rotationId, overrideId);
  if (!done) throw notFound();
  return ok(overrideBody(done, now));
}

export const acceptOverride = (req: ApiRequest, deps: Deps, rotationId: string, overrideId: string): Promise<ApiResponse> => answer(req, deps, rotationId, overrideId, 'accept');
export const declineOverride = (req: ApiRequest, deps: Deps, rotationId: string, overrideId: string): Promise<ApiResponse> => answer(req, deps, rotationId, overrideId, 'decline');
