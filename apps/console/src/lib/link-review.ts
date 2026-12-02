import { ApiError } from "./api/client";
import type { Role, UserContactLinkQuery } from "./api/types";
import { CURSOR, parseAuditRange, type AuditRange } from "./audit-range";
import { isId } from "./validate";
import type { SP } from "./query";

/**
 * Input and error words of Settings › Audit log › "Login ↔ staff links" (GET /user-contact-links, D-35 ⑤, #221).
 * The Period comes from lib/audit-range.ts (shared with the reveal view). The cursor is the API's opaque base64url value and is only passed on.
 */
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

export interface LinkQuery {
  api: UserContactLinkQuery;
  ui: { action: "LINK" | "UNLINK" | undefined; userId: string | undefined; contactId: string | undefined; actorUserId: string | undefined; range: AuditRange; fromDay: string | undefined; toDay: string | undefined; asof: string | undefined };
  rangeError: string | undefined;
}

export function parseLinkQuery(sp: SP, now: number = Date.now()): LinkQuery {
  const a = one(sp.action);
  const action = a === "LINK" || a === "UNLINK" ? a : undefined;
  const p = parseAuditRange(sp, now);
  const c = one(sp.cursor);
  const cursor = c && CURSOR.test(c) ? c : undefined;
  const id = (k: string) => { const v = one(sp[k]); return isId(v) ? v : undefined; };
  const userId = id("userId"), contactId = id("contactId"), actorUserId = id("actorUserId");
  const api: UserContactLinkQuery = {
    ...(action ? { action } : {}),
    ...(userId ? { userId } : {}),
    ...(contactId ? { contactId } : {}),
    ...(actorUserId ? { actorUserId } : {}),
    ...(p.apiFrom ? { from: p.apiFrom } : {}),
    ...(p.apiTo ? { to: p.apiTo } : {}),
    ...(cursor ? { cursor } : {}),
  };
  return { api, ui: { action, userId, contactId, actorUserId, range: p.range, fromDay: p.fromDay, toDay: p.toDay, asof: p.asof }, rangeError: p.rangeError };
}

const ROLE_LABEL: Record<Role, string> = { ADMIN: "Admin", OPERATOR: "Operator", VIEWER: "Viewer" };

/** True when the read was refused for who the person is (403). Then the filters have nothing to filter and are not drawn. */
export const linkAccessDenied = (e: unknown): boolean => e instanceof ApiError && e.status === 403;

/**
 * The words for a failed read of the link log: what is needed, who you are signed in as, and what to do next.
 * Never says anything was sent; the log only records.
 */
export function linkErrorMessage(e: unknown, role?: Role): string {
  if (e instanceof ApiError) {
    if (e.status === 403 && e.code === "ROLE_REQUIRED") {
      const who = role ? ` You are signed in as ${ROLE_LABEL[role]}.` : "";
      return `The link log needs the Admin role.${who} Ask an Admin to review link changes.`;
    }
    if (e.status === 403) return "The link log covers every customer; your access is limited to some customers. Ask an Admin with access to all customers.";
    if (e.status === 400) return "Some filters were not valid. Clear the filters and try again.";
  }
  return "Could not load the link log. Try again.";
}
