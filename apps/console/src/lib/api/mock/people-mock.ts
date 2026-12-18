/**
 * Mock of API-CONTRACT 8.4 "구현 메모 #62": GET /contacts?kind=INTERNAL and POST /contacts with kind INTERNAL (the MSP staff, #209, D-35, D-41).
 * Read and write: ADMIN with all customers only (other staff 403 ROLE_REQUIRED, a portal user 404). The values are never in an answer, only
 * the masked ones. The order of the checks of POST is the one of packages/api contactsApi.ts: role, body object, unknown keys, kind, name,
 * formats (email '' is a 400, phone and Slack '' are "not given"), one channel at least, customerId (INTERNAL has none), Slack id taken (409).
 * A new person is a STAFF contact of the same store GET /staff, the templates, the rotations and Settings › Users read; every channel starts UNVERIFIED.
 */
import type { ApiError } from "../client";
import type { ChannelState, ContactChannelInfo, ContactChannelKey, ContactRecord, NewStaffContactInput, Role } from "../types";
import { directoryOf } from "./paging-mock";
import { revealRule, type RevealMe } from "./reveal-mock";
import type { FxContact, FxPaging } from "./paging-fixtures";
import type { FxCustomer } from "./scope-fixtures";

const KEYS: ContactChannelKey[] = ["SLACK", "EMAIL", "SMS", "VOICE"];
const RANK: Record<Role, number> = { VIEWER: 0, OPERATOR: 1, ADMIN: 2 };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9][0-9 -]{6,18}$/;
const SLACK_RE = /^[UW][A-Z0-9]{8,20}$/;
const maskEmail = (e: string) => { const [l, d] = e.split("@"); return `${l![0]!.toLowerCase()}•••@${d}`; };
const maskPhone = (p: string) => `010-••••-${p.replace(/\D/g, "").slice(-4).padStart(4, "0")}`;
const CONTROL = /[\u0000-\u001f\u007f]/;

export function createPeopleApi(x: {
  customers: FxCustomer[]; paging: FxPaging; me: RevealMe & { scoped?: boolean };
  err: (status: number, code: string, message: string, details?: Record<string, unknown>) => ApiError;
}) {
  const { paging, me, err } = x;
  const invalid = (field: string, message: string) => err(400, "VALIDATION_FAILED", "Validation failed.", { fields: [{ field, message }] });
  /** portal 404, other staff 403 ROLE_REQUIRED. A scoped ADMIN passes here (reads); `writeAll` below refuses its writes. */
  const adminAll = () => {
    if (me.kind === "CUSTOMER") throw err(404, "NOT_FOUND", "Not found.");
    if (RANK[me.role] < RANK.ADMIN) throw err(403, "ROLE_REQUIRED", "This action needs the ADMIN role.", { role: "ADMIN" });
  };

  /** writes on an INTERNAL contact: the real API answers an ADMIN with a narrower range 404, as for a contact outside the range */
  const writeAll = () => { if (me.scoped) throw err(404, "NOT_FOUND", "Not found."); };
  const view = (k: FxContact): ContactRecord => {
    const channels = Object.fromEntries(KEYS.map((key) => {
      const status: ChannelState = k.channels[key] ?? "NOT_SET";
      const info: ContactChannelInfo = { status, via: key === "SLACK" && status === "VERIFIED" ? k.slackVia ?? null : null, at: null, expiresAt: null };
      return [key, info];
    })) as Record<ContactChannelKey, ContactChannelInfo>;
    const mine = x.customers.filter((c) => directoryOf(paging, c).staff.some((s) => s.contactId === k.id));
    const rules = mine.map((c) => revealRule({ me, directory: (cc) => directoryOf(paging, cc) }, c, k));
    return {
      id: k.id, kind: "INTERNAL", name: k.name, active: k.active !== false, emailMasked: k.emailMasked ?? null, phoneMasked: k.phoneMasked ?? null,
      hasSlack: k.channels.SLACK !== undefined && k.channels.SLACK !== "NOT_SET", channels,
      needsAction: KEYS.some((key) => { const s = k.channels[key]; return s !== undefined && s !== "NOT_SET" && s !== "VERIFIED"; }),
      canReveal: rules.some((r) => r.ok && !r.reason), revealRequiresReason: false, customerCount: mine.length,
    };
  };

  /** a customer person from the paging fixtures, in the shape the onboarding list gives (no address value) */
  const customerView = (k: FxContact): ContactRecord => {
    const v = view(k);
    const { customerCount: _drop, ...rest } = v;
    return { ...rest, kind: "CUSTOMER", canReveal: false, revealRequiresReason: true };
  };

  return {
    /** the fixture people of one customer (kind and customerId match); the caller has already passed the onboarding access rules */
    fixtureCustomerContacts(customerId: string): ContactRecord[] {
      return Object.values(paging.contacts).filter((k) => k.kind === "CUSTOMER" && k.customerId === customerId).map(customerView);
    },

    /** POST /contacts/{id}/verify, manual, for a STAFF contact: false = not a staff id (the caller goes on to the customer people). 422 when the channel has no value. */
    verifyStaffManual(id: string, channel: ContactChannelKey): boolean {
      const k = paging.contacts[id];
      if (!k || k.kind !== "STAFF") return false;
      adminAll();
      writeAll();
      const cur = k.channels[channel];
      if (cur === undefined || cur === "NOT_SET") throw err(422, "VALIDATION_FAILED", "That channel has no value to verify.", { fields: [{ field: "channel", message: "No value." }] });
      k.channels[channel] = "VERIFIED";
      return true;
    },

    /**
     * POST /staff/{id}/slack-lookup (#398). Gate as the API: portal 404, below ADMIN 403 ROLE_REQUIRED, a narrowed ADMIN 403 FORBIDDEN, unknown id 404.
     * A staff person with a verified e-mail and no Slack id is linked (VERIFIED, via EMAIL_LOOKUP; the id is made up and never returned); anyone else is
     * `not_eligible`. Deterministic, nothing but { result, reason } comes back.
     */
    async slackLookupStaff(id: string): Promise<{ result: "LINKED" | "NOT_LINKED"; reason: string | null }> {
      if (me.kind === "CUSTOMER") throw err(404, "NOT_FOUND", "Not found.");
      if (RANK[me.role] < RANK.ADMIN) throw err(403, "ROLE_REQUIRED", "This action needs the ADMIN role.", { role: "ADMIN" });
      if (me.scoped) throw err(403, "FORBIDDEN", "Finding people in Slack needs access to all customers.");
      const k = paging.contacts[id];
      if (!k || k.kind !== "STAFF") throw err(404, "NOT_FOUND", "Not found.");
      const slack = k.channels.SLACK;
      if (k.active === false || (slack !== undefined && slack !== "NOT_SET") || k.channels.EMAIL !== "VERIFIED") return { result: "NOT_LINKED", reason: "not_eligible" };
      const sid = `U0LK${id.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12).padEnd(6, "0")}`;
      k.channels.SLACK = "VERIFIED";
      k.slackVia = "EMAIL_LOOKUP";
      paging.staffSlack[sid] = id;
      paging.staffValues[id] = { ...(paging.staffValues[id] ?? {}), slackUserId: sid };
      return { result: "LINKED", reason: null };
    },

    async listStaffContacts(): Promise<{ items: ContactRecord[]; nextCursor: string | null }> {
      adminAll();
      const items = Object.values(paging.contacts).filter((k) => k.kind === "STAFF").sort((a, b) => a.name.localeCompare(b.name)).map(view);
      return { items, nextCursor: null };
    },

    async createStaffContact(input: NewStaffContactInput): Promise<ContactRecord> {
      adminAll();
      if (input === null || typeof input !== "object" || Array.isArray(input)) throw invalid("body", "A JSON object is required.");
      const b = input as unknown as Record<string, unknown>;
      const unknown = Object.keys(b).filter((k) => !["kind", "name", "email", "phone", "slackUserId", "customerId"].includes(k) && b[k] !== undefined);
      if (unknown.length) throw err(400, "VALIDATION_FAILED", "Validation failed.", { fields: unknown.map((field) => ({ field, message: "Not accepted here." })) });
      if (b.kind !== "INTERNAL") throw invalid("kind", "kind is INTERNAL or CUSTOMER.");
      const name = typeof b.name === "string" ? b.name.trim() : "";
      if (!name || name.length > 80 || CONTROL.test(name)) throw invalid("name", "name is required (1-80 characters).");

      const fields: { field: string; message: string }[] = [];
      let email: string | null = null;
      let phone: string | null = null;
      let slack: string | null = null;
      if (b.email !== undefined && b.email !== null) {
        const v = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
        if (v && v.length <= 254 && EMAIL_RE.test(v)) email = v; else fields.push({ field: "email", message: "email is not valid." });
      }
      if (b.phone !== undefined && b.phone !== null) {
        const v = typeof b.phone === "string" ? b.phone.trim() : null;
        if (v === null || (v !== "" && !PHONE_RE.test(v))) fields.push({ field: "phone", message: "phone is not valid." }); else phone = v || null;
      }
      if (b.slackUserId !== undefined && b.slackUserId !== null) {
        const v = typeof b.slackUserId === "string" ? b.slackUserId.trim() : null;
        if (v === null || (v !== "" && !SLACK_RE.test(v))) fields.push({ field: "slackUserId", message: "slackUserId is not valid." }); else slack = v || null;
      }
      if (fields.length) throw err(400, "VALIDATION_FAILED", "Validation failed.", { fields });
      if (!email && !phone && !slack) throw invalid("email", "An e-mail, a phone number or a Slack id is required.");
      if (b.customerId !== undefined && b.customerId !== null) throw invalid("customerId", "MSP staff are not tied to a customer.");
      if (slack && paging.staffSlack[slack]) throw err(409, "ALREADY_EXISTS", "This Slack user is already a contact.");

      const unv: ChannelState = "UNVERIFIED";
      const id = `ct_staff_new_${Object.keys(paging.contacts).filter((k) => k.startsWith("ct_staff_new_")).length + 1}`;
      paging.contacts[id] = {
        id, kind: "STAFF", name, title: "MSP staff",
        channels: { ...(slack ? { SLACK: unv } : {}), ...(email ? { EMAIL: unv } : {}), ...(phone ? { SMS: unv, VOICE: unv } : {}) },
        ...(email ? { emailMasked: maskEmail(email) } : {}), ...(phone ? { phoneMasked: maskPhone(phone) } : {}),
      };
      if (slack) paging.staffSlack[slack] = id;
      paging.staffValues[id] = { ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...(slack ? { slackUserId: slack } : {}) };
      return view(paging.contacts[id]!);
    },

    /**
     * PATCH /contacts/{id} for a STAFF contact (API-CONTRACT 8.4 "구현 메모 #62"). false = not a staff id (the caller goes on). The order of the checks is the
     * one of packages/api contactsApi.ts patchContact. email '' is a 400 (null clears it); phone and Slack '' or null clear them. A channel whose value really
     * changed (trim, then exactly equal) goes back to UNVERIFIED; one that is cleared becomes NOT_SET. The answer is the masked view.
     */
    async patchStaffContact(id: string, input: unknown): Promise<ContactRecord | false> {
      const k = paging.contacts[id];
      if (!k || k.kind !== "STAFF") return false;
      adminAll();
      writeAll();
      if (input === null || typeof input !== "object" || Array.isArray(input)) throw invalid("body", "A JSON object is required.");
      const b = input as Record<string, unknown>;
      const unknown = Object.keys(b).filter((key) => !["name", "email", "phone", "slackUserId", "active"].includes(key) && b[key] !== undefined);
      if (unknown.length) throw err(400, "VALIDATION_FAILED", "Validation failed.", { fields: unknown.map((field) => ({ field, message: "Not accepted here." })) });
      const cur = paging.staffValues[id] ?? {};
      // undefined = not sent, null = clear, string = the new trimmed value
      let email: string | null | undefined;
      let phone: string | null | undefined;
      let slack: string | null | undefined;
      if (b.email !== undefined) {
        if (b.email === null) email = null;
        else {
          const v = typeof b.email === "string" ? b.email.trim() : "";
          if (!v || v.length > 200 || !EMAIL_RE.test(v)) throw invalid("email", "email is not valid.");
          email = v;
        }
      }
      if (b.phone !== undefined) {
        if (b.phone === null) phone = null;
        else {
          const v = typeof b.phone === "string" ? b.phone.trim() : null;
          if (v === null || (v !== "" && !PHONE_RE.test(v))) throw invalid("phone", "phone is not valid.");
          phone = v || null;
        }
      }
      if (b.slackUserId !== undefined) {
        if (b.slackUserId === null) slack = null;
        else {
          const v = typeof b.slackUserId === "string" ? b.slackUserId.trim() : null;
          if (v === null || (v !== "" && !SLACK_RE.test(v))) throw invalid("slackUserId", "slackUserId is not valid.");
          slack = v || null;
        }
      }
      let name: string | undefined;
      if (b.name !== undefined) {
        name = typeof b.name === "string" ? b.name.trim() : "";
        if (!name || name.length > 80 || CONTROL.test(name)) throw invalid("name", "name is required (1-80 characters).");
      }
      if (b.active !== undefined && typeof b.active !== "boolean") throw invalid("active", "active is true or false.");
      if (name === undefined && email === undefined && phone === undefined && slack === undefined && b.active === undefined) throw invalid("body", "Nothing to change.");
      const nextEmail = email === undefined ? cur.email : email ?? undefined;
      const nextPhone = phone === undefined ? cur.phone : phone ?? undefined;
      const nextSlack = slack === undefined ? cur.slackUserId : slack ?? undefined;
      if (!nextEmail && !nextPhone && !nextSlack) throw invalid("email", "A contact needs an e-mail, a phone number or a Slack id.");
      const emailChanged = email !== undefined && (email ?? undefined) !== cur.email;
      const phoneChanged = phone !== undefined && (phone ?? undefined) !== cur.phone;
      const slackChanged = slack !== undefined && (slack ?? undefined) !== cur.slackUserId;
      if (slackChanged && slack && paging.staffSlack[slack] && paging.staffSlack[slack] !== id) {
        // the API's 409 for a taken Slack id has no `details` (contactsApi.ts); ApiError would default them to {}
        const e = err(409, "ALREADY_EXISTS", "This Slack user is already a contact.");
        (e as { details?: unknown }).details = undefined;
        throw e;
      }

      const unv: ChannelState = "UNVERIFIED";
      if (name !== undefined) k.name = name;
      if (typeof b.active === "boolean") k.active = b.active;
      if (emailChanged) {
        if (email) k.channels.EMAIL = unv; else delete k.channels.EMAIL;
        k.emailMasked = email ? maskEmail(email) : undefined;
      }
      if (phoneChanged) {
        if (phone) { k.channels.SMS = unv; k.channels.VOICE = unv; } else { delete k.channels.SMS; delete k.channels.VOICE; }
        k.phoneMasked = phone ? maskPhone(phone) : undefined;
      }
      if (slackChanged) {
        delete k.slackVia;
        if (cur.slackUserId) delete paging.staffSlack[cur.slackUserId];
        if (slack) { k.channels.SLACK = unv; paging.staffSlack[slack] = id; } else delete k.channels.SLACK;
      }
      const next: { email?: string; phone?: string; slackUserId?: string } = {};
      if (nextEmail) next.email = nextEmail;
      if (nextPhone) next.phone = nextPhone;
      if (nextSlack) next.slackUserId = nextSlack;
      paging.staffValues[id] = next;
      return view(k);
    },
  };
}
