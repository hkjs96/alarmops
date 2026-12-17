import type { Role } from "./api/types";
import { roleAtLeast } from "./roles";

/**
 * MSP-wide changes (responder templates, creating a customer, MSP Slack channels, user and staff management) need an ADMIN whose range is
 * all customers: GET /me `mspWide === true` AND role ADMIN (API-CONTRACT, GET /me). The server decides (403 FORBIDDEN); this keeps the
 * buttons honest. `mspWide` absent (an older server) or false closes them. No React or server-only imports: pages, client components and tests share it.
 */
export interface MspWideUser { role: Role; kind?: "INTERNAL" | "CUSTOMER"; mspWide?: boolean }

export const canManageMspWide = (me: MspWideUser): boolean => me.kind !== "CUSTOMER" && roleAtLeast(me.role, "ADMIN") && me.mspWide === true;

/** an internal ADMIN whose range is narrowed: the only case the new reason is shown for (other roles keep their role wording) */
export const narrowedAdmin = (me: MspWideUser): boolean => me.kind !== "CUSTOMER" && roleAtLeast(me.role, "ADMIN") && me.mspWide !== true;

/** shown where a button is off because the range is narrowed (the role is fine) */
export const MSP_WIDE_NARROWED = "Accounts limited to some customers cannot change MSP-wide settings. Ask an admin with access to all customers.";
/** the same, as a short sentence after a refused request (403 FORBIDDEN) */
export const MSP_WIDE_FORBIDDEN = "Only an admin with access to all customers can do this. Nothing was changed.";

/** why an MSP-wide change is not offered ("what" starts the sentence for the role case), or null when it is */
export function mspWideReason(me: MspWideUser, what: string): string | null {
  if (canManageMspWide(me)) return null;
  if (me.kind === "CUSTOMER") return `${what} is not available in the read-only view.`;
  if (!roleAtLeast(me.role, "ADMIN")) {
    const n: Record<Role, string> = { ADMIN: "Admin", OPERATOR: "Operator", VIEWER: "Viewer" };
    return `${what} needs the Admin role. You are signed in as ${n[me.role]}.`;
  }
  return MSP_WIDE_NARROWED;
}
