import { ApiError } from "./api/client";
import type { Role, UserContactLinkQuery } from "./api/types";
import type { SP } from "./query";

/**
 * Input and error words of Settings › Audit log › "Login ↔ staff links" (GET /user-contact-links, D-35 ⑤, #221).
 * The address holds KST days (`from=2026-11-30`); the API wants exact instants with milliseconds, so a day becomes its
 * first and last millisecond in KST. The cursor is the API's opaque base64url value and is only passed on.
 */
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;

/** `YYYY-MM-DD` that is a real calendar day, else undefined */
const realDay = (v: string | undefined): string | undefined => {
  if (!v || !DAY.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : undefined;
};

export interface LinkQuery {
  api: UserContactLinkQuery;
  ui: { action: "LINK" | "UNLINK" | undefined; fromDay: string | undefined; toDay: string | undefined };
  rangeError: string | undefined;
}

export function parseLinkQuery(sp: SP): LinkQuery {
  const a = one(sp.action);
  const action = a === "LINK" || a === "UNLINK" ? a : undefined;
  let fromDay = realDay(one(sp.from));
  let toDay = realDay(one(sp.to));
  let rangeError: string | undefined;
  if (fromDay && toDay && fromDay > toDay) {
    rangeError = "From is later than To. Pick a From date that is on or before the To date.";
    fromDay = undefined;
    toDay = undefined;
  }
  const c = one(sp.cursor);
  const cursor = c && CURSOR.test(c) ? c : undefined;
  const api: UserContactLinkQuery = {
    ...(action ? { action } : {}),
    ...(fromDay ? { from: new Date(`${fromDay}T00:00:00.000+09:00`).toISOString() } : {}),
    ...(toDay ? { to: new Date(`${toDay}T23:59:59.999+09:00`).toISOString() } : {}),
    ...(cursor ? { cursor } : {}),
  };
  return { api, ui: { action, fromDay, toDay }, rangeError };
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
