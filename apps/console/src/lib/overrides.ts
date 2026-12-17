/**
 * Call order › Rotations › Next shifts: who may ask for a cover or a swap, who may answer, and what the screen says about it.
 * Pure: no API, no React. Contract: API-CONTRACT §8.3 `/rotations/{id}/overrides…` (D-41 exception), spec docs/ui/screens/oncall-rotations.md.
 *
 * The rule of the screen is only a guide to what to offer; the API decides who is a party (403 NOT_PARTY) and what it answers wins.
 * Who is on a shift comes from `holders` of the shifts row (pins, accepted requests and leave applied). The `contactId` and `name` of the
 * row are the scheduled holder and are never used here to decide who holds a part of the row.
 */
import { roleReason } from "../components/ShellContext";
import type { Role, RotationShiftOverride, RotationShiftRow } from "./api/types";
import type { Failure } from "./errors";
import { errorText } from "./errors";
import { kstShort } from "./rotations";
import { MSP_WIDE_NARROWED, narrowedAdmin } from "./msp-wide";

import { HORIZON_DAYS, horizonOf } from "./override-horizon";
export { HORIZON_DAYS, horizonOf };
export const REQUEST_TTL_MS = 48 * 3_600_000;

export interface OverrideUser { role: Role; kind?: "INTERNAL" | "CUSTOMER"; contactId?: string | null; mspWide?: boolean }
export type MyRole = "admin" | "operator" | "viewer";
/** admin: ADMIN (a narrowed one, GET /me mspWide≠true, is told apart by msp-wide.ts `narrowedAdmin`). operator: OPERATOR. viewer: the rest (a portal user too). */
export function myRole(me: OverrideUser): MyRole {
  if (me.kind === "CUSTOMER") return "viewer";
  return me.role === "ADMIN" ? "admin" : me.role === "OPERATOR" ? "operator" : "viewer";
}

export const ASK_WHAT = "Asking for a cover or swap";
export const ANSWER_WHAT = "Answering a request";
export const NOT_AVAILABLE_WHY = "Cover and swap are not available right now.";
export const NOT_LINKED_WHY = "Your sign-in is not linked to a person in People, so you have no shifts here.";
export const NO_OWN_SHIFT_WHY = "You have no shift in the next 62 days to give in exchange.";
export const NOBODY_WHY = "Nobody is on this shift.";
export const OLD_REQUEST_WHY = "This request does not record who asked, so it cannot be accepted. Decline it and ask again.";

/** a stretch of one row that one person (or nobody) holds, from now on. `started`: the stretch began before now (its start is moved to now). */
export interface Part { contactId: string | null; name: string | null; start: string; end: string; started: boolean }
const iso = (ms: number): string => new Date(ms).toISOString().replace(".000Z", "Z");

/** the holders of a row, from `now` on; the parts that are over are dropped. [] for a row without `holders`. */
export function futureParts(row: RotationShiftRow, nowMs: number): Part[] {
  const out: Part[] = [];
  for (const h of row.holders ?? []) {
    const a = Date.parse(h.start);
    const b = Date.parse(h.end);
    if (!(b > nowMs)) continue;
    out.push({ contactId: h.contactId, name: h.name, start: a < nowMs ? iso(nowMs) : h.start, end: h.end, started: a <= nowMs });
  }
  return out;
}
/** every part of every row from now on that `who` holds, in time order */
export function partsOf(rows: readonly RotationShiftRow[], who: string | null | undefined, nowMs: number): Part[] {
  if (!who) return [];
  return rows.flatMap((r) => futureParts(r, nowMs).filter((p) => p.contactId === who));
}

export interface ButtonState { shown: boolean; on: boolean; why: string | null }
export interface RowActions {
  cover: ButtonState;
  swap: ButtonState;
  /** Cover or swap: the parts the request can start from (When). Mine; for an admin every part somebody holds. */
  coverParts: Part[];
  /** Swap with me: the parts of this row somebody else holds (When) */
  swapParts: Part[];
  /** the old server: no `holders`. The buttons are off for good, not for a reason that can be changed. */
  unavailable: boolean;
}
const none: ButtonState = { shown: false, on: false, why: null };

/**
 * Which request buttons a row has and whether they are on. `mine` = my parts in the next 62 days (all rows, from `partsOf`).
 * Over rows have none. Off buttons keep their reason.
 */
export function rowActions(row: RotationShiftRow, me: OverrideUser, nowMs: number, mine: readonly Part[]): RowActions {
  if (!row.holders) {
    const off: ButtonState = { shown: true, on: false, why: NOT_AVAILABLE_WHY };
    return { cover: off, swap: off, coverParts: [], swapParts: [], unavailable: true };
  }
  const parts = futureParts(row, nowMs);
  const cid = me.contactId ?? null;
  const role = myRole(me);
  const held = parts.filter((p) => p.contactId !== null);
  const mineHere = cid ? held.filter((p) => p.contactId === cid) : [];
  const others = held.filter((p) => p.contactId !== cid);
  const base = { coverParts: [] as Part[], swapParts: others, unavailable: false };
  if (parts.length === 0) return { cover: none, swap: none, ...base, swapParts: [] };
  if (held.length === 0) return { cover: none, swap: { shown: true, on: false, why: NOBODY_WHY }, ...base, swapParts: [] };

  const coverParts = role === "admin" ? held : mineHere;
  const coverShown = coverParts.length > 0;
  const swapShown = role === "admin" ? others.length > 0 : mineHere.length === 0;
  const viewerWhy = roleReason(me, "OPERATOR", ASK_WHAT);
  // every rotation of this screen is an MSP rotation: the server answers 403 FORBIDDEN to a request from an ADMIN whose range is narrowed (overridesApi createOverride)
  const narrowed = narrowedAdmin(me);
  const narrowedOff: ButtonState = { shown: true, on: false, why: MSP_WIDE_NARROWED };

  const cover: ButtonState = !coverShown ? none : narrowed ? narrowedOff : role === "viewer" ? { shown: true, on: false, why: viewerWhy } : { shown: true, on: true, why: null };
  let swap: ButtonState = none;
  if (swapShown) {
    if (narrowed) swap = narrowedOff;
    else if (role === "viewer") swap = { shown: true, on: false, why: viewerWhy };
    else if (!cid) swap = { shown: true, on: false, why: NOT_LINKED_WHY };
    else if (mine.length === 0) swap = { shown: true, on: false, why: NO_OWN_SHIFT_WHY };
    else swap = { shown: true, on: true, why: null };
  }
  return { cover, swap, coverParts: coverShown ? coverParts : [], swapParts: others, unavailable: false };
}

/**
 * When a request made now stops counting if nobody answers: the earliest of now + 48 h and the limit of every range it names
 * (a shift not yet started: its start; one that has started: its end).
 */
export function expiryOf(nowMs: number, ranges: readonly Pick<Part, "start" | "end" | "started">[]): number {
  return Math.min(nowMs + REQUEST_TTL_MS, ...ranges.map((p) => Date.parse(p.started ? p.end : p.start)));
}
export const kstClock = (iso_: string): string => kstShort(iso_).slice(-5);
/** The end of a stretch inside one day: midnight reads "24:00", not "00:00". A stretch that crosses into another day keeps "00:00". */
export function kstEndClock(start: string, end: string): string {
  const c = kstClock(end);
  if (c !== "00:00") return c;
  const day = (iso_: string): string => kstShort(iso_).slice(0, -6);
  return day(start) === day(new Date(Date.parse(end) - 60_000).toISOString()) ? "24:00" : c;
}
/** "Thu Nov 12 09:00 – Fri Nov 13 09:00 KST" */
export const rangeText = (start: string, end: string): string => `${kstShort(start)} – ${kstShort(end)} KST`;

// ---- a request waiting for an answer ---------------------------------------------------------------------------------------------------

export interface Pending {
  id: string;
  kind: "COVER" | "SWAP";
  /** the range the person asked takes */
  main: RotationShiftOverride;
  /** SWAP: the range the requester takes in exchange (the second row of the request), when it is within the rows read */
  swap: RotationShiftOverride | null;
  /** null for an older request that did not record who asked */
  requester: { contactId: string; name: string } | null;
  to: { contactId: string; name: string };
  /** I am the person asked */
  toMe: boolean;
  accept: ButtonState;
  decline: ButtonState;
}

/**
 * The PENDING requests of the rows, once each (a request that spans two rows is in both), that this user may see: the person asked, or an admin.
 * Nothing at all when a row has no `holders` (a server without cover and swap).
 */
export function pendingFor(rows: readonly RotationShiftRow[], me: OverrideUser): Pending[] {
  if (rows.some((r) => !r.holders)) return [];
  const cid = me.contactId ?? null;
  const role = myRole(me);
  const sides = new Map<string, RotationShiftOverride>();
  for (const r of rows) for (const o of r.overrides) if (o.status === "PENDING" && o.side === "SWAP" && !sides.has(o.id)) sides.set(o.id, o);
  const seen = new Set<string>();
  const out: Pending[] = [];
  for (const r of rows) {
    for (const o of r.overrides) {
      if (o.status !== "PENDING" || o.side !== "MAIN" || seen.has(o.id)) continue;
      seen.add(o.id);
      const toMe = cid !== null && o.toContactId === cid;
      if (role !== "admin" && !toMe) continue;
      const viewerWhy = roleReason(me, "OPERATOR", ANSWER_WHAT);
      const viewer = role === "viewer";
      // an ADMIN whose range is narrowed may answer only a request asked of them; the server answers 403 FORBIDDEN to the rest (overridesApi answer)
      const closed = narrowedAdmin(me) && !toMe;
      const narrowedOff: ButtonState = { shown: true, on: false, why: MSP_WIDE_NARROWED };
      out.push({
        id: o.id, kind: o.kind === "SWAP" ? "SWAP" : "COVER", main: o, swap: sides.get(o.id) ?? null, requester: o.requester,
        to: { contactId: o.toContactId, name: o.name }, toMe,
        accept: closed ? narrowedOff : viewer ? { shown: true, on: false, why: viewerWhy } : !o.requester ? { shown: true, on: false, why: OLD_REQUEST_WHY } : { shown: true, on: true, why: null },
        decline: closed ? narrowedOff : viewer ? { shown: true, on: false, why: viewerWhy } : { shown: true, on: true, why: null },
      });
    }
  }
  return out;
}

/** the line of a banner. The person asked (not an admin) is spoken to; an admin hears who asked whom; an older request names nobody who asked. */
export function bannerText(p: Pending, me: OverrideUser): string {
  const what = p.kind === "SWAP" ? "swap" : "cover";
  const range = rangeText(p.main.startAt, p.main.endAt);
  const swap = p.kind === "SWAP" && p.swap ? ` in exchange for ${rangeText(p.swap.startAt, p.swap.endAt)}` : "";
  if (!p.requester) return `A ${p.kind === "SWAP" ? "Swap" : "Cover"} request for ${range}${swap}${p.toMe && myRole(me) !== "admin" ? "" : `, asked of ${p.to.name}`}`;
  if (p.toMe && myRole(me) !== "admin") return `${p.requester.name} asks you to ${what}: ${range}${swap}`;
  return `${p.requester.name} asked ${p.to.name} to ${what}: ${range}${swap}`;
}
export const expiryText = (o: Pick<RotationShiftOverride, "expiresAt">): string => (o.expiresAt ? `Expires ${kstShort(o.expiresAt)} KST` : "No expiry (older request)");

// ---- what the server says back -----------------------------------------------------------------------------------------------------------

export type OverrideAction = "request" | "accept" | "decline";
const NOT_PENDING: Record<string, string> = {
  ACCEPTED: "Already accepted. Nothing was changed.",
  DECLINED: "Already declined. Nothing was changed.",
  CANCELLED: "The requester cancelled this request. Nothing was changed.",
  EXPIRED: "This request expired before it was answered. Nothing was changed.",
};
/** One fixed sentence per code, chosen by the code (and `details.status` / `details.range`), never the server's own words. A field message of a 400 is shown beside its input, not here. */
export function overrideErrorText(f: Failure, o: { action: OverrideAction; me: OverrideUser; to?: string }): string {
  const d = f.details ?? {};
  switch (f.code) {
    case "OVERRIDE_OVERLAP": return "Another accepted request already covers part of this time. Nothing was changed.";
    case "SHIFT_CHANGED":
      return d.range === "SWAP"
        ? "The other shift changed since the request was made. Nothing was changed. Decline it and ask again."
        : "The person on shift changed since the request was made. Nothing was changed. Decline it and ask again.";
    case "OVERRIDE_NOT_PENDING": return (typeof d.status === "string" ? NOT_PENDING[d.status] : undefined) ?? "This request is no longer open. Nothing was changed.";
    case "NOT_PARTY": return "Only the person on shift (or an admin) can ask, and only the person asked (or an admin) can answer. Nothing was changed.";
    case "ROLE_REQUIRED": return roleReason(o.me, "OPERATOR", o.action === "request" ? ASK_WHAT : ANSWER_WHAT);
    case "FORBIDDEN": return "You don't have access to change this rotation. Nothing was changed.";
    case "BUSY": return "The rotation is busy. Nothing was changed. Try again.";
    case "VALIDATION_FAILED": {
      const fields = Array.isArray(d.fields) ? (d.fields as { field?: unknown }[]) : [];
      if (o.action !== "request" && fields.some((x) => x.field === "toContactId")) return `${o.to ?? "The person asked"} can no longer be paged for this rotation. Nothing was changed.`;
      return o.action === "request" ? "Not sent. Check the form. Nothing was changed." : "Not changed. The request is no longer valid. Nothing was changed.";
    }
    default: return errorText(f, { what: o.action === "request" ? ASK_WHAT : ANSWER_WHAT });
  }
}
/** the message of each field of a 400, by the name of the input it belongs to */
export function fieldMessages(f: Failure): Record<string, string> {
  const out: Record<string, string> = {};
  const fields = Array.isArray(f.details?.fields) ? (f.details!.fields as { field?: unknown; message?: unknown }[]) : [];
  for (const x of fields) if (typeof x.field === "string" && typeof x.message === "string" && !(x.field in out)) out[x.field] = x.message;
  return out;
}
