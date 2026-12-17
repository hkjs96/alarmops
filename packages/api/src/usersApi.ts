/**
 * API-CONTRACT §8.4 users (hkjs96/alarmops#69, D-55). ADMIN with the all-customer range only; portal users never see these routes (404).
 *   GET   /users              list (filters kind, customerId, status, role, q) — e-mail masked, like contacts
 *   POST  /users              create: INTERNAL (MSP staff: ADMIN | OPERATOR | VIEWER, all customers) or CUSTOMER (portal user of exactly one customer, VIEWER)
 *   GET   /users/{id}
 *   PATCH /users/{id}         role | status (ACTIVE | DISABLED) | customerId (portal users) | clearGoogleSub
 * Rules the store enforces atomically: e-mail unique (case-insensitive, stored lower-case); never demote / disable the last ACTIVE ADMIN
 * (409 LAST_ADMIN). Rules here: nobody changes their own role, status or Google binding (403 FORBIDDEN). Users are never deleted (their
 * id is in audit rows and reveal logs): DISABLED is the end state. No e-mail address is written to an audit row or a log; the response
 * carries `emailMasked` only.
 */
import { narrowed, requireAuth, requireRole, type AuthContext, type Role } from './auth.js';
import { ApiError, decodeCursor, encodeCursor, invalid, isCleanId, isIsoInstant, isRecord, limitOf, notFound, ok, q, validation, withoutUndefined, type ApiRequest, type ApiResponse } from './http.js';
import { SLACK_ID_RE } from './contactsApi.js';
import { maskEmail } from './peopleApi.js';
import { busy } from './templatesApi.js';
import { trySlackAutoLink, type SlackLinkDeps } from './slackLink.js';
import type { ApiRepository, UserContactLinkFilter, UserFilter, UserPatch, UserRecord, UserStatusValue } from './repo.js';

interface Deps extends SlackLinkDeps { repo: ApiRepository; now: () => Date }

const ROLES: readonly Role[] = ['VIEWER', 'OPERATOR', 'ADMIN'];
const STATUSES: readonly UserStatusValue[] = ['PENDING', 'ACTIVE', 'DISABLED'];
const NAME_MAX = 80;
const CONTROL = /[\u0000-\u001f\u007f]/;
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?=.{3,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Trimmed, lower-case address, or null when it is not a plausible address. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const e = raw.trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}
export const emailDomain = (email: string): string => email.slice(email.lastIndexOf('@') + 1);

/** Only the MSP ADMIN with the all-customer range; for everybody else the route does not exist or is forbidden (portal 404, other staff 403). */
function adminAll(req: ApiRequest): AuthContext {
  const auth = requireAuth(req);
  if (auth.kind !== 'INTERNAL') throw notFound();
  requireRole(auth, 'ADMIN');
  if (narrowed(auth)) throw new ApiError(403, 'FORBIDDEN', 'Managing users needs access to all customers.');
  return auth;
}

export function userView(u: UserRecord) {
  return {
    id: u.id, name: u.name, kind: u.kind, customerId: u.customerId,
    role: u.kind === 'CUSTOMER' ? 'VIEWER' : u.role, status: u.status, emailMasked: maskEmail(u.email) ?? '', googleBound: u.googleBound,
    lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null, createdAt: u.createdAt.toISOString(),
    contactId: u.kind === 'INTERNAL' ? u.contactId : null, contactName: u.kind === 'INTERNAL' ? u.contactName : null, contactActive: u.kind === 'INTERNAL' && u.contactId !== null && u.contactActive, // a portal user's own Contact is not a staff link
  };
}

export async function listUsers(req: ApiRequest, deps: Deps): Promise<ApiResponse> {
  adminAll(req);
  const f: UserFilter = {};
  const kind = q(req, 'kind'); if (kind !== undefined) { if (kind !== 'INTERNAL' && kind !== 'CUSTOMER') throw invalid('kind', 'kind is INTERNAL or CUSTOMER.'); f.kind = kind; }
  const status = q(req, 'status'); if (status !== undefined) { if (!(STATUSES as readonly string[]).includes(status)) throw invalid('status', 'Unknown status.'); f.status = status as UserStatusValue; }
  const role = q(req, 'role'); if (role !== undefined) { if (!(ROLES as readonly string[]).includes(role)) throw invalid('role', 'Unknown role.'); f.role = role as Role; }
  const customerId = q(req, 'customerId'); if (customerId !== undefined) f.customerId = customerId;
  const text = q(req, 'q'); if (text !== undefined) { if (text.length > 100) throw invalid('q', 'q is at most 100 characters.'); f.q = text; }
  return ok({ items: (await deps.repo.listUsers(f)).map(userView) });
}

export async function getUser(req: ApiRequest, deps: Deps, id: string): Promise<ApiResponse> {
  adminAll(req);
  const u = await deps.repo.findUser(id);
  if (!u) throw notFound();
  return ok(userView(u));
}

export async function createUser(req: ApiRequest, deps: Deps): Promise<ApiResponse> {
  const auth = adminAll(req);
  if (!isRecord(req.body)) throw invalid('body', 'Body must be a JSON object.');
  const b = withoutUndefined(req.body);
  const unknown = Object.keys(b).filter((k) => !['email', 'name', 'kind', 'role', 'customerId', 'staffContact'].includes(k));
  if (unknown.length) throw validation(unknown.map((field) => ({ field, message: 'Not accepted here.' })));
  const email = normalizeEmail(b.email);
  if (!email) throw invalid('email', 'email must be a valid address.');
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > NAME_MAX || CONTROL.test(name)) throw invalid('name', `name is required (1-${NAME_MAX} characters).`);
  if (b.kind !== 'INTERNAL' && b.kind !== 'CUSTOMER') throw invalid('kind', 'kind is INTERNAL or CUSTOMER.');
  let role: Role;
  let customerId: string | null = null;
  if (b.kind === 'INTERNAL') {
    if (!(ROLES as readonly unknown[]).includes(b.role)) throw invalid('role', 'role is ADMIN, OPERATOR or VIEWER.');
    if (b.customerId !== undefined && b.customerId !== null) throw invalid('customerId', 'MSP staff see all customers; a customer range cannot be set.');
    role = b.role as Role;
  } else {
    if (b.role !== undefined && b.role !== 'VIEWER') throw invalid('role', 'Portal users are always VIEWER.');
    if (typeof b.customerId !== 'string' || !b.customerId) throw invalid('customerId', 'A portal user belongs to exactly one customer: customerId is required.');
    role = 'VIEWER';
    customerId = b.customerId;
  }
  // #281: a staff Contact together with the user (absent / false / null: the old behaviour, no link)
  let slackUserId: string | null | undefined;
  if (b.staffContact !== undefined && b.staffContact !== null && b.staffContact !== false) {
    if (b.kind !== 'INTERNAL') throw invalid('staffContact', 'Only MSP staff get a staff contact.');
    slackUserId = readStaffContact(b.staffContact, 'staffContact');
  }
  const at = deps.now();
  const r = await deps.repo.createUser({
    email, name, customerId, role, status: 'ACTIVE',
    ...(slackUserId !== undefined ? { staffContact: { slackUserId, now: at, audit: { at, actorType: 'USER' as const, actorId: auth.userId, action: 'user.contact.create_link', targetType: 'User', before: { contactId: null }, after: null, requestId: req.requestId } } } : {}),
  }, {
    at, actorType: 'USER', actorId: auth.userId, action: 'user.create', targetType: 'User', before: null,
    after: { kind: b.kind, role, status: 'ACTIVE', customerId }, requestId: req.requestId,
  });
  if (r === 'BUSY') throw busy();
  if (r === 'STAFF_EMAIL_EXISTS') throw new ApiError(409, 'ALREADY_EXISTS', STAFF_EMAIL_TAKEN, { field: 'email' });
  if (r === 'SLACK_EXISTS') throw new ApiError(409, 'ALREADY_EXISTS', SLACK_TAKEN, { field: 'slackUserId' });
  if (r === 'EMAIL_EXISTS') throw new ApiError(409, 'ALREADY_EXISTS', 'A user with this e-mail already exists.');
  if (r === 'NO_SUCH_CUSTOMER') throw invalid('customerId', 'No such customer.');
  return ok(userView(r), { location: `/api/v1/users/${r.id}` }, 201);
}

export async function patchUser(req: ApiRequest, deps: Deps, id: string): Promise<ApiResponse> {
  const auth = adminAll(req);
  const cur = await deps.repo.findUser(id);
  if (!cur) throw notFound();
  if (!isRecord(req.body)) throw invalid('body', 'Body must be a JSON object.');
  const b = withoutUndefined(req.body);
  const unknown = Object.keys(b).filter((k) => !['role', 'status', 'customerId', 'clearGoogleSub', 'contactId'].includes(k));
  if (unknown.length) throw validation(unknown.map((field) => ({ field, message: 'Not accepted here.' })));
  if (Object.keys(b).length === 0) throw invalid('body', 'Nothing to change.');
  if ('contactId' in b) return patchUserContact(req, deps, auth, cur, b);
  const patch: UserPatch = {};
  if ('role' in b) {
    if (!(ROLES as readonly unknown[]).includes(b.role)) throw invalid('role', 'role is ADMIN, OPERATOR or VIEWER.');
    if (cur.kind === 'CUSTOMER' && b.role !== 'VIEWER') throw invalid('role', 'Portal users are always VIEWER.');
    if (b.role !== cur.role) patch.role = b.role as Role;
  }
  if ('status' in b) {
    if (b.status !== 'ACTIVE' && b.status !== 'DISABLED') throw invalid('status', 'status is ACTIVE (activate) or DISABLED.');
    if (b.status !== cur.status) patch.status = b.status;
  }
  if ('customerId' in b) {
    if (cur.kind !== 'CUSTOMER') throw invalid('customerId', 'MSP staff see all customers; a customer range cannot be set.');
    if (typeof b.customerId !== 'string' || !b.customerId) throw invalid('customerId', 'customerId must be a customer id.');
    if (b.customerId !== cur.customerId) patch.customerId = b.customerId;
  }
  if ('clearGoogleSub' in b) {
    if (b.clearGoogleSub !== true) throw invalid('clearGoogleSub', 'clearGoogleSub can only be true.');
    if (cur.googleBound) patch.clearGoogleSub = true;
  }
  // Nobody changes their own role, disables themselves or resets their own Google binding (another ADMIN does).
  if (cur.id === auth.userId && (patch.role !== undefined || patch.status === 'DISABLED' || patch.clearGoogleSub)) throw new ApiError(403, 'FORBIDDEN', 'You cannot change your own role or status, or reset your own Google account.');
  if (Object.keys(patch).length === 0) return ok(userView(cur)); // nothing differs: no write, no audit row
  const before: Record<string, unknown> = {}; const after: Record<string, unknown> = {};
  if (patch.role) { before.role = cur.role; after.role = patch.role; }
  if (patch.status) { before.status = cur.status; after.status = patch.status; }
  if (patch.customerId) { before.customerId = cur.customerId; after.customerId = patch.customerId; }
  if (patch.clearGoogleSub) { before.googleBound = true; after.googleBound = false; }
  const r = await deps.repo.updateUser(id, patch, { at: deps.now(), actorType: 'USER', actorId: auth.userId, action: 'user.update', targetType: 'User', before, after, requestId: req.requestId });
  if (r === 'NOT_FOUND') throw notFound();
  if (r === 'LAST_ADMIN') throw new ApiError(409, 'LAST_ADMIN', 'This is the last active ADMIN with access to all customers. Make another ADMIN first.');
  if (r === 'NO_SUCH_CUSTOMER') throw invalid('customerId', 'No such customer.');
  if (r === 'CONTACT_LINKED') throw new ApiError(409, 'CONTACT_LINKED', 'This portal user is linked to a contact of the current customer; it cannot move to another customer.');
  if (r === 'EMAIL_EXISTS') throw new ApiError(409, 'ALREADY_EXISTS', 'Conflict.');
  return ok(userView(r));
}

const CONTACT_UNUSABLE = 'This contact cannot be linked: it must be an active internal contact.';

/** PATCH { contactId } (alone): link, move or unlink the staff User's Contact. The link is a permission input (Responder), so nobody changes their own. */
async function patchUserContact(req: ApiRequest, deps: Deps, auth: AuthContext, cur: UserRecord, b: Record<string, unknown>): Promise<ApiResponse> {
  if (Object.keys(b).length > 1) throw invalid('contactId', 'contactId must be sent alone.');
  const want = b.contactId;
  if (want !== null && (typeof want !== 'string' || !want)) throw invalid('contactId', 'contactId must be a contact id or null.');
  if (cur.kind !== 'INTERNAL') throw invalid('contactId', 'Only MSP staff can be linked to a contact.');
  if (want === cur.contactId) return ok(userView(cur)); // nothing differs: no write, no audit row
  if (cur.id === auth.userId) throw new ApiError(403, 'FORBIDDEN', 'You cannot change your own contact link (another ADMIN does).');
  const r = await deps.repo.setUserContact(cur.id, want, { at: deps.now(), actorType: 'USER', actorId: auth.userId, action: want === null ? 'user.contact.unlink' : 'user.contact.link', targetType: 'User', before: { contactId: cur.contactId }, after: { contactId: want }, requestId: req.requestId });
  if (r === 'NOT_FOUND') throw notFound();
  if (r === 'NOT_INTERNAL') throw invalid('contactId', 'Only MSP staff can be linked to a contact.');
  if (r === 'INVALID_CONTACT') throw invalid('contactId', CONTACT_UNUSABLE);
  if (r === 'CONTACT_TAKEN') throw new ApiError(409, 'ALREADY_EXISTS', 'This contact is linked to another user.');
  if (r === 'BUSY') throw busy();
  return ok(userView(r));
}

// ───────────────────────────── POST /users/{id}/staff-contact (#281) ─────────────────────────────

const STAFF_EMAIL_TAKEN = 'A staff member with this e-mail already exists. Link that one instead.';
const SLACK_TAKEN = 'That Slack user is already linked to another contact.';

/**
 * The body of a staff Contact request, one reader for `POST /users/{id}/staff-contact` (the body itself, errors on the key) and `POST /users { staffContact }`
 * (the nested object, errors on `staffContact`). Only `slackUserId` is accepted: name and e-mail come from the User row. Returns the Slack id or null.
 */
function readStaffContact(raw: unknown, wrapper: string | null): string | null {
  if (!isRecord(raw)) throw invalid(wrapper ?? 'body', wrapper ? 'staffContact must be an object or false.' : 'Body must be a JSON object.');
  const b = withoutUndefined(raw);
  const unknown = Object.keys(b).filter((k) => k !== 'slackUserId');
  if (unknown.length) throw validation(unknown.map((field) => ({ field: wrapper ?? field, message: 'Not accepted here.' })));
  if (!('slackUserId' in b) || b.slackUserId === null) return null;
  const v = typeof b.slackUserId === 'string' ? b.slackUserId.trim() : undefined;
  if (v === undefined || (v !== '' && !SLACK_ID_RE.test(v))) throw invalid('slackUserId', 'slackUserId must look like U01ABCDEF.');
  return v || null;
}

/**
 * Creates the staff Contact of a login from the User row (name, e-mail) and links it, in one transaction. The caller sends at most a Slack id; no
 * name or e-mail is accepted, so the new Contact can only describe the login it is linked to. Nobody creates their own (the link is a permission input).
 * Order: unknown User 404, body 400, portal user 400, self 403, then the store's checks under the User row lock (DISABLED, already linked, same staff e-mail, Slack id).
 */
export async function createStaffContact(req: ApiRequest, deps: Deps, id: string): Promise<ApiResponse> {
  const auth = adminAll(req);
  const cur = await deps.repo.findUser(id);
  if (!cur) throw notFound();
  const slackUserId = readStaffContact(req.body ?? {}, null);
  if (cur.kind !== 'INTERNAL') throw invalid('contactId', 'Only MSP staff can be linked to a contact.');
  if (cur.id === auth.userId) throw new ApiError(403, 'FORBIDDEN', 'You cannot create your own staff contact (another ADMIN does).');
  const r = await deps.repo.createStaffContact(cur.id, slackUserId, deps.now(), { at: deps.now(), actorType: 'USER', actorId: auth.userId, action: 'user.contact.create_link', targetType: 'User', before: { contactId: null }, after: null, requestId: req.requestId }, 'manual');
  if (r === 'NOT_FOUND') throw notFound();
  if (r === 'NOT_INTERNAL') throw invalid('contactId', 'Only MSP staff can be linked to a contact.');
  if (r === 'USER_INACTIVE') throw new ApiError(409, 'USER_INACTIVE', 'This user is disabled.');
  if (r === 'ALREADY_LINKED') throw new ApiError(409, 'ALREADY_LINKED', 'This user is already linked to a contact.');
  if (r === 'EMAIL_EXISTS') throw new ApiError(409, 'ALREADY_EXISTS', STAFF_EMAIL_TAKEN);
  if (r === 'SLACK_EXISTS') throw new ApiError(409, 'ALREADY_EXISTS', SLACK_TAKEN, { field: 'slackUserId' });
  if (r === 'BUSY') throw busy();
  // #332: the request is committed. The Slack attempt cannot change the answer (it never throws and has its own time limit).
  if (r.emailVerified) await trySlackAutoLink(deps, r.contactId, 'staff_add');
  return ok({ contactId: r.contactId, emailVerified: r.emailVerified }, {}, 201);
}

// ───────────────────────────── GET /user-contact-links (D-35 ⑤) ─────────────────────────────

interface LinkCursor { t: string; id: string }
/** A filter id is the plain id of a User / Contact: letters, digits, `_` and `-` only (no space, slash or markup). */
const isPlainId = (v: unknown): v is string => isCleanId(v) && /^[A-Za-z0-9_-]+$/.test(v);
const isLinkCursor = (v: unknown): v is LinkCursor => isRecord(v) && isIsoInstant(v.t) && isCleanId(v.id);

/** The link / unlink history of staff User <-> Contact. Read only; ids and names, never a Contact value. */
export async function listUserContactLinks(req: ApiRequest, deps: Deps): Promise<ApiResponse> {
  adminAll(req); // portal 404, VIEWER / OPERATOR 403 ROLE_REQUIRED, narrowed ADMIN 403 FORBIDDEN: all before the input is looked at
  const limit = limitOf(req);
  const after = decodeCursor(q(req, 'cursor'), isLinkCursor);
  const f: UserContactLinkFilter = { limit };
  if (after) f.after = after;
  const action = q(req, 'action');
  if (action !== undefined) { if (action !== 'LINK' && action !== 'UNLINK') throw invalid('action', 'action is LINK or UNLINK.'); f.action = action; }
  for (const k of ['userId', 'contactId', 'actorUserId'] as const) {
    const v = q(req, k);
    if (v !== undefined) { if (!isPlainId(v)) throw invalid(k, `${k} is not valid.`); f[k] = v; }
  }
  const from = q(req, 'from'); const to = q(req, 'to');
  if (from !== undefined) { if (!isIsoInstant(from)) throw invalid('from', 'from must be an ISO instant (…Z).'); f.from = new Date(from); }
  if (to !== undefined) { if (!isIsoInstant(to)) throw invalid('to', 'to must be an ISO instant (…Z).'); f.to = new Date(to); }
  const page = await deps.repo.userContactLinkLog(f);
  const last = page.rows[page.rows.length - 1];
  return ok({
    items: page.rows.map((r) => ({
      id: r.id, at: r.at.toISOString(), action: r.action,
      actor: r.actorType === 'USER' ? { kind: 'USER', id: r.actorId, name: r.actorName } : r.actorType === 'SYSTEM' ? { kind: 'SYSTEM', id: null, name: null } : { kind: r.actorType, id: r.actorId, name: null },
      user: { id: r.userId, name: r.userName }, before: r.beforeContact, after: r.afterContact, via: r.via,
    })),
    nextCursor: page.hasMore && last ? encodeCursor({ t: last.at.toISOString(), id: last.id } satisfies LinkCursor) : null,
  }, { 'cache-control': 'private, no-store' });
}
