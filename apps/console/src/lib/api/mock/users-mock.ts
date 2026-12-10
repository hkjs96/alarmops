/**
 * Mock of API-CONTRACT 8.4 "구현 메모 #69": GET/POST /users, PATCH /users/{id} (D-55), with the contract's rules so the
 * console and its e2e can cover them without the backend:
 *   - ADMIN with all customers only (other staff 403, a portal user 404); e-mail only masked ("h•••@msp.example")
 *   - POST: staff = INTERNAL + role, portal user = CUSTOMER + exactly one customer (always VIEWER); duplicate e-mail
 *     (case-insensitive) 409 ALREADY_EXISTS; unknown keys and bad values 400 VALIDATION_FAILED
 *   - PATCH: role | status ACTIVE|DISABLED | customerId (portal only) | clearGoogleSub (true only); the same value is a
 *     200 without a write; 403 FORBIDDEN for your own role / status / Google link; 409 LAST_ADMIN (the last ACTIVE
 *     all-customer ADMIN cannot be demoted or disabled); 409 CONTACT_LINKED (a portal user with a linked contact cannot
 *     move to another customer)
 * Fixture people: Haeun (the default admin, the one you are signed in as), Junho (a second admin), Minjae, Sora, Dana
 * (disabled), and portal users Yuna (Mirae Pay, linked to a contact), Jiho (Daon Retail), Mina (Hanbit, pending).
 */
import { ApiError } from "../client";
import type { NewUserInput, Role, UserItem, UserListQuery, UserPatchInput } from "../types";
import type { FxCustomer } from "./scope-fixtures";
import type { FxPaging } from "./paging-fixtures";
import { recordLinkChange, type LinkLogStore } from "./link-log-mock";

interface Row extends Omit<UserItem, "contactName"> { email: string; contactLinked: boolean }
export interface UsersStore { rows: Row[]; seq: number }

const row = (id: string, name: string, email: string, kind: Row["kind"], role: Role, status: Row["status"], extra: Partial<Row> = {}): Row => ({
  id, name, email, kind, customerId: null, role, status, emailMasked: mask(email), googleBound: false, lastLoginAt: null, createdAt: "2026-10-01T00:00:00Z", contactId: null, contactLinked: false, ...extra,
});
const mask = (e: string) => `${e[0]!.toLowerCase()}•••@${e.split("@").pop()}`;

export function createUsersStore(): UsersStore {
  return {
    seq: 0,
    rows: [
      row("usr_haeun", "Haeun Kim", "haeun@msp.example", "INTERNAL", "ADMIN", "ACTIVE", { googleBound: true, lastLoginAt: "2026-11-18T00:30:00Z", contactId: "ct_haeun" }),
      row("usr_junho", "Junho Park", "junho@msp.example", "INTERNAL", "ADMIN", "ACTIVE", { googleBound: true, lastLoginAt: "2026-11-17T08:10:00Z", contactId: "ct_junho" }),
      row("usr_minjae", "Minjae Lee", "minjae@msp.example", "INTERNAL", "OPERATOR", "ACTIVE", { googleBound: true, lastLoginAt: "2026-11-18T01:05:00Z", contactId: "ct_minjae" }),
      row("usr_sora", "Sora Yoon", "sora@msp.example", "INTERNAL", "VIEWER", "ACTIVE", { contactId: "ct_sora" }),
      row("usr_dana", "Dana Choi", "dana@msp.example", "INTERNAL", "OPERATOR", "DISABLED", { googleBound: true, lastLoginAt: "2026-09-02T05:00:00Z" }),
      // the login of the dev user `operator-nolink`: linked to nobody, so it is the one the link e2e works on (an OPERATOR: ACTIVE admins stay two)
      row("usr_nolink_op", "Robin Operator", "robin@msp.example", "INTERNAL", "OPERATOR", "ACTIVE"),
      row("usr_portal", "Yuna Seo", "yuna@mirae.example", "CUSTOMER", "VIEWER", "ACTIVE", { customerId: "cus_mirae", googleBound: true, lastLoginAt: "2026-11-16T03:00:00Z", contactLinked: true }),
      row("usr_jiho", "Jiho Han", "jiho@daon.example", "CUSTOMER", "VIEWER", "ACTIVE", { customerId: "cus_daon", lastLoginAt: "2026-11-10T03:00:00Z" }),
      row("usr_mina", "Mina Oh", "mina@hanbit.example", "CUSTOMER", "VIEWER", "PENDING", { customerId: "cus_hanbit" }),
    ],
  };
}

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?=.{3,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const ROLES: readonly string[] = ["VIEWER", "OPERATOR", "ADMIN"];
/** a portal user never has a contact (the API sends null whatever is stored) */
const linkedId = (r: Row) => (r.kind === "INTERNAL" ? r.contactId : null);
const makeView = (paging: FxPaging) => (r: Row): UserItem => ({
  id: r.id, name: r.name, kind: r.kind, customerId: r.customerId, role: r.kind === "CUSTOMER" ? "VIEWER" : r.role, status: r.status,
  emailMasked: r.emailMasked, googleBound: r.googleBound, lastLoginAt: r.lastLoginAt, createdAt: r.createdAt,
  contactId: linkedId(r), contactName: linkedId(r) ? (paging.contacts[linkedId(r)!]?.name ?? null) : null,
  contactActive: linkedId(r) !== null && paging.contacts[linkedId(r)!] !== undefined && paging.contacts[linkedId(r)!]!.active !== false,
});

export function createUsersApi(deps: {
  store: UsersStore; customers: FxCustomer[]; paging: FxPaging; terminated: () => Set<string>;
  me: { id: string; name?: string; role: Role; kind?: "INTERNAL" | "CUSTOMER"; scoped?: boolean }; now: () => string;
  /** the login/staff link record GET /user-contact-links reads, and the full-precision clock its rows are stamped with */
  links?: { store: LinkLogStore; at: () => string }; err: (status: number, code: string, message: string, details?: Record<string, unknown>) => ApiError;
}) {
  const { store, me, err } = deps;
  const view = makeView(deps.paging);
  const invalid = (field: string, message: string) => err(400, "VALIDATION_FAILED", "Validation failed.", { fields: [{ field, message }] });
  /** portal 404, other staff 403 ROLE_REQUIRED, an ADMIN whose range is narrower than all customers 403 FORBIDDEN (API-CONTRACT GET /users) */
  const adminAll = () => {
    if (me.kind === "CUSTOMER") throw err(404, "NOT_FOUND", "Not found.");
    if (me.role !== "ADMIN") throw err(403, "ROLE_REQUIRED", "This action needs the ADMIN role.", { role: "ADMIN" });
    if (me.scoped) throw err(403, "FORBIDDEN", "Only an admin with access to all customers can do this.");
  };
  const liveCustomer = (id: string) => deps.customers.some((c) => c.id === id) && !deps.terminated().has(id);
  /** PATCH { contactId }: link (a Contact id) or unlink (null), sent alone. The order of the checks is the contract's (직원-Contact 연결). */
  const CANNOT_LINK = "This contact cannot be linked: it must be an active MSP staff member.";
  function linkContact(cur: Row, body: Record<string, unknown>, keys: string[]): UserItem {
    const v = body.contactId;
    if (keys.length !== 1 || !(v === null || typeof v === "string")) throw invalid("contactId", "contactId must be a contact id or null, and sent alone.");
    if (cur.kind !== "INTERNAL") throw invalid("contactId", "Portal users are not MSP staff and cannot be linked to a contact.");
    if (v === cur.contactId) return structuredClone(view(cur));
    if (cur.id === me.id) throw err(403, "FORBIDDEN", "You cannot link or unlink your own login.");
    if (v !== null) {
      const k = deps.paging.contacts[v];
      if (!k || k.kind !== "STAFF" || k.active === false) throw invalid("contactId", CANNOT_LINK);
      if (store.rows.some((r) => r.id !== cur.id && r.kind === "INTERNAL" && r.contactId === v)) throw err(409, "ALREADY_EXISTS", "This contact is already linked to another login.");
    }
    const side = (id: string | null) => (id ? { id, name: deps.paging.contacts[id]?.name ?? null } : null);
    const before = cur.contactId;
    cur.contactId = v;
    if (deps.links) recordLinkChange(deps.links.store, deps.links.at(), { id: me.id, name: me.name ?? me.id }, { id: cur.id, name: cur.name }, side(before ?? null), side(v));
    return structuredClone(view(cur));
  }
  const activeAdmins = () => store.rows.filter((r) => r.kind === "INTERNAL" && r.role === "ADMIN" && r.status === "ACTIVE");

  return {
    async listUsers(q: UserListQuery = {}): Promise<{ items: UserItem[] }> {
      adminAll();
      if (q.kind && q.kind !== "INTERNAL" && q.kind !== "CUSTOMER") throw invalid("kind", "kind is INTERNAL or CUSTOMER.");
      if (q.status && !["PENDING", "ACTIVE", "DISABLED"].includes(q.status)) throw invalid("status", "Unknown status.");
      if (q.role && !ROLES.includes(q.role)) throw invalid("role", "Unknown role.");
      if (q.q && q.q.length > 100) throw invalid("q", "q is at most 100 characters.");
      const text = q.q?.trim().toLowerCase();
      const items = store.rows
        .filter((r) => (!q.kind || r.kind === q.kind) && (!q.customerId || r.customerId === q.customerId) && (!q.status || r.status === q.status)
          && (!q.role || view(r).role === q.role) && (!text || r.name.toLowerCase().includes(text) || r.email.includes(text)))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { items: structuredClone(items.map(view)) };
    },

    async createUser(b: NewUserInput): Promise<UserItem> {
      adminAll();
      const body = b as unknown as Record<string, unknown>;
      const unknown = Object.keys(body).filter((k) => !["email", "name", "kind", "role", "customerId", "staffContact"].includes(k) && body[k] !== undefined);
      if (unknown.length) throw err(400, "VALIDATION_FAILED", "Validation failed.", { fields: unknown.map((field) => ({ field, message: "Not accepted here." })) });
      const email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
      if (!email || email.length > 254 || !EMAIL_RE.test(email)) throw invalid("email", "email must be a valid address.");
      const name = typeof b.name === "string" ? b.name.trim() : "";
      if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw invalid("name", "name is required (1-80 characters).");
      if (b.kind !== "INTERNAL" && b.kind !== "CUSTOMER") throw invalid("kind", "kind is INTERNAL or CUSTOMER.");
      let role: Role = "VIEWER";
      let customerId: string | null = null;
      if (b.kind === "INTERNAL") {
        if (!ROLES.includes(b.role as string)) throw invalid("role", "role is ADMIN, OPERATOR or VIEWER.");
        if (b.customerId !== undefined && b.customerId !== null) throw invalid("customerId", "MSP staff see all customers; a customer range cannot be set.");
        role = b.role as Role;
      } else {
        if (b.role !== undefined && b.role !== "VIEWER") throw invalid("role", "Portal users are always VIEWER.");
        if (typeof b.customerId !== "string" || !b.customerId) throw invalid("customerId", "A portal user belongs to exactly one customer: customerId is required.");
        customerId = b.customerId;
      }
      // staffContact (API-CONTRACT "Add user 때 직원 Contact 같이 만들기"): absent / null / false = as before; staff only; keys: slackUserId only
      const sc = (body as { staffContact?: unknown }).staffContact;
      const wantContact = sc !== undefined && sc !== null && sc !== false;
      let slack: string | null = null;
      if (wantContact) {
        if (b.kind !== "INTERNAL") throw invalid("staffContact", "staffContact is for MSP staff only.");
        if (typeof sc !== "object" || Array.isArray(sc) || Object.keys(sc as object).some((k) => k !== "slackUserId")) throw invalid("staffContact", "staffContact accepts only slackUserId.");
        const sl = (sc as { slackUserId?: unknown }).slackUserId;
        if (sl !== undefined && sl !== null && sl !== "") {
          if (typeof sl !== "string" || !/^[UW][A-Z0-9]{2,20}$/.test(sl.trim())) throw invalid("slackUserId", "slackUserId must look like U01ABCDEF.");
          slack = sl.trim();
        }
      }
      if (store.rows.some((r) => r.email === email)) throw err(409, "ALREADY_EXISTS", "A user with this e-mail already exists.");
      if (customerId && !liveCustomer(customerId)) throw invalid("customerId", "No such customer.");
      if (wantContact) {
        // the mock holds only masked contact addresses: the same masked form and the same name stand for the same e-mail
        if (Object.values(deps.paging.contacts).some((c) => c.kind === "STAFF" && c.emailMasked === mask(email) && c.name.toLowerCase() === name.toLowerCase())) throw err(409, "ALREADY_EXISTS", "A staff member with this e-mail already exists. Link that one instead.", { fields: [{ field: "email", message: "A staff member with this e-mail already exists." }] });
        if (slack && deps.paging.staffSlack[slack]) throw err(409, "ALREADY_EXISTS", "This Slack user is already a contact.", { fields: [{ field: "slackUserId", message: "This Slack user is already a contact." }] });
      }
      const r = row(`usr_new${++store.seq}`, name, email, b.kind, role, "ACTIVE", { customerId, createdAt: deps.now() });
      store.rows.push(r);
      if (wantContact) {
        const cid = `ct_staff_new_${Object.keys(deps.paging.contacts).filter((k) => k.startsWith("ct_staff_new_")).length + 1}`;
        deps.paging.contacts[cid] = { id: cid, kind: "STAFF", name, title: "MSP staff", channels: { EMAIL: "UNVERIFIED", ...(slack ? { SLACK: "UNVERIFIED" } : {}) } as never, emailMasked: r.emailMasked };
        if (slack) deps.paging.staffSlack[slack] = cid;
        deps.paging.staffValues[cid] = { email, ...(slack ? { slackUserId: slack } : {}) };
        r.contactId = cid;
      }
      return structuredClone(view(r));
    },

    /**
     * POST /users/{id}/staff-contact: a staff Contact made from the login's name and e-mail, linked at once. 404, 403 (your own login),
     * 400 (slackUserId or a portal user), 409 USER_INACTIVE / ALREADY_LINKED / ALREADY_EXISTS (same e-mail, or a Slack id that is taken).
     * The mock only holds masked contact addresses, so "same e-mail" = the same masked form (first letter + domain) and the same name.
     */
    async createUserStaffContact(id: string, b: { slackUserId?: string }): Promise<{ contactId: string; emailVerified: boolean }> {
      adminAll();
      const cur = store.rows.find((r) => r.id === id);
      if (!cur) throw err(404, "NOT_FOUND", "Not found.");
      if (cur.id === me.id) throw err(403, "FORBIDDEN", "You cannot link or unlink your own login.");
      const body = (b ?? {}) as Record<string, unknown>;
      const extra = Object.keys(body).filter((k) => k !== "slackUserId" && body[k] !== undefined);
      if (extra.length) throw err(400, "VALIDATION_FAILED", "Validation failed.", { fields: extra.map((field) => ({ field, message: "Not accepted here." })) });
      let slack: string | null = null;
      if (body.slackUserId !== undefined && body.slackUserId !== null && body.slackUserId !== "") {
        if (typeof body.slackUserId !== "string" || !/^[UW][A-Z0-9]{2,20}$/.test(body.slackUserId.trim())) throw invalid("slackUserId", "slackUserId must look like U01ABCDEF.");
        slack = body.slackUserId.trim();
      }
      if (cur.kind !== "INTERNAL") throw invalid("id", "Portal users are not MSP staff.");
      if (cur.status === "DISABLED") throw err(409, "USER_INACTIVE", "This login is disabled.");
      if (cur.contactId) throw err(409, "ALREADY_LINKED", "This login is already linked to a staff member.");
      if (Object.values(deps.paging.contacts).some((c) => c.kind === "STAFF" && c.emailMasked === cur.emailMasked && c.name.toLowerCase() === cur.name.toLowerCase())) throw err(409, "ALREADY_EXISTS", "A staff member with this e-mail already exists. Link that one instead.");
      if (slack && deps.paging.staffSlack[slack]) throw err(409, "ALREADY_EXISTS", "This Slack user is already a contact.", { fields: [{ field: "slackUserId", message: "This Slack user is already a contact." }] });
      const cid = `ct_staff_new_${Object.keys(deps.paging.contacts).filter((k) => k.startsWith("ct_staff_new_")).length + 1}`;
      deps.paging.contacts[cid] = { id: cid, kind: "STAFF", name: cur.name, title: "MSP staff", channels: { EMAIL: cur.googleBound ? "VERIFIED" : "UNVERIFIED", ...(slack ? { SLACK: "UNVERIFIED" } : {}) } as never, emailMasked: cur.emailMasked };
      if (slack) deps.paging.staffSlack[slack] = cid;
      deps.paging.staffValues[cid] = { email: cur.email, ...(slack ? { slackUserId: slack } : {}) };
      cur.contactId = cid;
      if (deps.links) recordLinkChange(deps.links.store, deps.links.at(), { id: me.id, name: me.name ?? me.id }, { id: cur.id, name: cur.name }, null, { id: cid, name: cur.name });
      return { contactId: cid, emailVerified: cur.googleBound };
    },

    async patchUser(id: string, b: UserPatchInput): Promise<UserItem> {
      adminAll();
      const cur = store.rows.find((r) => r.id === id);
      if (!cur) throw err(404, "NOT_FOUND", "Not found.");
      const body = b as unknown as Record<string, unknown>;
      const keys = Object.keys(body).filter((k) => body[k] !== undefined);
      const unknown = keys.filter((k) => !["role", "status", "customerId", "clearGoogleSub", "contactId"].includes(k));
      if (unknown.length) throw err(400, "VALIDATION_FAILED", "Validation failed.", { fields: unknown.map((field) => ({ field, message: "Not accepted here." })) });
      if (keys.length === 0) throw invalid("body", "Nothing to change.");
      if (keys.includes("contactId")) return linkContact(cur, body, keys);
      const patch: UserPatchInput = {};
      if ("role" in body) {
        if (!ROLES.includes(body.role as string)) throw invalid("role", "role is ADMIN, OPERATOR or VIEWER.");
        if (cur.kind === "CUSTOMER" && body.role !== "VIEWER") throw invalid("role", "Portal users are always VIEWER.");
        if (body.role !== cur.role) patch.role = body.role as Role;
      }
      if ("status" in body) {
        if (body.status !== "ACTIVE" && body.status !== "DISABLED") throw invalid("status", "status is ACTIVE (activate) or DISABLED.");
        if (body.status !== cur.status) patch.status = body.status;
      }
      if ("customerId" in body) {
        if (cur.kind !== "CUSTOMER") throw invalid("customerId", "MSP staff see all customers; a customer range cannot be set.");
        if (typeof body.customerId !== "string" || !body.customerId) throw invalid("customerId", "customerId must be a customer id.");
        if (body.customerId !== cur.customerId) patch.customerId = body.customerId;
      }
      if ("clearGoogleSub" in body) {
        if (body.clearGoogleSub !== true) throw invalid("clearGoogleSub", "clearGoogleSub can only be true.");
        if (cur.googleBound) patch.clearGoogleSub = true;
      }
      if (cur.id === me.id && (patch.role !== undefined || patch.status === "DISABLED" || patch.clearGoogleSub)) {
        throw err(403, "FORBIDDEN", "You cannot change your own role or status, or reset your own Google account.");
      }
      if (Object.keys(patch).length === 0) return structuredClone(view(cur));
      const losesAdmin = cur.kind === "INTERNAL" && cur.role === "ADMIN" && cur.status === "ACTIVE" && (patch.role !== undefined && patch.role !== "ADMIN" || patch.status === "DISABLED");
      if (losesAdmin && activeAdmins().filter((r) => r.id !== cur.id).length === 0) {
        throw err(409, "LAST_ADMIN", "This is the last active ADMIN with access to all customers. Make another ADMIN first.");
      }
      if (patch.customerId) {
        if (!liveCustomer(patch.customerId)) throw invalid("customerId", "No such customer.");
        if (cur.contactLinked) throw err(409, "CONTACT_LINKED", "This portal user is linked to a contact of the current customer; it cannot move to another customer.");
      }
      if (patch.role) cur.role = patch.role;
      if (patch.status) cur.status = patch.status;
      if (patch.customerId) cur.customerId = patch.customerId;
      if (patch.clearGoogleSub) cur.googleBound = false;
      return structuredClone(view(cur));
    },
  };
}
