import { ApiError, type ConsoleApi } from "../client";
import type { Paginated, UserContactLinkEntry, UserContactLinkQuery } from "../types";

/**
 * Mock of GET /user-contact-links (API-CONTRACT 8.4, D-35 ⑤, #221), with the backend's checks in the backend's order:
 * a portal user 404, a non-ADMIN 403 ROLE_REQUIRED, an ADMIN with a narrower range 403 FORBIDDEN, and only then the
 * filters (400 VALIDATION_FAILED naming the field). An empty query value is the same as no key (packages/api/src/http.ts q()).
 * Rows never carry a contact value; only names and ids.
 */
export interface LinkLogStore { rows: UserContactLinkEntry[]; seq: number }
type Side = { id: string; name: string | null };

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const PLAIN_ID = /^[A-Za-z0-9_-]+$/;
const CURSOR_CHARS = /^[A-Za-z0-9_-]{1,512}$/;

/** The backend's isIsoInstant: `YYYY-MM-DDTHH:MM:SS.mmmZ`, a real date, not year 0000. */
export function isIsoInstant(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) || v.startsWith("0000-")) return false;
  const d = new Date(v);
  return !Number.isNaN(d.getTime()) && d.toISOString() === v;
}

const toB64Url = (s: string): string => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64Url = (s: string): string => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};
export const encodeLinkCursor = (t: string, id: string): string => toB64Url(JSON.stringify({ t, id }));
export function decodeLinkCursor(c: string): { t: string; id: string } | null {
  try {
    const o: unknown = JSON.parse(fromB64Url(c));
    if (typeof o !== "object" || o === null) return null;
    const { t, id } = o as { t?: unknown; id?: unknown };
    return typeof t === "string" && typeof id === "string" && isIsoInstant(t) && id.length > 0 && id.length <= 200 ? { t, id } : null;
  } catch { return null; }
}

/** newest first: at desc, then id desc (plain string compare, as the backend) */
const newer = (a: UserContactLinkEntry, b: UserContactLinkEntry) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

export function createLinkLogStore(): LinkLogStore {
  const rows: UserContactLinkEntry[] = [];
  const haeun = { kind: "USER", id: "usr_haeun", name: "Haeun Kim" };
  const junho = { kind: "USER", id: "usr_junho", name: "Junho Park" };
  const system = { kind: "SYSTEM", id: null, name: null };
  const logins: [string, string][] = [["usr_minjae", "Minjae Lee"], ["usr_sora", "Sora Yoon"], ["usr_dana", "Dana Choi"], ["usr_haeun", "Haeun Kim"]];
  const staff: [string, string][] = [["ct_minjae", "Minjae Lee"], ["ct_sora", "Sora Yoon"], ["ct_hyunwoo", "Hyunwoo Ahn"], ["ct_eunji", "Eunji Kwon"], ["ct_jiwoo", "Jiwoo Han"]];
  const side = (p: [string, string]): Side => ({ id: p[0], name: p[1] });
  let n = 0;
  const add = (at: string, action: "LINK" | "UNLINK", actor: UserContactLinkEntry["actor"], user: Side, before: Side | null, after: Side | null) => {
    rows.push({ id: `ucl_seed_${String(++n).padStart(3, "0")}`, at, action, actor: { ...actor }, user, before, after });
  };
  // 90 changes, one every 3 hours from 2026-10-20 (to 2026-10-31): link, replace, unlink in turn, by Haeun or Junho. 60 of them are LINK rows, so Action=LINK is more than one default page (50)
  for (let i = 0; i < 90; i++) {
    const at = new Date(Date.parse("2026-10-20T00:00:00.000Z") + i * 3 * 3600_000 + (i % 7) * 1000 + (i % 5)).toISOString();
    const u = side(logins[i % logins.length]!);
    const a = side(staff[i % staff.length]!), b = side(staff[(i + 1) % staff.length]!);
    const actor = i % 3 === 0 ? junho : haeun;
    if (i % 3 === 0) add(at, "LINK", actor, u, null, a);
    else if (i % 3 === 1) add(at, "LINK", actor, u, a, b);
    else add(at, "UNLINK", actor, u, a, null);
  }
  // done by the system (not a person), and a login without a name
  add("2026-11-04T01:00:00.000Z", "UNLINK", system, { id: "usr_dana", name: "Dana Choi" }, side(staff[0]!), null);
  add("2026-11-04T01:00:01.000Z", "LINK", system, { id: "usr_noname", name: null }, null, side(staff[1]!));
  // the edges of a KST day (2026-11-05 KST ends at 14:59:59.999Z)
  add("2026-11-05T14:59:59.999Z", "LINK", haeun, { id: "usr_sora", name: "Sora Yoon" }, null, side(staff[2]!));
  add("2026-11-05T15:00:00.000Z", "UNLINK", haeun, { id: "usr_sora", name: "Sora Yoon" }, side(staff[2]!), null);
  // Rows relative to the moment the store is made, so "Last 24 hours" and "Last 7 days" always have something to show (#229).
  // (A dev server left running for days moves them out of the window.) Never about usr_nolink_op: the KST-day checks filter on that login.
  const now = Date.now();
  const HOUR = 3_600_000;
  const rel = (ago: number, action: "LINK" | "UNLINK", actor: UserContactLinkEntry["actor"], user: Side, before: Side | null, after: Side | null) =>
    add(new Date(now - ago).toISOString(), action, actor, user, before, after);
  rel(1 * HOUR, "LINK", haeun, side(logins[0]!), null, side(staff[0]!));
  rel(3 * HOUR, "LINK", junho, side(logins[1]!), side(staff[1]!), side(staff[2]!));
  rel(6 * HOUR, "UNLINK", haeun, side(logins[2]!), side(staff[3]!), null);
  rel(9 * HOUR, "UNLINK", system, side(logins[2]!), side(staff[0]!), null);
  rel(12 * HOUR, "LINK", system, { id: "usr_noname", name: null }, null, side(staff[1]!));
  // 2 to 6 days ago: more than one page (50) in "Last 7 days"
  for (let i = 0; i < 55; i++) {
    const u = side(logins[i % logins.length]!);
    const a = side(staff[i % staff.length]!), b = side(staff[(i + 2) % staff.length]!);
    const at = 2 * 86_400_000 + i * 2 * HOUR + (i % 5) * 1000;
    if (i % 3 === 0) rel(at, "LINK", haeun, u, null, a);
    else if (i % 3 === 1) rel(at, "LINK", junho, u, a, b);
    else rel(at, "UNLINK", haeun, u, a, null);
  }
  return { rows, seq: 0 };
}

export interface LinkLogDeps {
  store: LinkLogStore;
  me: { kind?: "INTERNAL" | "CUSTOMER"; role: string; scoped?: boolean };
  err: (status: number, code: string, message: string, details?: Record<string, unknown>) => ApiError;
}

/** What PATCH /users {contactId} writes when the link really changes (the backend writes the same one audit row). */
export function recordLinkChange(store: LinkLogStore, at: string, actor: { id: string; name: string }, user: Side, before: Side | null, after: Side | null): void {
  store.rows.push({ id: `ucl_new_${String(++store.seq).padStart(6, "0")}`, at, action: after ? "LINK" : "UNLINK", actor: { kind: "USER", id: actor.id, name: actor.name }, user, before, after });
}

export function createLinkLogApi(deps: LinkLogDeps): Pick<ConsoleApi, "listUserContactLinks"> {
  const { store, me, err } = deps;
  const invalid = (field: string, message: string) => err(400, "VALIDATION_FAILED", "Validation failed.", { fields: [{ field, message }] });
  return {
    async listUserContactLinks(q: UserContactLinkQuery = {}): Promise<Paginated<UserContactLinkEntry>> {
      if (me.kind === "CUSTOMER") throw err(404, "NOT_FOUND", "Not found.");
      if (me.role !== "ADMIN") throw err(403, "ROLE_REQUIRED", "This action needs the ADMIN role.", { role: "ADMIN" });
      if (me.scoped) throw err(403, "FORBIDDEN", "This list needs an ADMIN with access to all customers.");

      // an empty value is no key
      const raw = (k: keyof UserContactLinkQuery): string | undefined => {
        const v = q[k];
        return v === undefined || v === null || String(v) === "" ? undefined : String(v);
      };
      let limit = DEFAULT_LIMIT;
      const l = raw("limit");
      if (l !== undefined) {
        if (!/^\d{1,4}$/.test(l) || Number(l) < 1) throw invalid("limit", "limit is a whole number of at least 1.");
        limit = Math.min(Number(l), MAX_LIMIT);
      }
      const action = raw("action");
      if (action !== undefined && action !== "LINK" && action !== "UNLINK") throw invalid("action", "action is LINK or UNLINK.");
      for (const k of ["userId", "contactId", "actorUserId"] as const) {
        const v = raw(k);
        if (v !== undefined && (v.length > 200 || !PLAIN_ID.test(v))) throw invalid(k, `${k} is a plain id.`);
      }
      const from = raw("from"), to = raw("to");
      if (from !== undefined && !isIsoInstant(from)) throw invalid("from", "from is an ISO instant with milliseconds, ending in Z.");
      if (to !== undefined && !isIsoInstant(to)) throw invalid("to", "to is an ISO instant with milliseconds, ending in Z.");
      let after: { t: string; id: string } | null = null;
      const c = raw("cursor");
      if (c !== undefined) {
        after = CURSOR_CHARS.test(c) ? decodeLinkCursor(c) : null;
        if (!after) throw invalid("cursor", "cursor is not valid.");
      }

      const [uid, cid, aid] = [raw("userId"), raw("contactId"), raw("actorUserId")];
      const fromMs = from ? Date.parse(from) : null, toMs = to ? Date.parse(to) : null;
      const rows = store.rows.filter((r) => {
        if (action && r.action !== action) return false;
        if (uid && r.user.id !== uid) return false;
        if (cid && r.before?.id !== cid && r.after?.id !== cid) return false;
        if (aid && r.actor.id !== aid) return false;
        const t = Date.parse(r.at);
        return (fromMs === null || t >= fromMs) && (toMs === null || t <= toMs);
      }).sort(newer);
      let start = 0;
      if (after) {
        const key = { at: after.t, id: after.id } as UserContactLinkEntry;
        start = rows.findIndex((r) => newer(key, r) < 0);
        if (start < 0) start = rows.length;
      }
      const page = rows.slice(start, start + limit);
      const last = page[page.length - 1];
      return structuredClone({ items: page, nextCursor: last && start + limit < rows.length ? encodeLinkCursor(last.at, last.id) : null });
    },
  };
}
