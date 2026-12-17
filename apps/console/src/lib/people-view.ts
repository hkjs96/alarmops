/**
 * People › the staff list: one row shape for the two sources (D-41). An ADMIN reads GET /contacts?kind=INTERNAL (masked values, customer count);
 * an OPERATOR or VIEWER reads GET /staff (names and channel states, no values). No server-only imports: the page, the client form and tests use it.
 */
import type { ChannelState, ContactChannelKey, ContactRecord, RotationSummary, StaffSummary } from "./api/types";
import { kstDateTime } from "./format";

export interface PersonRow {
  id: string; name: string;
  channels: Partial<Record<ContactChannelKey, ChannelState>>;
  /** ADMIN only (GET /contacts) */
  customerCount?: number; emailMasked?: string | null; phoneMasked?: string | null;
  /** how the Slack check was made (GET /contacts only; the /staff list has no `via`, so nothing is shown for it) */
  slackVia?: string | null;
}

export const CHANNEL_LABEL: Record<ContactChannelKey, string> = { SLACK: "Slack", EMAIL: "E-mail", SMS: "SMS", VOICE: "Call" };
const ORDER: ContactChannelKey[] = ["SLACK", "EMAIL", "SMS", "VOICE"];

export const fromContact = (c: ContactRecord): PersonRow => ({
  id: c.id, name: c.name, customerCount: c.customerCount ?? 0, emailMasked: c.emailMasked, phoneMasked: c.phoneMasked, slackVia: c.channels.SLACK?.via ?? null,
  channels: Object.fromEntries(ORDER.map((k) => [k, c.channels[k]?.status ?? "NOT_SET"])) as PersonRow["channels"],
});
export const fromStaff = (s: StaffSummary): PersonRow => ({ id: s.contactId, name: s.name, channels: { ...(s.channels ?? {}) } });

/**
 * The "Mark e-mail verified…" button (#282): an ADMIN with access to all customers (`canManage`: a narrowed ADMIN gets 404 on staff writes), a staff e-mail that is there and not verified yet (UNVERIFIED, LINK_SENT or EXPIRED).
 * Other roles read /staff, which has no e-mail value at all; the API refuses them (403) in any case.
 */
export function canVerifyEmail(p: PersonRow, canManage: boolean): boolean {
  const s = p.channels.EMAIL;
  return canManage && Boolean(p.emailMasked) && s !== undefined && s !== "VERIFIED" && s !== "NOT_SET";
}

/** The "Mark Slack verified…" button (#306): a staff Slack id that is there and not verified yet (UNVERIFIED, LINK_SENT or EXPIRED). `canManage`: an ADMIN with all customers. */
export function canVerifySlack(p: PersonRow, canManage: boolean): boolean {
  const s = p.channels.SLACK;
  return canManage && s !== undefined && s !== "VERIFIED" && s !== "NOT_SET";
}

/**
 * The "Find in Slack…" button (#398): an ADMIN with access to all customers (`canManage`: mspWide and GET /users answering), a staff person with NO Slack id
 * (NOT_SET) and a VERIFIED e-mail: the targets of the API's lookup. Anyone else gets a 403 or `not_eligible`, so the button is not offered.
 */
export function canFindInSlack(p: PersonRow, canManage: boolean): boolean {
  return canManage && p.channels.SLACK === "NOT_SET" && p.channels.EMAIL === "VERIFIED";
}

/** The mark "Slack found by e-mail": a Slack that is VERIFIED through the e-mail lookup (not admin:*, not code, not unknown) */
export const slackFoundByEmail = (p: PersonRow): boolean => p.channels.SLACK === "VERIFIED" && p.slackVia === "EMAIL_LOOKUP";

/**
 * "No sign-in linked" (admin only): nobody signs in as this person, so no summary e-mail copy reaches them. `linkedIds` = the staff Contact ids that
 * some login is linked to (GET /users, an admin with all customers); undefined = that read failed or was not allowed, and then nothing is claimed.
 */
export function noSignInLinked(p: PersonRow, linkedIds: ReadonlySet<string> | undefined): boolean {
  return linkedIds !== undefined && !linkedIds.has(p.id);
}

/** a channel that is set but not verified: the person still has something to do (a shape, a name and words; never colour alone) */
export interface Chip { key: ContactChannelKey; text: string; state: ChannelState }
export function chipsOf(p: PersonRow): Chip[] {
  return ORDER.flatMap((key) => {
    const state = p.channels[key];
    if (state === undefined || state === "VERIFIED" || state === "NOT_SET") return [];
    const text = state === "LINK_SENT" ? "Link sent, not confirmed" : state === "EXPIRED" ? "Needs action: link expired" : "Needs action: not verified";
    return [{ key, state, text: `${CHANNEL_LABEL[key]}: ${text}` }];
  });
}

/** the rotations a person is on shift in right now ("until" is not in the past), by the clock the page was given */
export function onShiftNow(rotations: RotationSummary[], nowMs: number): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of rotations) {
    const s = r.onShift;
    if (!s || Date.parse(s.until) <= nowMs) continue;
    out.set(s.contactId, [...(out.get(s.contactId) ?? []), `${r.name} until ${kstDateTime(s.until)}`]);
  }
  return out;
}

/** the address has a list filter that this list does not apply yet (customer, project, service or My customers) */
export function hasUnappliedFilter(sp: Record<string, string | string[] | undefined>): boolean {
  return ["customer", "project", "service", "mine"].some((k) => {
    const v = sp[k];
    return (Array.isArray(v) ? v[0] : v) !== undefined && (Array.isArray(v) ? v[0] : v) !== "";
  });
}
