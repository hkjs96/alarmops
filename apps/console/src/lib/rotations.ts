/**
 * Call order › Rotations: the words and the rules the screen and its server actions share. Pure: no API, no React.
 * Spec: docs/ui/screens/oncall-rotations.md. Contract: API-CONTRACT §8.3 `/rotations` and "로테이션 쓰기 규칙".
 */
import { errorText, type ErrorContext, type Failure } from "./errors";
import type { RotationChange, RotationHandover, RotationPreview } from "./api/types";

export const NAME_MAX = 80;
export const MEMBERS_MAX = 50;
export const WHAT = "Changing a rotation";
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** what the screen edits: the name, the people in order, the handover time (the cadence is shown, never edited) */
export interface RotationDraft { name: string; members: string[]; handover: RotationHandover }

const sameHandover = (a: RotationHandover, b: RotationHandover): boolean => a.minute === b.minute && (a.dow ?? null) === (b.dow ?? null);
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((m, i) => b[i] === m);

/**
 * Only what differs from the saved rotation, or null when nothing does. The order of the people is a change. The cadence is never
 * part of it, whatever the objects carry: a cadence cannot change (make a new rotation).
 */
export function buildChange(original: RotationDraft, draft: RotationDraft): RotationChange | null {
  const change: RotationChange = {};
  const name = draft.name.trim();
  if (name !== original.name) change.name = name;
  if (!sameList(original.members, draft.members)) change.members = [...draft.members];
  if (!sameHandover(original.handover, draft.handover)) change.handover = { minute: draft.handover.minute, ...(draft.handover.dow !== undefined ? { dow: draft.handover.dow } : {}) };
  return Object.keys(change).length ? change : null;
}

export const customersText = (n: number): string => (n === 1 ? "1 customer" : `${n} customers`);
export const saveLabel = (n: number): string => `Save rotation for ${customersText(n)}`;
export const peopleText = (n: number): string => (n === 1 ? "1 person" : `${n} people`);

/** minute of the KST day → "09:00" */
export const hhmm = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
/** "09:00" → 540, null when it is not a time */
export function parseHhmm(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const [h, mi] = [Number(m[1]), Number(m[2])];
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}
export const handoverText = (cadence: "DAILY" | "WEEKLY", h: RotationHandover): string =>
  cadence === "WEEKLY" ? `${DAY_NAMES[h.dow ?? 0]} ${hhmm(h.minute)} KST` : `${hhmm(h.minute)} KST every day`;

export function draftProblems(d: { name: string; members: string[] }): { name?: string; members?: string } {
  const out: { name?: string; members?: string } = {};
  const n = d.name.trim();
  if (!n) out.name = "Enter a name.";
  else if (n.length > NAME_MAX) out.name = `Use at most ${NAME_MAX} characters.`;
  if (d.members.length < 1) out.members = "Add at least one person.";
  else if (d.members.length > MEMBERS_MAX) out.members = `A rotation has at most ${MEMBERS_MAX} people.`;
  return out;
}

/** a preview belongs to exactly one draft */
export const draftKey = (d: RotationDraft): string => JSON.stringify([d.name.trim(), d.members, d.handover.minute, d.handover.dow ?? null]);

export type PreviewState =
  | { status: "idle" }
  | { status: "loading"; key: string }
  | { status: "ready"; key: string; preview: RotationPreview }
  | { status: "error"; key: string; message: string };

export const VERSION_CONFLICT_TEXT = "Not saved. Someone else changed this in the meantime. Nothing was changed. Reload to see their change.";

const FIELD: Record<string, string> = {
  name: `Enter a name of 1 to ${NAME_MAX} characters.`,
  members: `A rotation has 1 to ${MEMBERS_MAX} active staff, each one once.`,
  handover: "Choose a handover time, and for a weekly rotation a weekday.",
  cadence: "The cadence can't change. Create a new rotation instead.",
  previewHash: "Look at the preview of this change first.",
};

/** The sentence for a failed rotation action: one fixed English sentence per code, never the server's own words. */
export function rotationErrorText(f: Failure, ctx: ErrorContext = {}): string {
  switch (f.code) {
    case "PREVIEW_STALE": return "Not saved. The rotation, its cover requests or the customers that use it changed after the preview. Nothing was changed. We previewed it again: check it, then save.";
    case "VERSION_CONFLICT": return VERSION_CONFLICT_TEXT;
    case "IN_USE": return "Not deleted. Call orders still use this rotation. Nothing was deleted. Remove it from those call orders first.";
    case "ALREADY_EXISTS": return "Not saved. A rotation with that name already exists. Nothing was changed. Choose a different name.";
    case "BUSY": return "The system was busy with another change. Nothing was changed. Try again in a moment.";
    case "FORBIDDEN": return "Shared rotations reach every customer. Only staff who can see all customers can change them. Nothing was changed.";
    case "CUSTOMER_TERMINATED": return "Not changed. This customer is terminated and keeps its data as it is. Nothing was changed.";
    case "VALIDATION_FAILED": {
      const fields = Array.isArray(f.details?.fields) ? (f.details!.fields as { field?: unknown }[]) : [];
      const known = fields.map((x) => (typeof x.field === "string" ? FIELD[x.field] : undefined)).filter((t): t is string => Boolean(t));
      return known.length ? `Not saved. ${[...new Set(known)].slice(0, 2).join(" ")} Nothing was changed.` : "Not saved. Check the name, the people and the handover time. Nothing was changed.";
    }
    default: return errorText(f, { what: WHAT, ...ctx });
  }
}
const DAY3 = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MON3 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
/** "Mon Nov 9 09:00" in KST */
export function kstShort(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 9 * 3_600_000);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${DAY3[d.getUTCDay()]} ${MON3[d.getUTCMonth()]} ${d.getUTCDate()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}
/** the failures that mean "what you looked at is out of date" */
export const isOutOfDate = (code: string): boolean => code === "VERSION_CONFLICT" || code === "PREVIEW_STALE";
